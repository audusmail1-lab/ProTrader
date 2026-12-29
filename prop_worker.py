"""Persistent asyncio supervisor for Prop Mode telemetry, external-order detection,
disconnect fail-safes, and breach kill-switch alerts.
"""
from __future__ import annotations

import asyncio
import inspect
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Any, Callable, Optional

import prop_engine
import prop_presets
from prop_store import PRACTICE_BROKERS, PropStore

log = logging.getLogger("prop_worker")


def _is_protrader_origin(client_order_id: Any, label: Any) -> bool:
    cid = str(client_order_id or "").strip()
    lbl = str(label or "").strip()
    if cid.startswith("PT-") or cid.startswith("pt"):
        return True
    lbl_u = lbl.upper()
    if lbl_u.startswith("PROTRADER") or lbl_u.startswith("PT"):
        return True
    return False


def _extract_event_fields(event: Any) -> dict[str, Any]:
    """Normalize either a dict test/simulation event or Spotware ProtoOAExecutionEvent."""
    if isinstance(event, dict):
        return {
            "execution_type": str(event.get("execution_type") or event.get("executionType") or "ORDER_FILLED").upper(),
            "is_server_event": bool(event.get("is_server_event", event.get("isServerEvent", False))),
            "closing_order": bool(event.get("closing_order", event.get("closingOrder", False))),
            "client_order_id": event.get("client_order_id", event.get("clientOrderId", "")),
            "label": event.get("label", ""),
            "symbol": str(event.get("symbol") or event.get("symbolName") or "UNKNOWN"),
            "side": str(event.get("side") or "").lower(),
            "volume": event.get("volume"),
            "order_id": str(event.get("order_id") or event.get("orderId") or ""),
            "position_id": str(event.get("position_id") or event.get("positionId") or ""),
            "stop_loss": event.get("stop_loss", event.get("stopLoss")),
        }

    # ProtoOAExecutionEvent protobuf message
    exec_type_map = {
        2: "ORDER_ACCEPTED",
        3: "ORDER_FILLED",
        4: "ORDER_REPLACED",
        5: "ORDER_CANCELLED",
        6: "ORDER_EXPIRED",
        7: "ORDER_REJECTED",
        8: "ORDER_CANCEL_REJECTED",
        9: "SWAP",
        10: "DEPOSIT_WITHDRAW",
        11: "ORDER_PARTIAL_FILL",
    }
    raw_type = getattr(event, "executionType", 0)
    exec_type = exec_type_map.get(int(raw_type), str(raw_type))
    order = getattr(event, "order", None)
    pos = getattr(event, "position", None)

    cid = getattr(order, "clientOrderId", "") if order is not None else ""
    order_td = getattr(order, "tradeData", None) if order is not None else None
    pos_td = getattr(pos, "tradeData", None) if pos is not None else None
    label = (
        getattr(order_td, "label", "")
        or getattr(pos_td, "label", "")
    )
    closing = bool(getattr(order, "closingOrder", False)) if order is not None else False
    sl = None
    if pos is not None and hasattr(pos, "HasField") and pos.HasField("stopLoss") and pos.stopLoss:
        sl = float(pos.stopLoss)
    elif order is not None and hasattr(order, "HasField") and order.HasField("stopLoss") and order.stopLoss:
        sl = float(order.stopLoss)
    elif order is not None and hasattr(order, "HasField") and order.HasField("relativeStopLoss") and order.relativeStopLoss:
        sl = float(order.relativeStopLoss)

    td = order_td or pos_td
    side_val = getattr(td, "tradeSide", 0) if td is not None else 0
    return {
        "execution_type": exec_type,
        "is_server_event": bool(getattr(event, "isServerEvent", False)),
        "closing_order": closing,
        "client_order_id": cid,
        "label": label,
        "symbol": str(getattr(td, "symbolId", "") if td is not None else ""),
        "side": "buy" if side_val == 1 else "sell" if side_val == 2 else "",
        "volume": getattr(td, "volume", None) if td is not None else None,
        "order_id": str(getattr(order, "orderId", "")) if order is not None else "",
        "position_id": str(getattr(pos, "positionId", "")) if pos is not None else "",
        "stop_loss": sl,
    }


