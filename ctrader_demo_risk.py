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


class PriceRefreshRequired(Blocked):
    """A verified replacement quote, raised before any broker order write."""
    def __init__(self, plan):
        super().__init__("The broker price moved beyond the reviewed range. Review the order again.")
        self.plan=plan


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
class ChartIntent(Intent):
    chart_entry: Decimal
    chart_stop: Decimal
    chart_target: Decimal

    @classmethod
    def parse(cls, fields, ceiling):
        if set(fields)!={"direction","risk","chart_entry","chart_stop","chart_target","kind"} or fields["kind"]!="limit":
            raise Blocked("Use a cTrader limit ticket with a preset entry, stop loss and take profit.")
        side=fields["direction"]
        entry,stop,target=map(number,(fields["chart_entry"],fields["chart_stop"],fields["chart_target"]))
        if not ((side=="buy" and stop<entry<target) or (side=="sell" and target<entry<stop)):
            raise Blocked("Preset stop loss and take profit must bracket the entry for this side.")
        intent=Intent.parse({"direction":side,"stop":format(abs(entry-stop),"f"),
                            "target":format(abs(target-entry),"f"),"risk":fields["risk"]},ceiling)
        return cls(intent.direction,intent.stop,intent.target,intent.risk,entry,stop,target)


@dataclass(frozen=True)
class MarketChartIntent(Intent):
    chart_market: bool = True

    @classmethod
    def parse(cls,fields,ceiling):
        if set(fields)!={"direction","risk","stop","target","kind"} or fields["kind"]!="market":
            raise Blocked("Use a chart market ticket with both protection distances.")
        intent=Intent.parse({k:fields[k] for k in ("direction","risk","stop","target")},ceiling)
        return cls(intent.direction,intent.stop,intent.target,intent.risk)


def stored_intent(fields, ceiling):
    if fields.get("chart_market") is True:
        return MarketChartIntent.parse({k:v for k,v in fields.items() if k!="chart_market"}|{"kind":"market"},ceiling)
    if "chart_entry" not in fields:
        return Intent.parse(fields, ceiling)
    return ChartIntent.parse({**{k:fields[k] for k in
                              ("direction","risk","chart_entry","chart_stop","chart_target")},"kind":"limit"},ceiling)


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


def size(intent, s, *, entry_cap=D(0)):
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
    if entry_cap and (not isinstance(intent,MarketChartIntent)
                      or not D(0)<entry_cap<=intent.stop/10 or entry_cap % tick):
        raise Blocked("The approved market price cap could not be verified.")
    slippage_points = int(entry_cap/tick) if entry_cap else 2
    buffer = slippage_points * tick
    if spread > intent.stop / 4 or intent.stop < s.stop_min + spread + buffer:
        raise Blocked("The stop is too close for the current spread or broker limit.")
    if intent.target < s.target_min + spread + buffer:
        raise Blocked("The target is too close for the current spread or broker limit.")
    entry = s.ask if intent.direction == "buy" else s.bid
    if isinstance(intent,ChartIntent):
        if any(not aligned(x) for x in (intent.chart_entry,intent.chart_stop,intent.chart_target)):
            raise Blocked("The preset entry and protection prices must align with the broker tick.")
        gap=max(tick,spread)
        if ((intent.direction=="buy" and intent.chart_entry> s.ask-gap)
                or (intent.direction=="sell" and intent.chart_entry<s.bid+gap)):
            raise Blocked("That limit entry is no longer on the resting side of the broker market.")
        entry=intent.chart_entry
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
    cap_key="max_entry" if intent.direction=="buy" else "min_entry"
    cap_price=entry+entry_cap if intent.direction=="buy" else entry-entry_cap
    capped={cap_key:str(cap_price)} if entry_cap else {}
    return {**capped,"volume": volume, "entry": str(entry), "slippage": slippage_points,
            "relative_stop": int(intent.stop * TICKS), "relative_target": int(intent.target * TICKS),
            "risk_usd": str(reserve), "budget_usd": str(budget), "equity_usd": str(s.equity)}
