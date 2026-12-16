-- Prop Mode PostgreSQL Schema (Section 5 Reference DDL)
-- Portable mirror of prop_store.py SQLite WAL tables for future Postgres migration.

CREATE TABLE IF NOT EXISTS prop_firms (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    us_ctrader_supported BOOLEAN NOT NULL DEFAULT FALSE,
    api_bot_policy  TEXT NOT NULL DEFAULT 'allowed',
    notes           TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ruleset_versions (
    id              TEXT PRIMARY KEY,
    firm_id         TEXT NOT NULL REFERENCES prop_firms(id) ON DELETE CASCADE,
    program         TEXT NOT NULL,
    version_tag     TEXT NOT NULL,
    verified_at     DATE NOT NULL,
    rules_json      JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prop_accounts (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    preset_id       TEXT NOT NULL,
    ruleset_version_id TEXT REFERENCES ruleset_versions(id),
    firm            TEXT NOT NULL,
    program         TEXT NOT NULL,
    label           TEXT NOT NULL DEFAULT '',
    phase           TEXT NOT NULL DEFAULT 'phase_1',
    is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
    broker_type     TEXT NOT NULL DEFAULT 'ctrader_demo',
    broker_account_id TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'safe',
    connection_state TEXT NOT NULL DEFAULT 'connected',
    drawdown_model  TEXT NOT NULL DEFAULT 'STATIC',
    reset_timezone  TEXT NOT NULL DEFAULT 'Europe/Prague',
    reset_time      TEXT NOT NULL DEFAULT '00:00:00',
    initial_balance DOUBLE PRECISION NOT NULL,
    balance         DOUBLE PRECISION NOT NULL,
    equity          DOUBLE PRECISION NOT NULL,
    day_start_balance DOUBLE PRECISION NOT NULL,
    day_start_equity  DOUBLE PRECISION NOT NULL,
    hwm_balance     DOUBLE PRECISION NOT NULL,
    hwm_equity      DOUBLE PRECISION NOT NULL,
    eod_hwm_balance DOUBLE PRECISION NOT NULL,
    safety_buffer_pct DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    is_daily_locked BOOLEAN NOT NULL DEFAULT FALSE,
    is_breached     BOOLEAN NOT NULL DEFAULT FALSE,
    auto_close_outside_breach BOOLEAN NOT NULL DEFAULT FALSE,
    trading_days_completed INTEGER NOT NULL DEFAULT 0,
    last_reset_ts   DOUBLE PRECISION NOT NULL,
    last_sync_ts    DOUBLE PRECISION NOT NULL,
    tilt_cooldown_until DOUBLE PRECISION NOT NULL DEFAULT 0,
    outside_trade_alert JSONB,
    rules_config    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      DOUBLE PRECISION NOT NULL,
    updated_at      DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS prop_daily_stats (
    id              TEXT PRIMARY KEY,
    prop_account_id TEXT NOT NULL REFERENCES prop_accounts(id) ON DELETE CASCADE,
    trading_date    DATE NOT NULL,
    start_balance   DOUBLE PRECISION NOT NULL,
    start_equity    DOUBLE PRECISION NOT NULL,
    end_balance     DOUBLE PRECISION,
    end_equity      DOUBLE PRECISION,
    realized_pnl    DOUBLE PRECISION NOT NULL DEFAULT 0,
    trades_count    INTEGER NOT NULL DEFAULT 0,
    profitable_day_met BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE(prop_account_id, trading_date)
);

CREATE TABLE IF NOT EXISTS prop_audit_events (
    id              BIGSERIAL PRIMARY KEY,
    prop_account_id TEXT NOT NULL REFERENCES prop_accounts(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL,
    event_type      TEXT NOT NULL,
    severity        TEXT NOT NULL DEFAULT 'info',
    message         TEXT NOT NULL,
    payload_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      DOUBLE PRECISION NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_account_time
    ON prop_audit_events (prop_account_id, created_at DESC);
