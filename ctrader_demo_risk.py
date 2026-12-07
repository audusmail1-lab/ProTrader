"""Phase 3 conservative risk policy for an isolated, single-account demo pilot."""
from dataclasses import dataclass
from decimal import Decimal, ROUND_FLOOR, ROUND_CEILING
import re

D = Decimal
MAX_RISK = D("1")                  # percent, not fraction
DAILY_LIMIT = D(".03")
COMBINED_LIMIT = D(".02")
MAX_LOTS = D(".10")
TICKS = D(100000)
# Explicit only: map the cTrader symbol to the existing Sentinel review slice.
ARIA_PROFILES = {
    "EURUSD": ("frxEURUSD", "M15", 15),
    "XAUUSD": ("frxXAUUSD", "M15", 15),
    "BTCUSD": ("cryBTCUSD", "H1", 60),
}
ID = re.compile(r"[A-Fa-f0-9]{32}\Z")


class Blocked(ValueError):
    """Only constant, non-sensitive error messages may be raised here."""


def number(raw):
    if not isinstance(raw, str) or not re.fullmatch(r"[0-9]{1,9}(\.[0-9]{1,5})?", raw):
        raise Blocked("Use a positive decimal with no more than five decimal places.")
    d = D(raw)
    if d <= 0:
        raise Blocked("Distances and risk must be positive.")
    return d


@dataclass(frozen=True)
class Intent:
    direction: str
    stop: Decimal
    target: Decimal
    risk: Decimal

    @classmethod
    def parse(cls, form, ceiling):
        if set(form) != {"direction", "stop", "target", "risk"} or form["direction"] not in ("buy", "sell"):
            raise Blocked("Choose buy or sell and enter stop, target and risk.")
        result = cls(form["direction"], *[number(form[key]) for key in ("stop", "target", "risk")])
        if result.risk > min(MAX_RISK, ceiling):
            raise Blocked("Risk exceeds the configured account cap.")
        return result


@dataclass(frozen=True)
class Snapshot:
    equity: Decimal
    start_equity: Decimal
    losses: int
    exposure: bool
    bid: Decimal
    ask: Decimal
    digits: int
    min_volume: int
    max_volume: int
    step_volume: int
    lot_size: int
    stop_min: Decimal
    target_min: Decimal
    fee_reserve: Decimal         # USD round-trip conservative reserve for pilot
    aria_ready: bool


def size(intent, s):
    if not s.aria_ready:
        raise Blocked("ARIA did not confirm this direction in the current session.")
    if s.exposure:
        raise Blocked("Close open positions and cancel pending orders before starting another demo order.")
    if s.losses >= 3:
        raise Blocked("The three-loss daily stop is active.")
    if s.start_equity <= 0 or s.equity <= 0:
        raise Blocked("Current and start-of-day equity must be available.")
    daily_remaining = s.equity - s.start_equity * (1 - DAILY_LIMIT)
    if daily_remaining <= 0:
        raise Blocked("The daily loss limit is active.")
    if not 0 <= s.digits <= 5 or not D(0) < s.bid <= s.ask:
        raise Blocked("Broker price details could not be verified.")
    if not 0 < s.min_volume <= s.max_volume or s.step_volume <= 0 or s.lot_size <= 0:
        raise Blocked("Broker sizing details could not be verified.")
    tick = D(1).scaleb(-s.digits)
    def aligned(x):
        return x >= tick and x % tick == 0
    if not aligned(intent.stop) or not aligned(intent.target):
        raise Blocked("Stop and target must align with the broker’s price increment.")
    spread = s.ask - s.bid
    slippage_points = 2
    buffer = slippage_points * tick
    if spread > intent.stop / 4 or intent.stop < s.stop_min + spread + buffer:
        raise Blocked("The stop is too close for the current spread or broker limit.")
    if intent.target < s.target_min + spread + buffer:
        raise Blocked("The target is too close for the current spread or broker limit.")
    entry = s.ask if intent.direction == "buy" else s.bid
    if (intent.stop if intent.direction == "buy" else intent.target) + buffer >= entry:
        raise Blocked("The protective prices must be positive.")
    if s.fee_reserve < 0:
        raise Blocked("Broker fees were not verified.")
    budget = min(s.equity * intent.risk / 100, s.equity * COMBINED_LIMIT, daily_remaining)
    per_unit = intent.stop + spread + buffer
    volume = int(((budget - s.fee_reserve) / per_unit * 100).to_integral_value(rounding=ROUND_FLOOR))
    volume = min(volume, s.max_volume, int(s.lot_size * MAX_LOTS))
    if volume < s.min_volume:
        raise Blocked("Broker minimum size exceeds the allowed risk; no order can be sent.")
    volume = s.min_volume + (volume - s.min_volume) // s.step_volume * s.step_volume
    reserve = (D(volume) / 100 * per_unit + s.fee_reserve).quantize(D(".01"), rounding=ROUND_CEILING)
    if reserve > budget:
        raise Blocked("Rounded risk exceeds the available budget.")
    return {"volume": volume, "entry": str(entry), "slippage": slippage_points,
            "relative_stop": int(intent.stop * TICKS), "relative_target": int(intent.target * TICKS),
            "risk_usd": str(reserve), "budget_usd": str(budget), "equity_usd": str(s.equity)}
