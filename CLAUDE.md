# ProTrader — notes for Claude

Always-on context, read at the start of every session. Keep it short: every line
here is paid for on every task. Procedures belong in a skill under `.claude/skills/`,
lessons in `.claude/lessons/`. If you add a line here, look for one to cut.

## Verified facts about this workspace

- One FastAPI app (`dashboard:app`), run with **one uvicorn worker**: live state
  (bridge queues, paper watcher, Sentinel) is in process memory. Never suggest a
  second worker or instance.
- Render deploys every push to `main` (`autoDeploy: true`). Durable files live on
  the 5 GB disk at `/var/data`; `GET /api/health` reports `"persistent"`.
- The frontend is the single file `protrader_mobile.html`. A service worker caches
  it: **bump `CACHE_VERSION` in `static/sw.js` whenever the shell changes**.
- Market data and the chart use **Deriv** prices. Real orders go only to the owner's
  accounts: **MT5** through `mt5_bridge.py` and the `mt5/PROTraderBridge.mq5` EA, or
  his own live cTrader account when `CTRADER_TRADE_LIVE_OWNER` is set. Users trade their
  **own cTrader demo** accounts (`ctrader_trade.py`, see `CTRADER_USER_TRADING.md`),
  off unless `CTRADER_TRADE=1`. Other `ctrader_*` pilots are owner-only and off.
- `main` moves fast and other sessions push to it. Each cloud session starts in a
  fresh container: run `git fetch origin main` and build on the current `main`,
  never on a stale branch tip.

## Guardrails

- Anything that can place, change or close a **real** order: read
  `.claude/skills/live-orders/SKILL.md` first. Never send a real order yourself.
- Before every commit: run `.claude/skills/protrader-verify` (`scripts/agent_check.sh`).
  Report failures exactly; never skip, disable or loosen a test to get green.
- Do not change the owner's credentials, billing, or provider activation
  (see `CLAUDE-CREDITS.md`) unless asked in so many words.

## How this project wants things done

- Commit subjects: `Area: plain-English sentence about the user-visible effect`
  (e.g. `Positions: a stop or target moved on the chart is the level that counts`).
- The owner is a trader, not a developer: give step-by-step guidance in plain words,
  say what they must click or check, and name what is verified versus assumed.
- After a task that taught something, run the `reflect` skill: it decides whether
  one evidence-backed lesson goes into `.claude/lessons/`.
