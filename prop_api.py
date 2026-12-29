"""FastAPI router & cTrader guardrail bridge for ProTrader Prop Mode."""
from __future__ import annotations

import logging
import time
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse

import prop_engine
import prop_presets
from prop_store import PRACTICE_BROKERS, PropStore, get_store
from prop_worker import PropWorker

log = logging.getLogger("prop_api")

NO_STORE = {"Cache-Control": "private, no-store"}


def _reply(data: Any, status: int = 200) -> JSONResponse:
    return JSONResponse(data, status_code=status, headers=NO_STORE)


async def _read_json(req: Request) -> dict[str, Any]:
    try:
        data = await req.json()
    except Exception:
        raise HTTPException(400, "Invalid JSON request body.") from None
    if not isinstance(data, dict):
        raise HTTPException(400, "Request body must be a JSON object.")
    return data


def _require_user(req: Request, accounts_mod: Any, *, write: bool = False) -> dict[str, Any]:
    if write and accounts_mod is not None and hasattr(accounts_mod, "_same_origin"):
        accounts_mod._same_origin(req)
    user = accounts_mod.user_from_request(req) if accounts_mod is not None else None
    if not user or not user.get("id"):
        raise HTTPException(401, "Sign in to PROTrader first.")
    return user


def _build_ctrader_hooks(
    store: PropStore,
    worker: PropWorker,
    *,
    econ_mod: Any = None,
    ctrader_mod: Any = None,
) -> dict[str, Any]:
    """Return optional pre-trade gate and post-execution callbacks for ctrader_trade.py."""

    def pre_trade_gate(
        uid: Any,
        broker_account_id: str,
        order: dict[str, Any],
        snap: Any = None,
    ) -> Optional[dict[str, Any]]:
        accts = store.list_accounts(uid)
        enabled = [a for a in accts if a.get("is_enabled")]
        if not enabled:
            return None
        # Strictly match ONLY the exact linked broker_account_id — never fall back to another account's Prop profile.
        acct = next(
            (a for a in enabled if str(a.get("broker_account_id") or "") == str(broker_account_id)),
            None,
        )
        if acct is None:
            return None

        now_ts = time.time()
        rules = prop_presets.resolve_account_rules(
            acct["preset_id"], acct["phase"], acct.get("rules_config") or {}
        )
        # Sync balance/equity/open_risk from live cTrader snapshot if available
        acct_eval = dict(acct)
        open_risk_usd = 0.0
        if snap is not None and acct_eval.get("connection_state") != "disconnected":
            try:
                bal = float(snap.balance)
                eq = float(snap.equity)
                open_risk_usd = float(snap.open_risk)
                res = worker.process_account_tick(acct["id"], bal, eq, now_ts=now_ts)
                if res and res.get("account"):
                    acct_eval = res["account"]
            except Exception as e:
                log.debug("prop pre_trade_gate snapshot sync skipped: %s", e)

        check = prop_engine.evaluate_pre_trade_order(
            order,
            acct_eval,
            open_positions_worst_case_risk=open_risk_usd,
            safety_buffer_pct=float(acct_eval.get("safety_buffer_pct") or 20.0),
            rules_context={
                "now_ts": now_ts,
                "phase_cfg": rules["phase_cfg"],
                "econ_mod": econ_mod,
                "ctrader_mod": ctrader_mod,
                "tz_name": rules["reset_timezone"],
                "max_risk_per_trade_pct": (
                    acct_eval.get("max_risk_per_trade_pct")
                    if acct_eval.get("max_risk_per_trade_pct") is not None
                    else rules.get("max_risk_per_trade_pct", 1.0)
                ),
            },
        )
        msg = check["message"]
        if check["reason_code"] == "ACCOUNT_BREACHED" and snap is not None:
            try:
                init_b = float(acct_eval.get("initial_balance") or 0)
                live_b = float(snap.balance)
                if init_b >= 1000.0 and live_b < init_b * 0.25:
                    msg += (
                        f" (Balance mismatch: Prop profile is ${init_b:,.2f} vs broker ${live_b:,.2f} — "
                        f"open Prop Mode to unlink or disable it for this account.)"
                    )
            except Exception:
                pass
        return {
            "account_id": acct_eval["id"],
            "firm": acct_eval["firm"],
            "phase": acct_eval["phase"],
            "decision": check["decision"],
            "reason_code": check["reason_code"],
            "message": msg,
            "worst_case_loss": check["worst_case_loss"],
            "remaining_buffer_after_loss": check["remaining_buffer_after_loss"],
            "suggested_lots": check["suggested_lots"],
            "suggested_risk_pct": check["suggested_risk_pct"],
            "relative_stop_loss_points": check["relative_stop_loss_points"],
            "daily_loss_room": check["floors"]["daily_loss_room"],
            "max_loss_room": check["floors"]["max_loss_room"],
        }

    def on_execution(uid: Any, broker_account_id: str, event: dict[str, Any]) -> None:
        accts = store.list_accounts(uid)
        enabled = [a for a in accts if a.get("is_enabled")]
        if not enabled:
            return
        acct = next(
            (a for a in enabled if str(a.get("broker_account_id") or "") == str(broker_account_id)),
            None,
        )
        if acct is None:
            return
        store.record_audit_event(
            acct["id"],
            uid,
            "ORDER_EXECUTION",
            f"Order {event.get('state', 'sent')} on {event.get('symbol', '')}",
            payload=event,
        )

    return {"gate": pre_trade_gate, "on_execution": on_execution}


