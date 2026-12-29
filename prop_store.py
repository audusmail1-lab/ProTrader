"""Isolated SQLite WAL persistence store for ProTrader Prop Mode."""
from __future__ import annotations

import csv
import io
import json
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Optional

import prop_engine
import prop_presets

HERE = os.path.dirname(os.path.abspath(__file__))

# These run on the app's own Paper account: there is no broker stream to wait for, so they can never be "disconnected" by silence.
# The setup form saves "paper_practice".
PRACTICE_BROKERS = ("practice", "paper_practice", "paper")


def default_db_path() -> str:
    env = os.environ.get("PROP_DB", "").strip()
    if env:
        return env
    if os.path.ismount("/var/data") and os.access("/var/data", os.W_OK):
        return "/var/data/prop_mode.db"
    return os.path.join(HERE, "prop_mode.db")


class PropStore:
    """Thread-safe SQLite WAL repository for Prop Mode accounts, daily stats, and audit logs."""

    def __init__(self, db_path: Optional[str] = None):
        self.db_path = db_path or default_db_path()
        self._lock = threading.RLock()
        self._init_db()
        self.seed_presets()

    @contextmanager
    def _conn(self):
        path = self.db_path
        parent = os.path.dirname(os.path.abspath(path))
        if parent:
            os.makedirs(parent, exist_ok=True)
        con = sqlite3.connect(path, timeout=20, isolation_level=None)
        con.row_factory = sqlite3.Row
        try:
            con.execute("PRAGMA journal_mode=WAL;")
            con.execute("PRAGMA synchronous=NORMAL;")
            con.execute("PRAGMA busy_timeout=5000;")
            con.execute("PRAGMA foreign_keys=ON;")
            yield con
        finally:
            con.close()

    def _init_db(self) -> None:
        with self._lock, self._conn() as db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS prop_firms (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    us_ctrader_supported INTEGER NOT NULL DEFAULT 0,
                    api_bot_policy TEXT NOT NULL DEFAULT 'allowed',
                    notes TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS ruleset_versions (
                    id TEXT PRIMARY KEY,
                    firm_id TEXT NOT NULL REFERENCES prop_firms(id) ON DELETE CASCADE,
                    program TEXT NOT NULL,
                    version_tag TEXT NOT NULL,
                    verified_at TEXT NOT NULL,
                    rules_json TEXT NOT NULL,
                    created_at REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS prop_accounts (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    preset_id TEXT NOT NULL,
                    ruleset_version_id TEXT REFERENCES ruleset_versions(id),
                    firm TEXT NOT NULL,
                    program TEXT NOT NULL,
                    label TEXT NOT NULL DEFAULT '',
                    phase TEXT NOT NULL DEFAULT 'phase_1',
                    is_enabled INTEGER NOT NULL DEFAULT 1,
                    is_active INTEGER NOT NULL DEFAULT 0,
                    broker_type TEXT NOT NULL DEFAULT 'ctrader_demo',
                    broker_account_id TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'safe',
                    connection_state TEXT NOT NULL DEFAULT 'connected',
                    drawdown_model TEXT NOT NULL DEFAULT 'STATIC',
                    reset_timezone TEXT NOT NULL DEFAULT 'Europe/Prague',
                    reset_time TEXT NOT NULL DEFAULT '00:00:00',
                    initial_balance REAL NOT NULL,
                    balance REAL NOT NULL,
                    equity REAL NOT NULL,
                    day_start_balance REAL NOT NULL,
                    day_start_equity REAL NOT NULL,
                    hwm_balance REAL NOT NULL,
                    hwm_equity REAL NOT NULL,
                    eod_hwm_balance REAL NOT NULL,
                    safety_buffer_pct REAL NOT NULL DEFAULT 20.0,
                    is_daily_locked INTEGER NOT NULL DEFAULT 0,
                    is_breached INTEGER NOT NULL DEFAULT 0,
                    auto_close_outside_breach INTEGER NOT NULL DEFAULT 0,
                    trading_days_completed INTEGER NOT NULL DEFAULT 0,
                    last_reset_ts REAL NOT NULL,
                    last_sync_ts REAL NOT NULL,
                    tilt_cooldown_until REAL NOT NULL DEFAULT 0,
                    outside_trade_alert TEXT,
                    rules_config TEXT NOT NULL DEFAULT '{}',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_prop_accounts_user
                    ON prop_accounts(user_id, is_active DESC, created_at ASC);

                CREATE TABLE IF NOT EXISTS prop_daily_stats (
                    id TEXT PRIMARY KEY,
                    prop_account_id TEXT NOT NULL REFERENCES prop_accounts(id) ON DELETE CASCADE,
                    trading_date TEXT NOT NULL,
                    start_balance REAL NOT NULL,
                    start_equity REAL NOT NULL,
                    end_balance REAL,
                    end_equity REAL,
                    realized_pnl REAL NOT NULL DEFAULT 0,
                    trades_count INTEGER NOT NULL DEFAULT 0,
                    profitable_day_met INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(prop_account_id, trading_date)
                );

                CREATE TABLE IF NOT EXISTS prop_audit_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    prop_account_id TEXT NOT NULL REFERENCES prop_accounts(id) ON DELETE CASCADE,
                    user_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    severity TEXT NOT NULL DEFAULT 'info',
                    message TEXT NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    created_at REAL NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_audit_account_time
                    ON prop_audit_events(prop_account_id, created_at DESC);
                """
            )
            # Until 29 Dec 2026 practice accounts were stored as broker accounts, so the worker waited for a broker that does not
            # exist and marked them disconnected within a minute. Put those right; the money and the locks are left as they are.
            db.execute(
                f"""UPDATE prop_accounts SET connection_state='practice',
                        status=CASE WHEN status<>'disconnected' THEN status WHEN is_breached THEN 'breached'
                                    WHEN is_daily_locked THEN 'locked' ELSE 'safe' END
                    WHERE connection_state<>'practice' AND broker_type IN ({",".join("?" * len(PRACTICE_BROKERS))})""",
                PRACTICE_BROKERS,
            )

    def seed_presets(self) -> None:
        """Idempotently seed all verified 2026 firms and versioned rulesets."""
        now = time.time()
        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                seen_firms: set[str] = set()
                for preset in prop_presets.list_presets():
                    fid = preset["firm_id"]
                    if fid not in seen_firms:
                        seen_firms.add(fid)
                        db.execute(
                            """INSERT INTO prop_firms(id, name, us_ctrader_supported, api_bot_policy, notes, created_at)
                               VALUES(?, ?, ?, ?, ?, ?)
                               ON CONFLICT(id) DO UPDATE SET
                                 name=excluded.name,
                                 us_ctrader_supported=excluded.us_ctrader_supported,
                                 api_bot_policy=excluded.api_bot_policy,
                                 notes=excluded.notes""",
                            (
                                fid,
                                preset["firm"],
                                1 if preset.get("us_ctrader_supported") else 0,
                                preset.get("api_bot_policy", "allowed"),
                                preset.get("notes", ""),
                                now,
                            ),
                        )
                    rvid = f"{preset['id']}@{preset['version_tag']}"
                    db.execute(
                        """INSERT INTO ruleset_versions(id, firm_id, program, version_tag, verified_at, rules_json, created_at)
                           VALUES(?, ?, ?, ?, ?, ?, ?)
                           ON CONFLICT(id) DO UPDATE SET
                             verified_at=excluded.verified_at,
                             rules_json=excluded.rules_json""",
                        (
                            rvid,
                            fid,
                            preset["program"],
                            preset["version_tag"],
                            preset["verified_at"],
                            json.dumps(preset),
                            now,
                        ),
                    )
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise

    @staticmethod
    def _row_to_account(row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["is_enabled"] = bool(d["is_enabled"])
        d["is_active"] = bool(d["is_active"])
        d["is_daily_locked"] = bool(d["is_daily_locked"])
        d["is_breached"] = bool(d["is_breached"])
        d["auto_close_outside_breach"] = bool(d["auto_close_outside_breach"])
        try:
            d["rules_config"] = json.loads(d.get("rules_config") or "{}")
        except (TypeError, ValueError):
            d["rules_config"] = {}
        raw_alert = d.get("outside_trade_alert")
        if raw_alert:
            try:
                d["outside_trade_alert"] = json.loads(raw_alert)
            except (TypeError, ValueError):
                d["outside_trade_alert"] = None
        else:
            d["outside_trade_alert"] = None
        return d

    def create_account(self, user_id: Any, data: dict[str, Any]) -> dict[str, Any]:
        uid = str(user_id)
        now = time.time()
        preset_id = str(data.get("preset_id") or "FTMO_2STEP_STANDARD").strip().upper()
        if not prop_presets.get_preset(preset_id):
            preset_id = "CUSTOM_PROP"
        phase = str(data.get("phase") or "phase_1")
        if phase not in prop_presets.VALID_PHASES:
            phase = "phase_1"

        overrides = dict(data.get("rules_config") or {})
        for k in (
            "drawdown_model",
            "daily_loss_basis",
            "daily_loss_amount_basis",
            "reset_timezone",
            "reset_time",
            "profit_target_pct",
            "daily_loss_pct",
            "max_loss_pct",
            "min_trading_days",
            "min_profitable_day_pct",
            "consistency_cap_pct",
            "news_restriction_enabled",
            "news_window_minutes_before",
            "news_window_minutes_after",
            "weekend_holding_allowed",
            "max_risk_per_trade_pct",
            "protect_the_pass",
        ):
            if k in data and data[k] is not None:
                overrides[k] = data[k]

        resolved = prop_presets.resolve_account_rules(preset_id, phase, overrides)
        init_bal = max(100.0, float(data.get("initial_balance") or 100_000.0))
        bal = float(data.get("balance") if data.get("balance") is not None else init_bal)
        eq = float(data.get("equity") if data.get("equity") is not None else bal)
        day_bal = float(data.get("day_start_balance") if data.get("day_start_balance") is not None else bal)
        day_eq = float(data.get("day_start_equity") if data.get("day_start_equity") is not None else eq)
        hwm_bal = max(float(data.get("hwm_balance") or bal), init_bal)
        hwm_eq = max(float(data.get("hwm_equity") or eq), init_bal)
        eod_hwm = max(float(data.get("eod_hwm_balance") or bal), init_bal)
        safety_pct = max(0.0, min(95.0, float(data.get("safety_buffer_pct") if data.get("safety_buffer_pct") is not None else 20.0)))

        aid = "prop_" + secrets.token_hex(8)
        rvid = f"{resolved['preset_id']}@{resolved['version_tag']}"
        broker_type = str(data.get("broker_type") or "ctrader_demo")[:40]
        conn_state = str(data.get("connection_state") or ("practice" if broker_type in PRACTICE_BROKERS else "connected"))[:32]
        label = str(data.get("label") or f"{resolved['firm']} {int(init_bal // 1000)}K")[:80]
        is_enabled = 1 if data.get("is_enabled", True) else 0
        activate = bool(data.get("activate", True))

        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                existing = db.execute("SELECT COUNT(*) FROM prop_accounts WHERE user_id=?", (uid,)).fetchone()[0]
                is_active = 1 if (activate or existing == 0) else 0
                if is_active:
                    db.execute("UPDATE prop_accounts SET is_active=0 WHERE user_id=?", (uid,))
                db.execute(
                    """INSERT INTO prop_accounts(
                        id, user_id, preset_id, ruleset_version_id, firm, program, label, phase,
                        is_enabled, is_active, broker_type, broker_account_id, status, connection_state,
                        drawdown_model, reset_timezone, reset_time, initial_balance, balance, equity,
                        day_start_balance, day_start_equity, hwm_balance, hwm_equity, eod_hwm_balance,
                        safety_buffer_pct, is_daily_locked, is_breached, auto_close_outside_breach,
                        trading_days_completed, last_reset_ts, last_sync_ts, tilt_cooldown_until,
                        outside_trade_alert, rules_config, created_at, updated_at
                    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        aid, uid, resolved["preset_id"], rvid, resolved["firm"], resolved["program"],
                        label, phase, is_enabled, is_active, broker_type,
                        str(data.get("broker_account_id") or "")[:64], "safe", conn_state,
                        resolved["drawdown_model"], resolved["reset_timezone"], resolved["reset_time"],
                        init_bal, bal, eq, day_bal, day_eq, hwm_bal, hwm_eq, eod_hwm,
                        safety_pct, 0, 0, 1 if data.get("auto_close_outside_breach") else 0,
                        int(data.get("trading_days_completed") or 0),
                        float(data.get("last_reset_ts") or now),
                        float(data.get("last_sync_ts") or now),
                        0.0, None, json.dumps(overrides), now, now,
                    ),
                )
                db.execute(
                    """INSERT INTO prop_audit_events(prop_account_id, user_id, event_type, severity, message, payload_json, created_at)
                       VALUES(?,?,?,?,?,?,?)""",
                    (
                        aid, uid, "ACCOUNT_CREATED", "info",
                        f"Created {resolved['firm']} {resolved['program']} ({phase}) prop profile",
                        json.dumps({"preset_id": resolved["preset_id"], "initial_balance": init_bal}),
                        now,
                    ),
                )
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise
        acct = self.get_account(uid, aid)
        assert acct is not None
        return acct

    def list_accounts(self, user_id: Any) -> list[dict[str, Any]]:
        uid = str(user_id)
        with self._lock, self._conn() as db:
            rows = db.execute(
                "SELECT * FROM prop_accounts WHERE user_id=? ORDER BY is_active DESC, created_at ASC",
                (uid,),
            ).fetchall()
        return [self._row_to_account(r) for r in rows]

    def list_enabled_accounts(self) -> list[dict[str, Any]]:
        with self._lock, self._conn() as db:
            rows = db.execute(
                "SELECT * FROM prop_accounts WHERE is_enabled=1 ORDER BY updated_at DESC"
            ).fetchall()
        return [self._row_to_account(r) for r in rows]

    def get_account(self, user_id: Any, account_id: str) -> Optional[dict[str, Any]]:
        uid = str(user_id)
        with self._lock, self._conn() as db:
            row = db.execute(
                "SELECT * FROM prop_accounts WHERE id=? AND user_id=?",
                (str(account_id), uid),
            ).fetchone()
        return self._row_to_account(row) if row else None

    def get_account_by_id(self, account_id: str) -> Optional[dict[str, Any]]:
        with self._lock, self._conn() as db:
            row = db.execute("SELECT * FROM prop_accounts WHERE id=?", (str(account_id),)).fetchone()
        return self._row_to_account(row) if row else None

    def get_active_account(self, user_id: Any) -> Optional[dict[str, Any]]:
        uid = str(user_id)
        with self._lock, self._conn() as db:
            row = db.execute(
                """SELECT * FROM prop_accounts WHERE user_id=?
                   ORDER BY is_active DESC, is_enabled DESC, created_at ASC LIMIT 1""",
                (uid,),
            ).fetchone()
        return self._row_to_account(row) if row else None

    def update_account(self, user_id: Any, account_id: str, patch: dict[str, Any]) -> Optional[dict[str, Any]]:
        uid = str(user_id)
        cur = self.get_account(uid, account_id)
        if not cur:
            return None
        now = time.time()
        rules_cfg = dict(cur.get("rules_config") or {})
        if isinstance(patch.get("rules_config"), dict):
            rules_cfg.update(patch["rules_config"])
        for k in (
            "drawdown_model",
            "daily_loss_basis",
            "daily_loss_amount_basis",
            "reset_timezone",
            "reset_time",
            "profit_target_pct",
            "daily_loss_pct",
            "max_loss_pct",
            "min_trading_days",
            "min_profitable_day_pct",
            "consistency_cap_pct",
            "news_restriction_enabled",
            "news_window_minutes_before",
            "news_window_minutes_after",
            "weekend_holding_allowed",
            "max_risk_per_trade_pct",
            "protect_the_pass",
        ):
            if k in patch:
                rules_cfg[k] = patch[k]

        phase = str(patch.get("phase") or cur["phase"])
        if phase not in prop_presets.VALID_PHASES:
            phase = cur["phase"]
        resolved = prop_presets.resolve_account_rules(cur["preset_id"], phase, rules_cfg)

        fields = {
            "label": str(patch.get("label", cur["label"]))[:80],
            "phase": phase,
            "is_enabled": 1 if patch.get("is_enabled", cur["is_enabled"]) else 0,
            "broker_type": str(patch.get("broker_type", cur["broker_type"]))[:40],
            "broker_account_id": str(patch.get("broker_account_id", cur["broker_account_id"]))[:64],
            "drawdown_model": resolved["drawdown_model"],
            "reset_timezone": resolved["reset_timezone"],
            "reset_time": resolved["reset_time"],
            "safety_buffer_pct": max(
                0.0, min(95.0, float(patch.get("safety_buffer_pct", cur["safety_buffer_pct"])))
            ),
            "auto_close_outside_breach": 1
            if patch.get("auto_close_outside_breach", cur["auto_close_outside_breach"])
            else 0,
            "is_daily_locked": 1 if patch.get("is_daily_locked", cur["is_daily_locked"]) else 0,
            "is_breached": 1 if patch.get("is_breached", cur["is_breached"]) else 0,
            "tilt_cooldown_until": float(patch.get("tilt_cooldown_until", cur["tilt_cooldown_until"]) or 0.0),
            "rules_config": json.dumps(rules_cfg),
            "updated_at": now,
        }
        if "outside_trade_alert" in patch:
            fields["outside_trade_alert"] = (
                json.dumps(patch["outside_trade_alert"]) if patch["outside_trade_alert"] is not None else None
            )
        if "connection_state" in patch:
            fields["connection_state"] = str(patch["connection_state"])[:32]
        if "status" in patch:
            fields["status"] = str(patch["status"])[:32]
        if "balance" in patch and patch["balance"] is not None:
            fields["balance"] = float(patch["balance"])
        if "equity" in patch and patch["equity"] is not None:
            fields["equity"] = float(patch["equity"])

        set_sql = ", ".join(f"{k}=?" for k in fields)
        vals = list(fields.values())
        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                if patch.get("is_active"):
                    db.execute("UPDATE prop_accounts SET is_active=0 WHERE user_id=?", (uid,))
                    db.execute(
                        f"UPDATE prop_accounts SET {set_sql}, is_active=1 WHERE id=? AND user_id=?",
                        (*vals, account_id, uid),
                    )
                else:
                    db.execute(
                        f"UPDATE prop_accounts SET {set_sql} WHERE id=? AND user_id=?",
                        (*vals, account_id, uid),
                    )
                db.execute(
                    """INSERT INTO prop_audit_events(prop_account_id, user_id, event_type, severity, message, payload_json, created_at)
                       VALUES(?,?,?,?,?,?,?)""",
                    (
                        account_id, uid, "ACCOUNT_UPDATED", "info",
                        f"Updated prop rules/settings ({phase})",
                        json.dumps({k: v for k, v in patch.items() if k != "rules_config"}),
                        now,
                    ),
                )
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise
        return self.get_account(uid, account_id)

    def toggle_account(
        self,
        user_id: Any,
        account_id: str,
        is_enabled: Optional[bool] = None,
        activate: bool = True,
    ) -> Optional[dict[str, Any]]:
        uid = str(user_id)
        cur = self.get_account(uid, account_id)
        if not cur:
            return None
        new_enabled = (not cur["is_enabled"]) if is_enabled is None else bool(is_enabled)
        now = time.time()
        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                if activate:
                    db.execute("UPDATE prop_accounts SET is_active=0 WHERE user_id=?", (uid,))
                    db.execute(
                        "UPDATE prop_accounts SET is_enabled=?, is_active=1, updated_at=? WHERE id=? AND user_id=?",
                        (1 if new_enabled else 0, now, account_id, uid),
                    )
                else:
                    db.execute(
                        "UPDATE prop_accounts SET is_enabled=?, updated_at=? WHERE id=? AND user_id=?",
                        (1 if new_enabled else 0, now, account_id, uid),
                    )
                db.execute(
                    """INSERT INTO prop_audit_events(prop_account_id, user_id, event_type, severity, message, payload_json, created_at)
                       VALUES(?,?,?,?,?,?,?)""",
                    (
                        account_id, uid, "PROP_MODE_TOGGLED", "info",
                        f"Prop Mode {'enabled' if new_enabled else 'disabled'}",
                        json.dumps({"is_enabled": new_enabled, "is_active": activate}),
                        now,
                    ),
                )
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise
        return self.get_account(uid, account_id)

    def unlock_daily_lock(self, user_id: Any, account_id: str, reflection: str) -> Optional[dict[str, Any]]:
        """Lift a daily soft-lock only after recording a non-empty trader reflection."""
        clean = str(reflection or "").strip()
        if len(clean) < 6:
            raise ValueError("Write a brief 1-line reflection (at least 6 characters) before unlocking.")
        uid = str(user_id)
        now = time.time()
        acct = self.get_account(uid, account_id)
        if not acct:
            return None
        if acct.get("is_breached"):
            raise ValueError("Cannot unlock an account that has breached a firm hard drawdown limit.")
        updated = self.update_telemetry(
            account_id,
            {"is_daily_locked": False, "status": "caution", "updated_at": now},
        )
        self.record_audit_event(
            account_id,
            uid,
            "DAILY_UNLOCK_REFLECTION",
            f"Daily lock lifted after reflection: {clean[:220]}",
            severity="warning",
            payload={"reflection": clean[:500]},
            created_at=now,
        )
        return updated

    def reset_breach(self, user_id: Any, account_id: str, *, disable: bool = False) -> Optional[dict[str, Any]]:
        """Reset a false breach flag (e.g. caused by a balance mismatch with a smaller personal account)."""
        uid = str(user_id)
        now = time.time()
        acct = self.get_account(uid, account_id)
        if not acct:
            return None
        init_b = float(acct.get("initial_balance") or 0.0)
        cur_b = float(acct.get("balance") or 0.0)
        updates: dict[str, Any] = {
            "is_breached": False,
            "is_daily_locked": False,
            "status": "safe",
            "updated_at": now,
        }
        if init_b > 0 and cur_b < init_b * 0.25:
            updates["balance"] = init_b
            updates["equity"] = init_b
            updates["day_start_balance"] = init_b
            updates["day_start_equity"] = init_b
            updates["hwm_balance"] = max(float(acct.get("hwm_balance") or 0.0), init_b)
            updates["hwm_equity"] = max(float(acct.get("hwm_equity") or 0.0), init_b)
        updated = self.update_telemetry(account_id, updates)
        if disable:
            updated = self.toggle_account(uid, account_id, is_enabled=False, activate=False)
        self.record_audit_event(
            account_id,
            uid,
            "BREACH_RESET",
            f"Breach flag reset{' and Prop Mode disabled' if disable else ''}.",
            severity="warning",
            payload={"disable": bool(disable), "restored_balance": updates.get("balance")},
            created_at=now,
        )
        return updated

    def delete_account(self, user_id: Any, account_id: str) -> bool:
        uid = str(user_id)
        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                cur = db.execute("DELETE FROM prop_accounts WHERE id=? AND user_id=?", (str(account_id), uid))
                deleted = cur.rowcount > 0
                if deleted:
                    nxt = db.execute(
                        "SELECT id FROM prop_accounts WHERE user_id=? ORDER BY created_at ASC LIMIT 1", (uid,)
                    ).fetchone()
                    if nxt:
                        db.execute("UPDATE prop_accounts SET is_active=1 WHERE id=?", (nxt["id"],))
                db.execute("COMMIT")
                return deleted
            except Exception:
                db.execute("ROLLBACK")
                raise

    def update_telemetry(
        self,
        account_id: str,
        updates: dict[str, Any],
        trading_date: Optional[str] = None,
        daily_realized_pnl: Optional[float] = None,
        profitable_day_met: Optional[bool] = None,
    ) -> Optional[dict[str, Any]]:
        """Persist live balance/equity/floors/status and upsert prop_daily_stats."""
        cur = self.get_account_by_id(account_id)
        if not cur:
            return None
        now = float(updates.get("updated_at") or time.time())
        allowed = (
            "broker_account_id", "balance", "equity", "day_start_balance", "day_start_equity",
            "hwm_balance", "hwm_equity", "eod_hwm_balance",
            "status", "connection_state", "is_daily_locked", "is_breached",
            "trading_days_completed", "last_reset_ts", "last_sync_ts",
            "tilt_cooldown_until", "outside_trade_alert",
        )
        cols: dict[str, Any] = {"updated_at": now}
        for k in allowed:
            if k not in updates:
                continue
            v = updates[k]
            if k in ("is_daily_locked", "is_breached"):
                cols[k] = 1 if v else 0
            elif k == "outside_trade_alert":
                cols[k] = json.dumps(v) if v is not None else None
            else:
                cols[k] = v

        set_sql = ", ".join(f"{k}=?" for k in cols)
        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                db.execute(
                    f"UPDATE prop_accounts SET {set_sql} WHERE id=?",
                    (*cols.values(), account_id),
                )
                if trading_date:
                    bal = float(updates.get("balance", cur["balance"]))
                    eq = float(updates.get("equity", cur["equity"]))
                    s_bal = float(updates.get("day_start_balance", cur["day_start_balance"]))
                    s_eq = float(updates.get("day_start_equity", cur["day_start_equity"]))
                    pnl = float(daily_realized_pnl if daily_realized_pnl is not None else (bal - s_bal))
                    stat_id = f"{account_id}:{trading_date}"
                    db.execute(
                        """INSERT INTO prop_daily_stats(
                            id, prop_account_id, trading_date, start_balance, start_equity,
                            end_balance, end_equity, realized_pnl, trades_count, profitable_day_met
                        ) VALUES(?,?,?,?,?,?,?,?,?,?)
                        ON CONFLICT(prop_account_id, trading_date) DO UPDATE SET
                            end_balance=excluded.end_balance,
                            end_equity=excluded.end_equity,
                            realized_pnl=excluded.realized_pnl,
                            profitable_day_met=MAX(prop_daily_stats.profitable_day_met, excluded.profitable_day_met)""",
                        (
                            stat_id, account_id, trading_date, s_bal, s_eq,
                            bal, eq, round(pnl, 2), 0, 1 if profitable_day_met else 0,
                        ),
                    )
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise
        return self.get_account_by_id(account_id)

    def record_audit_event(
        self,
        prop_account_id: str,
        user_id: Any,
        event_type: str,
        message: str,
        *,
        severity: str = "info",
        payload: Optional[dict[str, Any]] = None,
        created_at: Optional[float] = None,
    ) -> int:
        """Append-only immutable audit trail insert."""
        ts = float(created_at if created_at is not None else time.time())
        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                cur = db.execute(
                    """INSERT INTO prop_audit_events(
                        prop_account_id, user_id, event_type, severity, message, payload_json, created_at
                    ) VALUES(?,?,?,?,?,?,?)""",
                    (
                        str(prop_account_id), str(user_id), str(event_type)[:64],
                        str(severity)[:16], str(message)[:500],
                        json.dumps(payload or {}), ts,
                    ),
                )
                db.execute("COMMIT")
                return int(cur.lastrowid or 0)
            except Exception:
                db.execute("ROLLBACK")
                raise

    def list_audit_events(self, user_id: Any, account_id: str, limit: int = 200) -> list[dict[str, Any]]:
        uid = str(user_id)
        lim = max(1, min(1000, int(limit)))
        with self._lock, self._conn() as db:
            rows = db.execute(
                """SELECT id, prop_account_id, user_id, event_type, severity, message, payload_json, created_at
                   FROM prop_audit_events
                   WHERE prop_account_id=? AND user_id=?
                   ORDER BY created_at DESC, id DESC LIMIT ?""",
                (str(account_id), uid, lim),
            ).fetchall()
        out = []
        for r in rows:
            item = dict(r)
            try:
                item["payload"] = json.loads(item.pop("payload_json") or "{}")
            except (TypeError, ValueError):
                item["payload"] = {}
            out.append(item)
        return out

    @staticmethod
    def _safe_csv_cell(val: Any) -> str:
        s = str(val if val is not None else "")
        if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
            return "'" + s
        return s

    def export_audit_csv(self, user_id: Any, account_id: str) -> str:
        events = self.list_audit_events(user_id, account_id, limit=1000)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["id", "prop_account_id", "timestamp", "event_type", "severity", "message", "payload"])
        for ev in events:
            writer.writerow([
                ev["id"],
                self._safe_csv_cell(ev["prop_account_id"]),
                ev["created_at"],
                self._safe_csv_cell(ev["event_type"]),
                self._safe_csv_cell(ev["severity"]),
                self._safe_csv_cell(ev["message"]),
                self._safe_csv_cell(json.dumps(ev["payload"])),
            ])
        return buf.getvalue()

    def get_daily_stats(self, account_id: str) -> list[dict[str, Any]]:
        with self._lock, self._conn() as db:
            rows = db.execute(
                "SELECT * FROM prop_daily_stats WHERE prop_account_id=? ORDER BY trading_date ASC",
                (str(account_id),),
            ).fetchall()
        return [dict(r) for r in rows]

    def enrich_account(
        self,
        acct: dict[str, Any],
        *,
        now_ts: Optional[float] = None,
        econ_mod: Any = None,
        ctrader_mod: Any = None,
        symbol: Optional[str] = None,
    ) -> dict[str, Any]:
        """Return full API-ready Prop Account view with computed floors, consistency, and coach tip."""
        ts = float(now_ts if now_ts is not None else time.time())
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
        status = prop_engine.classify_status(acct, floors, ts)
        next_reset = prop_engine.next_reset_timestamp(ts, rules["reset_timezone"], rules["reset_time"])

        stats = self.get_daily_stats(acct["id"])
        daily_profits = {s["trading_date"]: float(s["realized_pnl"] or 0.0) for s in stats}
        total_net_profit = round(float(acct["balance"]) - float(acct["initial_balance"]), 2)
        consistency = prop_engine.evaluate_consistency(
            daily_profits, total_net_profit, rules.get("consistency_cap_pct")
        )

        profit_target_pct = rules.get("profit_target_pct")
        profit_target_amt = (
            round(float(acct["initial_balance"]) * float(profit_target_pct) / 100.0, 2)
            if profit_target_pct is not None
            else None
        )
        profit_progress_pct = (
            round(max(0.0, (total_net_profit / profit_target_amt) * 100.0), 2)
            if profit_target_amt and profit_target_amt > 0
            else None
        )

        news_info = {"restricted": False, "reason": None}
        if symbol:
            news_info = prop_engine.check_news_restriction(
                symbol, ts, rules["phase_cfg"], econ_mod, ctrader_mod
            )
        wk_info = prop_engine.check_weekend_cutoff(
            ts, rules["phase_cfg"], tz_name=rules["reset_timezone"]
        )
        news_warn = {"warning": False, "reason": None, "minutes_to_event": None}
        if symbol:
            news_warn = prop_engine.check_upcoming_news_warning(
                symbol, ts, rules["phase_cfg"], econ_mod, ctrader_mod, lead_minutes=15
            )
        ptp = prop_engine.compute_protect_the_pass(
            {**acct, "max_risk_per_trade_pct": rules.get("max_risk_per_trade_pct", 1.0)},
            {**rules, **rules.get("phase_cfg", {}), **(acct.get("rules_config") or {})},
        )
        coach_tip = prop_engine.single_action_coach_tip(
            {**acct, "status": status},
            floors,
            {
                "outside_trade_alert": acct.get("outside_trade_alert"),
                "news_restricted": news_info["restricted"],
                "weekend_restricted": wk_info["restricted"],
                "news_warning": news_warn.get("reason"),
                "weekend_warning": wk_info.get("reason") if wk_info.get("warning") else None,
                "protect_the_pass_reason": ptp.get("reason"),
                "min_trading_days": rules.get("min_trading_days"),
            },
        )
        btype = str(acct.get("broker_type") or "practice")
        bid = str(acct.get("broker_account_id") or "").strip()
        if btype == "ctrader_live":
            source_lbl = f"cTrader Live #{bid}" if bid else "cTrader Live"
        elif btype == "ctrader_demo":
            source_lbl = f"cTrader Demo #{bid}" if bid else "cTrader Demo"
        else:
            source_lbl = "Practice Paper"

        return {
            **acct,
            "status": status,
            "broker_source_label": source_lbl,
            "drawdown_model": rules["drawdown_model"],
            "reset_timezone": rules["reset_timezone"],
            "reset_time": rules["reset_time"],
            "next_reset_ts": next_reset,
            "daily_loss_used": floors["daily_loss_used"],
            "daily_loss_limit": floors["daily_loss_limit"],
            "daily_loss_room": floors["daily_loss_room"],
            "daily_loss_floor": floors["daily_loss_floor"],
            "max_loss_used": floors["max_loss_used"],
            "max_loss_limit": floors["max_loss_limit"],
            "max_loss_room": floors["max_loss_room"],
            "max_loss_floor": floors["max_loss_floor"],
            "internal_daily_floor": floors["internal_daily_floor"],
            "internal_max_floor": floors["internal_max_floor"],
            "safety_buffer_room": floors["safety_buffer_room"],
            "profit_target_pct": profit_target_pct,
            "profit_target_amount": profit_target_amt,
            "profit_progress_pct": profit_progress_pct,
            "min_trading_days": int(rules.get("min_trading_days") or 0),
            "best_day_profit": consistency["best_day_profit"],
            "total_net_profit": total_net_profit,
            "consistency_cap_pct": rules.get("consistency_cap_pct"),
            "consistency_share_pct": consistency["share_pct"],
            "consistency_compliant": consistency["compliant"],
            "news_restriction_active": bool(news_info["restricted"]),
            "news_restriction_reason": news_info.get("reason"),
            "upcoming_news_warning": news_warn.get("reason"),
            "upcoming_news_minutes": news_warn.get("minutes_to_event"),
            "weekend_holding_allowed": bool(rules.get("weekend_holding_allowed", True)),
            "weekend_cutoff_active": bool(wk_info["restricted"]),
            "weekend_cutoff_reason": wk_info.get("reason") if wk_info["restricted"] else None,
            "weekend_warning": wk_info.get("reason") if wk_info.get("warning") else None,
            "weekend_warning_minutes": wk_info.get("minutes_to_cutoff") if wk_info.get("warning") else None,
            "protect_the_pass_active": ptp["active"],
            "protect_the_pass_tier": ptp["tier"],
            "protect_the_pass_reason": ptp.get("reason"),
            "effective_max_risk_pct": ptp["effective_max_risk_pct"],
            "verified_at": rules["verified_at"],
            "version_tag": rules["version_tag"],
            "api_bot_policy": rules["api_bot_policy"],
            "us_ctrader_supported": rules["us_ctrader_supported"],
            "max_ctrader_allocation_usd": rules.get("max_ctrader_allocation_usd"),
            "max_risk_per_trade_pct": rules.get("max_risk_per_trade_pct", 1.0),
            "coach_tip": coach_tip,
            "resolved_rules": rules,
            "disclaimer": "App-Calculated · Firm server records remain the sole official authority",
        }

    def delete_user_data(self, uid: Any) -> int:
        if uid is None:
            return 0
        uid_str = str(uid)
        with self._lock, self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                c1 = db.execute("DELETE FROM prop_accounts WHERE user_id=?", (uid_str,))
                c2 = db.execute("DELETE FROM prop_audit_events WHERE user_id=?", (uid_str,))
                db.execute("COMMIT")
                return int((c1.rowcount or 0) + (c2.rowcount or 0))
            except Exception:
                db.execute("ROLLBACK")
                raise


_default_store: Optional[PropStore] = None
_default_lock = threading.Lock()


def get_store() -> PropStore:
    global _default_store
    with _default_lock:
        if _default_store is None:
            _default_store = PropStore()
        return _default_store


def delete_user_data(uid: Any) -> int:
    return get_store().delete_user_data(uid)