class PropWorker:
    """Supervises active Prop accounts, staleness heartbeats, and execution events."""

    def __init__(
        self,
        store: PropStore,
        *,
        notify_mod: Any = None,
        econ_mod: Any = None,
        ctrader_store: Any = None,
        ctrader_mod: Any = None,
        stale_after_s: float = 45.0,
    ):
        self.store = store
        self.notify_mod = notify_mod
        self.econ_mod = econ_mod
        self.ctrader_store = ctrader_store
        self.ctrader_mod = ctrader_mod
        self.stale_after_s = float(stale_after_s)
        self._cache: dict[str, dict[str, Any]] = {}
        self._alerted_tiers: set[tuple[str, str, int]] = set()
        self._open_positions: dict[str, list[dict[str, Any]]] = {}
        self._seen_external_pos: set[tuple[str, str]] = set()
        self._warned_events: set[tuple[str, str]] = set()
        self._task: Optional[asyncio.Task] = None
        self._stop_event = asyncio.Event()

    def _send_alert(
        self,
        user_id: Any,
        title: str,
        body: str,
        *,
        key: Optional[str] = None,
        alert_type: str = "prop_alert",
    ) -> None:
        if os.environ.get("PROTRADER_LOCAL_PREVIEW") == "1" and os.environ.get("PROP_ALLOW_TEST_ALERTS") != "1":
            return
        if self.notify_mod is not None and hasattr(self.notify_mod, "send_user_alert"):
            try:
                self.notify_mod.send_user_alert(
                    user_id,
                    title,
                    body,
                    key=key,
                    tag=key,
                    alert_type=alert_type,
                )
            except Exception as e:
                log.warning("Prop alert delivery failed: %s", e)

    def get_open_positions(self, account_id: str) -> list[dict[str, Any]]:
        return list(self._open_positions.get(str(account_id), []))

    def process_account_tick(
        self,
        account_id: str,
        balance: float,
        equity: float,
        *,
        now_ts: Optional[float] = None,
        traded_today: Optional[bool] = None,
        open_positions: Optional[list[dict[str, Any]]] = None,
        connection_state: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        """Deterministic tick processor: rollover, floors, 70/85/95 alerts, soft-lock."""
        ts = float(now_ts if now_ts is not None else time.time())
        acct = self.store.get_account_by_id(account_id)
        if not acct:
            return None

        if open_positions is not None:
            self._open_positions[account_id] = list(open_positions)

        # Guard against cross-account balance-scale mismatch corrupting a Prop profile as breached.
        init_b = float(acct.get("initial_balance") or 0.0)
        prev_b = float(acct.get("balance") or 0.0)
        in_b = float(balance)
        if (
            init_b >= 1000.0
            and prev_b >= 0.70 * init_b
            and in_b < 0.25 * init_b
            and not acct.get("is_breached")
        ):
            self.store.record_audit_event(
                account_id,
                acct["user_id"],
                "BALANCE_SCALE_MISMATCH",
                (
                    f"Ignored possible cross-account balance mismatch on {acct['firm']} ({acct['label']}): "
                    f"profile ${init_b:,.2f} vs incoming ${in_b:,.2f}."
                ),
                severity="warning",
                payload={"initial_balance": init_b, "previous_balance": prev_b, "incoming_balance": in_b},
                created_at=ts,
            )
            return {
                "account": acct,
                "floors": prop_engine.recalculate_floors(acct),
                "rolled_over": False,
                "alerts_triggered": [],
                "skipped_mismatch": True,
            }

        rules = prop_presets.resolve_account_rules(
            acct["preset_id"], acct["phase"], acct.get("rules_config") or {}
        )
        working = {
            **acct,
            "balance": float(balance),
            "equity": float(equity),
            "current_balance": float(balance),
            "current_equity": float(equity),
        }
        if traded_today is not None:
            working["traded_today"] = bool(traded_today)

        rollover = prop_engine.evaluate_midnight_rollover(working, ts, rules)
        if rollover["rolled_over"]:
            working.update(rollover["account_updates"])
            # Clear prior trading-day alert deduplication keys for this account
            self._alerted_tiers = {
                k for k in self._alerted_tiers if k[0] != account_id or k[1] == rollover["trading_date"]
            }
            self.store.record_audit_event(
                account_id,
                acct["user_id"],
                "MIDNIGHT_ROLLOVER",
                f"Daily reset in {rules['reset_timezone']}; new baseline ${working['day_start_balance']:,.2f}",
                payload={"trading_date": rollover["trading_date"], "prev_day_pnl": rollover.get("prev_day_pnl")},
                created_at=ts,
            )

        floors = prop_engine.recalculate_floors({
            **working,
            "daily_loss_pct": rules["daily_loss_pct"],
            "max_loss_pct": rules["max_loss_pct"],
            "drawdown_model": rules["drawdown_model"],
            "daily_loss_basis": rules["daily_loss_basis"],
            "daily_loss_amount_basis": rules["daily_loss_amount_basis"],
        })

        alerts_triggered: list[str] = []
        tdate = rollover["trading_date"]
        is_breached = bool(working.get("is_breached")) or bool(floors["breached"])
        is_daily_locked = bool(working.get("is_daily_locked"))

        if floors["breached"] and not working.get("is_breached"):
            is_breached = True
            is_daily_locked = True
            msg = (
                f"HARD BREACH on {acct['firm']} ({acct['label']}): equity ${equity:,.2f} "
                f"crossed floor ${floors['effective_floor']:,.2f}."
            )
            self.store.record_audit_event(
                account_id, acct["user_id"], "ACCOUNT_BREACHED", msg,
                severity="critical", payload=floors, created_at=ts,
            )
            self._send_alert(
                acct["user_id"],
                f"Prop Breach: {acct['firm']}",
                msg,
                key=f"prop:{account_id}:breach:{tdate}",
                alert_type="prop_kill_switch",
            )
            alerts_triggered.append("breach")
        elif floors["safety_buffer_room"] <= 0 and not is_daily_locked and not is_breached:
            is_daily_locked = True
            msg = (
                f"Daily soft-lock engaged on {acct['firm']} ({acct['label']}): "
                f"safety buffer reached ($0 internal room left)."
            )
            self.store.record_audit_event(
                account_id, acct["user_id"], "DAILY_SOFT_LOCK", msg,
                severity="warning", payload=floors, created_at=ts,
            )
            self._send_alert(
                acct["user_id"],
                f"Prop Daily Soft-Lock: {acct['firm']}",
                msg,
                key=f"prop:{account_id}:softlock:{tdate}",
                alert_type="prop_breach_warn",
            )
            alerts_triggered.append("soft_lock")

        # Tiered 70 / 85 / 95 drawdown utilization alerts
        util = max(floors["daily_util_pct"], floors["max_util_pct"])
        for thresh in (95, 85, 70):
            if util >= thresh:
                tier_key = (account_id, tdate, thresh)
                if tier_key not in self._alerted_tiers:
                    self._alerted_tiers.add(tier_key)
                    sev = "critical" if thresh >= 95 else "warning"
                    msg = (
                        f"{acct['firm']} ({acct['label']}) reached {util:.1f}% of drawdown limit "
                        f"(threshold {thresh}%). Remaining daily room: ${floors['daily_loss_room']:,.2f}."
                    )
                    self.store.record_audit_event(
                        account_id, acct["user_id"], f"DRAWDOWN_WARN_{thresh}", msg,
                        severity=sev, payload={"util_pct": util, "threshold": thresh}, created_at=ts,
                    )
                    self._send_alert(
                        acct["user_id"],
                        f"Prop {thresh}% Drawdown Alert",
                        msg,
                        key=f"prop:{account_id}:tier{thresh}:{tdate}",
                        alert_type="prop_breach_warn",
                    )
                    alerts_triggered.append(f"tier_{thresh}")

        conn = connection_state or (
            "disconnected" if acct.get("connection_state") == "disconnected"
            else ("practice" if acct.get("broker_type") in PRACTICE_BROKERS else "connected")
        )
        status = prop_engine.classify_status(
            {
                **working,
                "is_breached": is_breached,
                "is_daily_locked": is_daily_locked,
                "connection_state": conn,
                "last_sync_ts": ts,
            },
            floors,
            ts,
            stale_after_s=self.stale_after_s,
        )

        updates = {
            "balance": round(float(balance), 2),
            "equity": round(float(equity), 2),
            "day_start_balance": round(float(working["day_start_balance"]), 2),
            "day_start_equity": round(float(working["day_start_equity"]), 2),
            "hwm_balance": floors["hwm_balance"],
            "hwm_equity": floors["hwm_equity"],
            "eod_hwm_balance": floors["eod_hwm_balance"],
            "status": status,
            "connection_state": conn,
            "is_daily_locked": is_daily_locked,
            "is_breached": is_breached,
            "trading_days_completed": int(working.get("trading_days_completed") or 0),
            "last_reset_ts": float(working["last_reset_ts"]),
            "last_sync_ts": ts,
            "updated_at": ts,
        }
        updated = self.store.update_telemetry(
            account_id,
            updates,
            trading_date=tdate,
            daily_realized_pnl=round(float(balance) - float(working["day_start_balance"]), 2),
            profitable_day_met=rollover.get("profitable_day_met"),
        )
        if updated:
            self._cache[account_id] = updated
            while len(self._cache) > 100:
                self._cache.pop(next(iter(self._cache)), None)

        # Pre-news (15m) & pre-weekend (30m) proactive warnings for open positions
        pos_list = list(self._open_positions.get(account_id) or [])
        if pos_list and updated:
            syms = [str(p.get("symbol") or "") for p in pos_list if p.get("symbol")]
            if syms:
                nw = prop_engine.check_upcoming_news_warning(
                    syms, ts, rules["phase_cfg"], self.econ_mod, self.ctrader_mod, lead_minutes=15
                )
                if nw.get("warning") and nw.get("event"):
                    ev_id = str(nw["event"].get("id") or "news")
                    wk_key = (account_id, f"news15:{ev_id}")
                    if wk_key not in self._warned_events:
                        self._warned_events.add(wk_key)
                        self._send_alert(
                            acct["user_id"],
                            f"News Window in {nw['minutes_to_event']}m ({acct['firm']})",
                            str(nw["reason"]),
                            key=f"prop:{account_id}:news15:{ev_id}",
                            alert_type="prop_breach_warn",
                        )
            ww = prop_engine.check_weekend_cutoff(ts, rules["phase_cfg"], tz_name=rules["reset_timezone"])
            if ww.get("warning"):
                wk_key = (account_id, f"wkend:{tdate}")
                if wk_key not in self._warned_events:
                    self._warned_events.add(wk_key)
                    self._send_alert(
                        acct["user_id"],
                        f"Weekend Close Warning ({acct['firm']})",
                        str(ww["reason"]),
                        key=f"prop:{account_id}:wkend:{tdate}",
                        alert_type="prop_breach_warn",
                    )

        return {
            "account": updated,
            "floors": floors,
            "rollover": rollover,
            "alerts_triggered": alerts_triggered,
        }

    def sync_from_ctrader_state(
        self,
        *,
        uid: Any,
        broker_account_id: str,
        live: bool,
        state: dict[str, Any],
        now_ts: Optional[float] = None,
    ) -> list[dict[str, Any]]:
        """Bridge live cTrader balance, equity, and open positions into matching Prop accounts."""
        ts = float(now_ts if now_ts is not None else time.time())
        accts = self.store.list_accounts(uid)
        enabled = [a for a in accts if a.get("is_enabled")]
        if not enabled:
            return []

        want_type = "ctrader_live" if live else "ctrader_demo"
        matches = [
            a for a in enabled
            if str(a.get("broker_account_id") or "") == str(broker_account_id)
            and a.get("broker_type") in ("ctrader_live", "ctrader_demo")
        ]
        if not matches:
            bal_raw = state.get("balance")
            bal_num = float(bal_raw) if bal_raw is not None else None
            matches = [
                a for a in enabled
                if not str(a.get("broker_account_id") or "")
                and a.get("broker_type") == want_type
                and (
                    bal_num is None
                    or float(a.get("initial_balance") or 0) <= 0
                    or (
                        0.5 * float(a["initial_balance"])
                        <= bal_num
                        <= 2.0 * float(a["initial_balance"])
                    )
                )
            ]
        if not matches:
            return []

        bal = state.get("balance")
        eq = state.get("equity")
        if bal is None or eq is None:
            return []
        positions = list(state.get("positions") or [])
        norm_pos = [
            {
                "id": str(p.get("id") or ""),
                "symbol": str(p.get("symbol") or ""),
                "side": str(p.get("side") or "").lower(),
                "volume": p.get("lots") or p.get("volume"),
                "stop_loss": p.get("stop"),
                "fromApp": bool(p.get("fromApp", True)),
            }
            for p in positions
        ]

        results = []
        for a in matches:
            if not str(a.get("broker_account_id") or "") and str(broker_account_id or "").strip():
                self.store.update_telemetry(a["id"], {"broker_account_id": str(broker_account_id)})
            tick = self.process_account_tick(
                a["id"],
                float(bal),
                float(eq),
                now_ts=ts,
                traded_today=bool(norm_pos),
                open_positions=norm_pos,
                connection_state="connected",
            )
            for p in norm_pos:
                if not p["fromApp"]:
                    sig = (a["id"], p["id"] or f"{p['symbol']}:{p['side']}:{int(ts // 300)}")
                    if sig not in self._seen_external_pos:
                        self._seen_external_pos.add(sig)
                        self.process_execution_event(
                            a["id"],
                            {
                                "execution_type": "ORDER_FILLED",
                                "symbol": p["symbol"] or "UNKNOWN",
                                "side": p["side"],
                                "volume": p["volume"],
                                "position_id": p["id"],
                                "stop_loss": p["stop_loss"],
                                "client_order_id": "",
                                "label": "",
                            },
                            now_ts=ts,
                        )
            if tick:
                results.append(tick)
        return results

    def process_execution_event(
        self,
        account_id: str,
        event: Any,
        *,
        now_ts: Optional[float] = None,
        close_all_callback: Optional[Callable[[dict[str, Any], dict[str, Any]], Any]] = None,
    ) -> dict[str, Any]:
        """Detect native/external cTrader orders and trigger alert / optional auto-close."""
        ts = float(now_ts if now_ts is not None else time.time())
        acct = self.store.get_account_by_id(account_id)
        if not acct:
            return {"outside_trade": False, "reason": "account_not_found"}

        ev = _extract_event_fields(event)
        if ev["execution_type"] not in ("ORDER_ACCEPTED", "ORDER_FILLED", "ORDER_PARTIAL_FILL"):
            return {"outside_trade": False, "reason": "ignored_execution_type"}
        if ev["is_server_event"] or ev["closing_order"]:
            return {"outside_trade": False, "reason": "server_or_closing_event"}
        if _is_protrader_origin(ev["client_order_id"], ev["label"]):
            return {"outside_trade": False, "reason": "protrader_origin"}

        # Outside / native cTrader trade detected!
        rules = prop_presets.resolve_account_rules(
            acct["preset_id"], acct["phase"], acct.get("rules_config") or {}
        )
        floors = prop_engine.recalculate_floors({
            **acct,
            "current_balance": acct["balance"],
            "current_equity": acct["equity"],
            "daily_loss_pct": rules["daily_loss_pct"],
            "max_loss_pct": rules["max_loss_pct"],
            "drawdown_model": rules["drawdown_model"],
            "daily_loss_basis": rules["daily_loss_basis"],
            "daily_loss_amount_basis": rules["daily_loss_amount_basis"],
        })
        news_res = prop_engine.check_news_restriction(
            ev["symbol"], ts, rules["phase_cfg"], self.econ_mod, self.ctrader_mod
        )
        missing_sl = ev["stop_loss"] is None or float(ev["stop_loss"] or 0) <= 0
        breach_risk = bool(
            floors["breached"]
            or floors["safety_buffer_room"] <= 0
            or acct.get("is_daily_locked")
            or acct.get("is_breached")
            or news_res["restricted"]
            or missing_sl
        )

        alert_obj = {
            "detected_at": ts,
            "symbol": ev["symbol"],
            "side": ev["side"],
            "volume": ev["volume"],
            "order_id": ev["order_id"],
            "position_id": ev["position_id"],
            "has_stop_loss": not missing_sl,
            "news_blackout": bool(news_res["restricted"]),
            "breach_risk": breach_risk,
            "message": (
                f"External cTrader order detected on {ev['symbol']} ({ev['side'].upper() or 'ORDER'}). "
                + ("No Stop Loss attached! " if missing_sl else "")
                + ("Inside news blackout! " if news_res["restricted"] else "")
                + "Verify buffer immediately."
            ).strip(),
        }
        self.store.update_telemetry(account_id, {"outside_trade_alert": alert_obj, "updated_at": ts})
        self.store.record_audit_event(
            account_id,
            acct["user_id"],
            "OUTSIDE_TRADE",
            alert_obj["message"],
            severity="critical" if breach_risk else "warning",
            payload=alert_obj,
            created_at=ts,
        )
        self._send_alert(
            acct["user_id"],
            f"Outside Trade Detected ({acct['firm']})",
            alert_obj["message"],
            key=f"prop:{account_id}:outside:{ev['order_id'] or ev['position_id'] or int(ts)}",
            alert_type="prop_external_trade",
        )

        auto_closed = False
        if acct.get("auto_close_outside_breach") and breach_risk and close_all_callback is not None:
            res = close_all_callback(acct, alert_obj)
            if inspect.isawaitable(res):
                try:
                    loop = asyncio.get_running_loop()
                    loop.create_task(res)
                except RuntimeError:
                    asyncio.run(res)
            auto_closed = True
            self.store.record_audit_event(
                account_id,
                acct["user_id"],
                "OUTSIDE_TRADE_AUTO_CLOSED",
                f"Kill-switch auto-close triggered for external {ev['symbol']} order.",
                severity="critical",
                payload=alert_obj,
                created_at=ts,
            )
            self._send_alert(
                acct["user_id"],
                f"Kill-Switch Auto-Close ({acct['firm']})",
                f"Outside trade on {ev['symbol']} breached Prop safety rules and was closed.",
                key=f"prop:{account_id}:autoclose:{ev['order_id'] or ev['position_id'] or int(ts)}",
                alert_type="prop_kill_switch",
            )

        return {
            "outside_trade": True,
            "alert": alert_obj,
            "breach_risk": breach_risk,
            "auto_closed": auto_closed,
        }

    def handle_disconnect(
        self,
        account_id: str,
        reason: str = "cTrader stream disconnected / heartbeat lost",
        *,
        now_ts: Optional[float] = None,
    ) -> Optional[dict[str, Any]]:
        """Fail-safe lockout when telemetry stream drops or exceeds heartbeat staleness."""
        ts = float(now_ts if now_ts is not None else time.time())
        acct = self.store.get_account_by_id(account_id)
        if not acct:
            return None
        was_disconnected = acct.get("connection_state") == "disconnected" and acct.get("status") == "disconnected"
        updated = self.store.update_telemetry(
            account_id,
            {"connection_state": "disconnected", "status": "disconnected", "updated_at": ts},
        )
        if not was_disconnected:
            self.store.record_audit_event(
                account_id,
                acct["user_id"],
                "STREAM_DISCONNECTED",
                f"Fail-safe lockout engaged: {reason}",
                severity="critical",
                payload={"reason": reason},
                created_at=ts,
            )
            self._send_alert(
                acct["user_id"],
                f"Prop Stream Disconnected ({acct['firm']})",
                f"{reason}. New Prop Mode entries are locked until reconnected.",
                key=f"prop:{account_id}:disc:{int(ts // 60)}",
                alert_type="prop_disconnect",
            )
        if updated:
            self._cache[account_id] = updated
            while len(self._cache) > 100:
                self._cache.pop(next(iter(self._cache)), None)
        return updated

    def check_staleness(self, now_ts: Optional[float] = None) -> list[str]:
        """Sweep enabled non-practice accounts and mark stale streams disconnected."""
        ts = float(now_ts if now_ts is not None else time.time())
        flagged: list[str] = []
        for acct in self.store.list_enabled_accounts():
            if acct.get("broker_type") in PRACTICE_BROKERS or acct.get("connection_state") == "practice":
                continue
            last_sync = float(acct.get("last_sync_ts") or 0.0)
            if last_sync > 0 and (ts - last_sync) > self.stale_after_s:
                if acct.get("connection_state") != "disconnected":
                    self.handle_disconnect(
                        acct["id"],
                        f"Telemetry stale for {int(ts - last_sync)}s (> {int(self.stale_after_s)}s)",
                        now_ts=ts,
                    )
                    flagged.append(acct["id"])
        return flagged

    async def _poll_ctrader_accounts(self) -> None:
        if self.ctrader_store is None or not hasattr(self.ctrader_store, "fetch_live_state"):
            return
        for acct in self.store.list_enabled_accounts():
            btype = str(acct.get("broker_type") or "")
            bid = str(acct.get("broker_account_id") or "").strip()
            if btype not in ("ctrader_live", "ctrader_demo") or not bid:
                continue
            try:
                res = await self.ctrader_store.fetch_live_state(acct["user_id"], bid)
                self.sync_from_ctrader_state(
                    uid=acct["user_id"],
                    broker_account_id=str(res["broker_account_id"]),
                    live=bool(res["live"]),
                    state=res["state"],
                )
            except Exception as e:
                self.handle_disconnect(
                    acct["id"],
                    f"cTrader live sync error: {e}",
                )

    async def _run_loop(self) -> None:
        backoff = 2.0
        while not self._stop_event.is_set():
            try:
                await self._poll_ctrader_accounts()
                self.check_staleness()
                backoff = 2.0
                await asyncio.wait_for(self._stop_event.wait(), timeout=20.0)
            except asyncio.TimeoutError:
                continue
            except asyncio.CancelledError:
                break
            except Exception as e:
                log.warning("PropWorker loop error (%s); backing off %.1fs", e, backoff)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=backoff)
                except asyncio.TimeoutError:
                    pass
                backoff = min(backoff * 2.0, 60.0)

    def start(self) -> None:
        if os.environ.get("PROTRADER_LOCAL_PREVIEW") == "1" or os.environ.get("PROP_WORKER_ENABLED", "1") == "0":
            return
        if self._task is not None and not self._task.done():
            return
        self._stop_event.clear()
        self._task = asyncio.get_running_loop().create_task(self._run_loop())

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    def attach(self, app) -> None:
        """Wrap app lifespan safely without disturbing existing lifespan handlers."""
        inner = app.router.lifespan_context

        @asynccontextmanager
        async def lifespan(a):
            self.start()
            try:
                async with inner(a) as state:
                    yield state
            finally:
                await self.stop()

        app.router.lifespan_context = lifespan
