# ─────────────────────────────────────────────────────────────────────────────
#  Trading Bot — container image
#
#  Runs the FastAPI dashboard + PROTrader mobile terminal. Portable to any
#  host that runs containers: Render, Fly.io, Railway, a VPS, your own NAS.
#
#    docker build -t trading-bot .
#    docker run -p 8000:8000 trading-bot
# ─────────────────────────────────────────────────────────────────────────────
FROM node:22-slim AS apex-runtime
WORKDIR /apex
COPY apex/package.json ./
RUN npm install --omit=dev --no-audit --no-fund

FROM python:3.12-slim

# Fail fast, no .pyc litter, unbuffered logs so the host captures them live.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MALLOC_ARENA_MAX=2 \
    PORT=8000

WORKDIR /app

# curl is only for the health check below.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*

# Dependencies first so they cache separately from the app source.
COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

# App source. .dockerignore keeps logs, venv and pid files out.
COPY dashboard.py usability_sandbox.py apex_bridge.py apex_follow.py apex_slow.py oracle_api.py accounts.py risk_policy.py decision_dna.py stand_aside.py stand_aside_exercise.py journal_store.py trading_day.py econ_events.py econ_calendar.json aria_ai.py claude_credits.py aria_voice.py mt5_bridge.py notify.py community_rules.py community_store.py community_api.py grok_quantum_bot.py protrader_mobile.html landing.html chart_lab.html ./
COPY prop_presets.py prop_engine.py prop_store.py prop_worker.py prop_api.py ./
COPY ctrader_trade.py ctrader_link.py ctrader_demo_risk.py ctrader_demo_orders.py ctrader_demo_wire.py ctrader_workspace_preview.py ctrader_hosted_preview.py ctrader_production.py ./
COPY ctrader_proto ./ctrader_proto
COPY sentinel.py sentinel_live.py sentinel_core.py sentinel_engine.py sentinel_replay.py sentinel_baseline.json ./
# Research loop (sentinel_research.py) and the committed research library it
# serves read-only; experiments and the history cache stay out of the image.
COPY sentinel_research.py research_lab.py research_library.py joel_twin.py paper_monitor.py contract_book.py drift.py ./
COPY research/research.db research/library.json research/hypotheses.json ./research/
COPY vendor ./vendor
COPY static ./static

# Bundled PROTrader APEX autonomous microservice (runs locally on 127.0.0.1:4177 behind /apex/)
COPY --from=apex-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=apex-runtime /apex/node_modules /app/apex/node_modules
COPY apex/package.json /app/apex/package.json
COPY apex/server/dist /app/apex/server/dist
COPY apex/client/dist /app/apex/client/dist
# Our repairs to it, and the file that starts it with them on
COPY apex/run.mjs /app/apex/run.mjs
COPY apex/fixes /app/apex/fixes

# Run as a non-root user. The entrypoint starts as root only long enough to
# make the persistent disk at /var/data writable by that user (a host mounts
# it root-owned), then drops privileges before uvicorn starts.
RUN useradd --create-home --shell /usr/sbin/nologin app && chown -R app:app /app
RUN mkdir -p /var/data && chown app:app /var/data
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

# Hosts like Render/Railway inject $PORT — honour it. Single worker on purpose:
# in-memory state (quote cache, alerts, history cache) lives in one process.
CMD ["sh", "-c", "uvicorn dashboard:app --host 0.0.0.0 --port ${PORT} --workers 1 --no-access-log --proxy-headers --forwarded-allow-ips='*'"]