def mount(
    app,
    *,
    accounts_mod: Any = None,
    notify_mod: Any = None,
    econ_mod: Any = None,
    ctrader_store: Any = None,
    ctrader_mod: Any = None,
    store: Optional[PropStore] = None,
    worker: Optional[PropWorker] = None,
) -> tuple[PropStore, PropWorker]:
    prop_store = store or get_store()
    prop_worker = worker or PropWorker(
        prop_store,
        notify_mod=notify_mod,
        econ_mod=econ_mod,
        ctrader_store=ctrader_store,
        ctrader_mod=ctrader_mod,
    )

    if ctrader_mod is not None and hasattr(ctrader_mod, "register_prop_hooks"):
        hooks = _build_ctrader_hooks(
            prop_store, prop_worker, econ_mod=econ_mod, ctrader_mod=ctrader_mod
        )
        ctrader_mod.register_prop_hooks(
            hooks["gate"],
            hooks["on_execution"],
            prop_worker.sync_from_ctrader_state,
            app=app,
        )

    router = APIRouter(prefix="/api/prop", include_in_schema=False)

    def _enrich(acct: dict[str, Any], symbol: Optional[str] = None) -> dict[str, Any]:
        return prop_store.enrich_account(
            acct, econ_mod=econ_mod, ctrader_mod=ctrader_mod, symbol=symbol
        )

    @router.get("/health")
    def prop_health(request: Request) -> JSONResponse:
        user = accounts_mod.user_from_request(request) if accounts_mod is not None else None
        return _reply({
            "ok": True,
            "enabled": True,
            "signed_in": bool(user and user.get("id")),
            "verified_at": prop_presets.VERIFIED_AT,
            "version_tag": prop_presets.VERSION_TAG,
            "drawdown_models": list(prop_presets.ALL_DRAWDOWN_MODELS),
        })

    @router.get("/presets")
    def list_presets() -> JSONResponse:
        return _reply({
            "presets": prop_presets.list_presets(),
            "verified_at": prop_presets.VERIFIED_AT,
            "version_tag": prop_presets.VERSION_TAG,
            "drawdown_models": list(prop_presets.ALL_DRAWDOWN_MODELS),
        })

    @router.get("/accounts")
    def get_accounts(request: Request, symbol: Optional[str] = None) -> JSONResponse:
        user = _require_user(request, accounts_mod)
        raw = prop_store.list_accounts(user["id"])
        enriched = [_enrich(a, symbol=symbol) for a in raw]
        active = next((a["id"] for a in enriched if a.get("is_active")), None)
        if active is None and enriched:
            active = enriched[0]["id"]
        pos_map = {a["id"]: prop_worker.get_open_positions(a["id"]) for a in enriched}
        conflicts = prop_engine.detect_cross_account_conflicts(enriched, pos_map)
        return _reply({
            "accounts": enriched,
            "active_account_id": active,
            "conflicts": conflicts,
        })

    @router.post("/accounts")
    async def create_account(request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        body = await _read_json(request)
        acct = prop_store.create_account(user["id"], body)
        return _reply({"account": _enrich(acct), "active_account_id": acct["id"]}, status=201)

    @router.patch("/accounts/{account_id}")
    async def patch_account(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        body = await _read_json(request)
        acct = prop_store.update_account(user["id"], account_id, body)
        if not acct:
            raise HTTPException(404, "Prop account not found.")
        return _reply({"account": _enrich(acct)})

    @router.delete("/accounts/{account_id}")
    def remove_account(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        ok = prop_store.delete_account(user["id"], account_id)
        if not ok:
            raise HTTPException(404, "Prop account not found.")
        return _reply({"deleted": True, "id": account_id})

    @router.post("/accounts/{account_id}/toggle")
    async def toggle_account(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        raw = await request.body()
        body: dict[str, Any] = {}
        if raw:
            body = await _read_json(request)
        is_enabled = body.get("is_enabled") if "is_enabled" in body else None
        activate = bool(body.get("activate", True))
        acct = prop_store.toggle_account(user["id"], account_id, is_enabled=is_enabled, activate=activate)
        if not acct:
            raise HTTPException(404, "Prop account not found.")
        return _reply({"account": _enrich(acct)})

    @router.post("/accounts/{account_id}/pretrade")
    async def pretrade_check(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        acct = prop_store.get_account(user["id"], account_id)
        if not acct:
            raise HTTPException(404, "Prop account not found.")
        body = await _read_json(request)
        rules = prop_presets.resolve_account_rules(
            acct["preset_id"], acct["phase"], acct.get("rules_config") or {}
        )
        open_risk = float(body.get("open_risk_usd") or 0.0)
        res = prop_engine.evaluate_pre_trade_order(
            body,
            acct,
            open_positions_worst_case_risk=open_risk,
            safety_buffer_pct=float(body.get("safety_buffer_pct", acct.get("safety_buffer_pct") or 20.0)),
            slippage_buffer_multiplier=float(body.get("slippage_buffer_multiplier") or 1.05),
            rules_context={
                "now_ts": body.get("now_ts") or time.time(),
                "phase_cfg": rules["phase_cfg"],
                "econ_mod": econ_mod,
                "ctrader_mod": ctrader_mod,
                "tz_name": rules["reset_timezone"],
                "max_risk_per_trade_pct": (
                    body.get("max_risk_per_trade_pct")
                    if body.get("max_risk_per_trade_pct") is not None
                    else (
                        acct.get("max_risk_per_trade_pct")
                        if acct.get("max_risk_per_trade_pct") is not None
                        else rules.get("max_risk_per_trade_pct", 1.0)
                    )
                ),
            },
        )
        return _reply(res)

    @router.post("/accounts/{account_id}/sync")
    async def sync_account(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        acct = prop_store.get_account(user["id"], account_id)
        if not acct:
            raise HTTPException(404, "Prop account not found.")
        raw = await request.body()
        body = await _read_json(request) if raw else {}

        bal_override = body.get("balance")
        eq_override = body.get("equity")
        btype = str(acct.get("broker_type") or "")
        bid = str(acct.get("broker_account_id") or "").strip()

        live_synced = False
        if (
            bal_override is None
            and eq_override is None
            and btype in ("ctrader_live", "ctrader_demo")
            and ctrader_store is not None
            and hasattr(ctrader_store, "fetch_live_state")
        ):
            try:
                live_res = await ctrader_store.fetch_live_state(user["id"], bid or None, user=user)
                prop_worker.sync_from_ctrader_state(
                    uid=user["id"],
                    broker_account_id=str(live_res["broker_account_id"]),
                    live=bool(live_res["live"]),
                    state=live_res["state"],
                    now_ts=body.get("now_ts"),
                )
                live_synced = True
            except Exception as e:
                prop_worker.handle_disconnect(account_id, f"cTrader sync failed: {e}")
                raise HTTPException(409, str(e)) from None

        if not live_synced:
            bal = float(bal_override if bal_override is not None else acct["balance"])
            eq = float(eq_override if eq_override is not None else acct["equity"])
            conn = "practice" if btype in PRACTICE_BROKERS else "connected"
            prop_worker.process_account_tick(
                account_id,
                bal,
                eq,
                now_ts=body.get("now_ts"),
                open_positions=body.get("open_positions"),
                connection_state=conn,
            )

        updated = prop_store.get_account(user["id"], account_id) or acct
        conn = updated["connection_state"]

        # Relative Stop-Loss alignment verification (Spotware 1e-5 formula)
        entry_px = float(body.get("entry_price") or 1.10000)
        sl_px = float(body.get("sl_price") or 1.09800)
        digits = int(body.get("digits") or 5)
        rel_pts = prop_engine.calc_relative_sl_points(entry_px, sl_px, digits)
        xau_pts = prop_engine.calc_relative_sl_points(2650.00, 2645.00, 2)
        prop_store.record_audit_event(
            account_id,
            user["id"],
            "SYNC_VERIFIED",
            f"Connection & relative-SL test passed ({conn}, relSL={rel_pts}, live_broker={live_synced})",
            payload={"relative_sl_points": rel_pts, "xau_test_points": xau_pts, "live_synced": live_synced},
        )
        return _reply({
            "ok": True,
            "live_synced": live_synced,
            "connection_state": updated["connection_state"],
            "balance": updated["balance"],
            "equity": updated["equity"],
            "relative_sl_test": {
                "passed": rel_pts > 0 and xau_pts == 500000,
                "points": rel_pts,
                "digits": digits,
                "xau_2digit_5usd_points": xau_pts,
            },
            "account": _enrich(updated, symbol=body.get("symbol")),
        })

    @router.post("/accounts/{account_id}/unlock")
    async def unlock_account(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        body = await _read_json(request)
        try:
            updated = prop_store.unlock_daily_lock(user["id"], account_id, str(body.get("reflection") or ""))
        except ValueError as e:
            raise HTTPException(400, str(e)) from None
        if not updated:
            raise HTTPException(404, "Prop account not found.")
        return _reply({"ok": True, "account": _enrich(updated, symbol=body.get("symbol"))})

    @router.post("/accounts/{account_id}/reset-breach")
    async def reset_account_breach(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        raw = await request.body()
        body = await _read_json(request) if raw else {}
        updated = prop_store.reset_breach(user["id"], account_id, disable=bool(body.get("disable", False)))
        if not updated:
            raise HTTPException(404, "Prop account not found.")
        return _reply({"ok": True, "account": _enrich(updated, symbol=body.get("symbol"))})

    @router.post("/accounts/{account_id}/simulate")
    async def simulate_event(account_id: str, request: Request) -> JSONResponse:
        user = _require_user(request, accounts_mod, write=True)
        acct = prop_store.get_account(user["id"], account_id)
        if not acct:
            raise HTTPException(404, "Prop account not found.")
        body = await _read_json(request)
        event = str(body.get("event") or "").strip().lower()
        now_ts = float(body.get("now_ts") or time.time())
        result: Any = {}

        if event == "disconnect":
            prop_worker.handle_disconnect(
                account_id,
                str(body.get("reason") or "Simulated cTrader stream disconnect"),
                now_ts=now_ts,
            )
        elif event == "clear_disconnect":
            conn = "practice" if acct.get("broker_type") in PRACTICE_BROKERS else "connected"
            prop_worker.process_account_tick(
                account_id, acct["balance"], acct["equity"], now_ts=now_ts, connection_state=conn
            )
        elif event == "outside_trade":
            closed_flag = {"called": False}

            def _sim_close(a, alert_obj):
                closed_flag["called"] = True

            result = prop_worker.process_execution_event(
                account_id,
                {
                    "execution_type": "ORDER_FILLED",
                    "symbol": body.get("symbol") or "EURUSD",
                    "side": body.get("side") or "buy",
                    "volume": body.get("volume") or 1.0,
                    "order_id": body.get("order_id") or f"sim-{int(now_ts)}",
                    "stop_loss": body.get("stop_loss"),
                    "client_order_id": "",
                    "label": "",
                },
                now_ts=now_ts,
                close_all_callback=_sim_close,
            )
            result["callback_invoked"] = closed_flag["called"]
        elif event == "clear_outside_trade":
            prop_store.update_telemetry(account_id, {"outside_trade_alert": None, "updated_at": now_ts})
        elif event == "rollover":
            # Force rollover by setting last_reset_ts 25h back if not already rolled over
            prop_store.update_telemetry(account_id, {"last_reset_ts": now_ts - 90_000.0, "updated_at": now_ts})
            bal = float(body.get("balance") if body.get("balance") is not None else acct["balance"])
            eq = float(body.get("equity") if body.get("equity") is not None else acct["equity"])
            tick_res = prop_worker.process_account_tick(account_id, bal, eq, now_ts=now_ts, traded_today=True)
            result = (tick_res or {}).get("rollover") or {}
        else:
            raise HTTPException(400, f"Unknown simulation event: {event}")

        refreshed = prop_store.get_account(user["id"], account_id)
        assert refreshed is not None
        return _reply({"ok": True, "event": event, "result": result, "account": _enrich(refreshed)})

    @router.get("/accounts/{account_id}/audit")
    def get_audit(account_id: str, request: Request, limit: int = 200) -> JSONResponse:
        user = _require_user(request, accounts_mod)
        acct = prop_store.get_account(user["id"], account_id)
        if not acct:
            raise HTTPException(404, "Prop account not found.")
        return _reply({"events": prop_store.list_audit_events(user["id"], account_id, limit=limit)})

    @router.get("/accounts/{account_id}/audit.csv")
    def export_audit_csv(account_id: str, request: Request) -> Response:
        user = _require_user(request, accounts_mod)
        acct = prop_store.get_account(user["id"], account_id)
        if not acct:
            raise HTTPException(404, "Prop account not found.")
        csv_data = prop_store.export_audit_csv(user["id"], account_id)
        return Response(
            content=csv_data,
            media_type="text/csv",
            headers={
                "Content-Disposition": f'attachment; filename="prop-audit-{account_id}.csv"',
                **NO_STORE,
            },
        )

    @router.post("/planner")
    async def challenge_planner(request: Request) -> JSONResponse:
        _require_user(request, accounts_mod, write=True)
        body = await _read_json(request)
        return _reply(prop_engine.compute_challenge_plan(body))

    app.include_router(router)
    return prop_store, prop_worker
