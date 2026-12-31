#!/bin/sh
# Starts as root, makes the persistent disk writable by the app user, drops
# privileges, runs the server. A host (Render, Fly) mounts the disk at
# /var/data owned by root; without this step the app user cannot open its
# SQLite files there and every module silently falls back to the container's
# ephemeral disk — the very thing the disk is meant to prevent.
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p /var/data
  chown app:app /var/data 2>/dev/null || true
  # files an earlier root-run deploy may have left behind
  find /var/data -maxdepth 1 -type f ! -user app -exec chown app:app {} + 2>/dev/null || true
  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=app --regid=app --init-groups "$0" "$@"
  fi
  exec su -s /bin/sh app -c 'exec "$0" "$@"' -- "$0" "$@"
fi
# Generate shared per-boot loopback secret for APEX <-> ProTrader cTrader execution bridge
if [ -z "${APEX_INTERNAL_TOKEN:-}" ]; then
  APEX_INTERNAL_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(24))' 2>/dev/null || echo apex-loopback-secret)"
  export APEX_INTERNAL_TOKEN
fi
export PROTRADER_INTERNAL_URL="http://127.0.0.1:${PORT:-8000}"

# Start bundled PROTrader APEX engine on private loopback 127.0.0.1:4177 (persisting to /var/data)
if [ "${PROTRADER_USABILITY_SANDBOX:-0}" != "1" ] && [ -f /app/apex/server/dist/index.js ] && command -v node >/dev/null 2>&1; then
  # run.mjs starts the same engine with our repairs (apex/fixes)
  APEX_START=/app/apex/run.mjs; [ -f "$APEX_START" ] || APEX_START=/app/apex/server/dist/index.js
  (
    while true; do
      PORT=4177 APEX_DATA_DIR=/var/data PROTRADER_INTERNAL_URL="$PROTRADER_INTERNAL_URL" APEX_INTERNAL_TOKEN="$APEX_INTERNAL_TOKEN" node "$APEX_START"
      EXIT_CODE=$?
      echo "[APEX] Engine exited with code $EXIT_CODE — restarting in 2s..." >&2
      sleep 2
    done
  ) &
fi
exec "$@"
