#!/usr/bin/env bash
# Fresh-container setup and the checks to run before every commit.
#   scripts/agent_check.sh            setup (if needed) + unit + node tests
#   scripts/agent_check.sh --browser  also every Playwright browser suite (~10 min)
#   scripts/agent_check.sh --setup    setup only
# Verified 7 Dec 2026 in a cloud container on Python 3.13.
set -u
cd "$(dirname "$0")/.."

setup() {
  # requirements.txt pins need Python 3.12 (the Docker image). Elsewhere install
  # the same packages unpinned; pywebpush may fail to build, notify.py copes.
  if ! python3 -c "import fastapi, pandas, pytest, httpx" 2>/dev/null; then
    pip install -q -r requirements.txt 2>/dev/null || pip install -q \
      fastapi "uvicorn[standard]" starlette pydantic anyio websockets yfinance \
      pandas numpy requests multitasking cryptography pytest httpx
  fi
  # Python Playwright must match the preinstalled browser build, which matches
  # the preinstalled Node Playwright. A newer pip version looks for a browser
  # build that is not there ("Executable doesn't exist ... headless_shell-NNNN").
  local want have
  want=$(cd /tmp && node -e "console.log(require('playwright/package.json').version)" 2>/dev/null)
  have=$(python3 -c "from importlib.metadata import version; print(version('playwright'))" 2>/dev/null)
  if [ -n "$want" ] && [ "$want" != "$have" ]; then pip install -q "playwright==$want"; fi
}

setup
[ "${1:-}" = "--setup" ] && exit 0

fail=0
echo "== unit (pytest; browser suites are excluded by tests/conftest.py)"
python3 -m pytest -q tests 2>&1 | tail -3
[ "${PIPESTATUS[0]}" = 0 ] || fail=1

echo "== node"
for t in tests/*.cjs tests/*.test.js; do
  node "$t" >/dev/null 2>&1 || { echo "FAIL $t"; fail=1; }
done

if [ "${1:-}" = "--browser" ]; then
  echo "== browser (each is a stand-alone script)"
  for t in tests/test_*browser*.py; do
    if timeout 300 python3 "$t" >/dev/null 2>&1; then echo "ok   $t"; else echo "FAIL $t  (rerun: python3 $t)"; fail=1; fi
  done
fi

[ $fail = 0 ] && echo "ALL CHECKS PASSED" || echo "SOME CHECKS FAILED"
exit $fail
