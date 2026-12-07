"""Bounded cTrader demo transport. No live destination and no retries after send."""
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import ROUND_CEILING
import asyncio
import secrets
import ssl
import struct
import time

import requests

from ctrader_demo_risk import ARIA_PROFILES, Blocked, ChartIntent, MarketChartIntent, D, PriceRefreshRequired, Snapshot, TICKS, size
from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
from ctrader_proto import OpenApiCommonMessages_pb2 as c

HOST = "demo.ctraderapi.com"
LIVE_HOST = "live.ctraderapi.com"


def aria_profile(symbol):
    try:
        key, period, minutes = ARIA_PROFILES[symbol]
    except KeyError:
        raise Blocked("No reviewed ARIA profile exists for this broker symbol.") from None
    return key, getattr(m, period), minutes * 60000


def check_symbol_rules(details, direction):
    """Report exactly which broker rule failed, without accepting new modes."""
    if details.tradingMode != m.ENABLED:
        raise Blocked("The broker has not enabled opening orders for this demo symbol.")
    if direction == "sell" and not details.enableShortSelling:
        raise Blocked("The broker does not allow a short order on this demo symbol.")
    if not 0 <= details.digits <= 5:
        raise Blocked("The broker price precision is outside the verified range.")
    if not details.scheduleTimeZone or not details.schedule:
        raise Blocked("The broker did not return a usable session schedule.")


def protection_minimums(symbol, details, bid, ask, *, entry_cap=D(0)):
    """Decode only documented points or the corroborated BTC demo percentage tuple."""
    if not (0 <= details.digits <= 5 and bid.is_finite() and ask.is_finite()
            and 0 < bid <= ask):
        raise Blocked("A verified quote is required to calculate minimum protection.")
    tick = D(1).scaleb(-details.digits)
    if details.distanceSetIn == m.SYMBOL_DISTANCE_IN_POINTS:
        if symbol == "BTCUSD":
            raise Blocked("BTCUSD stop-distance mode changed from the reviewed demo terms.")
        return details.slDistance * tick, details.tpDistance * tick
    if details.distanceSetIn != m.SYMBOL_DISTANCE_IN_PERCENTAGE or symbol != "BTCUSD":
        raise Blocked("This symbol's percentage stop distances have not been verified.")
    # Compare the wire fields to the independently viewed 0.04% minimum for
    # both SL/TP. Do not guess or extrapolate the integer scaling to other symbols.
    if (not details.HasField("slDistance") or not details.HasField("tpDistance")
            or (details.slDistance, details.tpDistance) != (4, 4)):
        raise Blocked("BTCUSD percentage fields differ from the reviewed 0.04% stop and target limits.")
    # Use the higher quote plus the same permitted entry-slippage buffer as
    # sizing, then round up to a tradable tick. Sizing also adds spread/buffer.
    price_upper = ask + (entry_cap or 2 * tick)
    return tuple((price_upper * D(raw) / 10000).quantize(tick, rounding=ROUND_CEILING)
                 for raw in (details.slDistance, details.tpDistance))


def pilot_volume_cap(symbol, details):
    if symbol != "BTCUSD":
        return details.maxVolume
    # The reviewed contract is 1 BTC per lot and 0.01 BTC minimum.
    # Block a changed contract or non-zero broker commission; never round up.
    if (details.lotSize != 100 or details.minVolume != 1
            or details.maxVolume < 1 or details.stepVolume <= 0
            or any(getattr(details, field) != 0 for field in (
                "preciseTradingCommissionRate", "preciseMinCommission", "commission", "minCommission"))):
        raise Blocked("BTCUSD contract or commission differs from the reviewed demo terms.")
    return details.minVolume


def money(value, digits):
    if not 0 <= digits <= 10:
        raise Blocked("Broker money units are unavailable.")
    return D(value).scaleb(-digits)


def broker_fill_smoke(cfg, intent, once_active):
    if not (cfg.btc_fill_smoke or getattr(cfg,"hosted_smoke_until",0)):
        return False
    if not (cfg.pilot_symbol=="BTCUSD" and cfg.news_week is True and once_active):
        raise Blocked("The one-time BTCUSD fill test is inactive.")
    if (intent.direction,intent.stop,intent.target,intent.risk) != ("buy",D(100),D(150),D(".5")):
        raise Blocked("The one-time fill test uses its fixed BTCUSD demo ticket.")
    return True


def chart_smoke(cfg,intent,available):
    if not getattr(cfg,"hosted_chart_approval",""):
        return False
    market=cfg.hosted_chart_market
    actual=()
    if market and isinstance(intent,MarketChartIntent):
        actual=(intent.direction,intent.risk,intent.stop,intent.target)
    elif not market and isinstance(intent,ChartIntent):
        actual=(intent.direction,intent.risk,intent.chart_entry,intent.chart_stop,intent.chart_target)
    if (not available or not cfg.hosted_preview or cfg.live_execution or cfg.pilot_symbol!="BTCUSD"
            or not cfg.news_week or actual!=cfg.hosted_chart_ticket):
        raise Blocked("This approval is for the one specified BTCUSD demo ticket only.")
    return True


def deadline_ms():
    return time.time_ns() // 1_000_000


class Wire:
    def __init__(self, reader, writer, account):
        self.reader, self.writer, self.account = reader, writer, account
        self.last = 0.0
        self.events = []

    async def send(self, data, request_id=None, before_write=None):
        delay = max(0.0, .26 - (time.monotonic() - self.last))
        if delay:
            await asyncio.sleep(delay)
        fields = {"payloadType":data.payloadType,"payload":data.SerializeToString()}
        if request_id:
            fields["clientMsgId"] = request_id
        payload = c.ProtoMessage(**fields).SerializeToString()
        self.last = time.monotonic()
        if before_write:
            before_write()
        self.writer.write(struct.pack(">I",len(payload)) + payload)
        await self.writer.drain()

    async def frame(self):
        n = struct.unpack(">I", await self.reader.readexactly(4))[0]
        if not 0 < n < 2_000_000:
            raise Blocked("Broker response could not be verified.")
        return c.ProtoMessage.FromString(await self.reader.readexactly(n))

    async def request(self, data, response):
        if self.last and time.monotonic() - self.last > 7:
            await self.send(c.ProtoHeartbeatEvent())
        key = secrets.token_hex(12)
        async with asyncio.timeout(5):
            await self.send(data,key)
            for _ in range(100):
                frame = await self.frame()
                if frame.clientMsgId != key:
                    if frame.payloadType == p.ProtoOASpotEvent().payloadType and len(self.events) < 100:
                        self.events.append(p.ProtoOASpotEvent.FromString(frame.payload))
                    continue
                if frame.payloadType != response().payloadType:
                    raise Blocked("The broker did not confirm a required request.")
                res = response.FromString(frame.payload)
                if not res.IsInitialized():
                    raise Blocked("The broker sent an incomplete response.")
                if hasattr(res, "ctidTraderAccountId") and res.ctidTraderAccountId != self.account:
                    raise Blocked("The broker account did not match.")
                return res
        raise Blocked("No matching broker response.")

    async def quote(self, symbol):
        bid, ask = None, None
        async with asyncio.timeout(5):
            for _ in range(120):
                if self.events:
                    data = self.events.pop(0)
                else:
                    frame = await self.frame()
                    if frame.payloadType != p.ProtoOASpotEvent().payloadType:
                        continue
                    data = p.ProtoOASpotEvent.FromString(frame.payload)
                if not data.IsInitialized() or data.ctidTraderAccountId != self.account or data.symbolId != symbol:
                    continue
                if not data.HasField("timestamp") or not -1000 <= deadline_ms()-data.timestamp <= 3000:
                    continue
                if data.HasField("bid"):
                    bid = (D(data.bid)/TICKS,data.timestamp)
                if data.HasField("ask"):
                    ask = (D(data.ask)/TICKS,data.timestamp)
                if bid and ask and all(-1000 <= deadline_ms()-x[1] <= 3000 for x in (bid,ask)):
                    if 0 < bid[0] <= ask[0]:
                        return bid[0],ask[0],min(bid[1], ask[1])
        raise Blocked("A fresh two-sided broker quote was not available.")

    async def submit(self, req, before_write=None, remember_order=None):
        key = secrets.token_hex(12)
        acknowledged = False
        broker_order_id = None
        async with asyncio.timeout(8):
            await self.send(req,key,before_write)
            for _ in range(120):
                frame = await self.frame()
                if frame.payloadType == p.ProtoOAOrderErrorEvent().payloadType and frame.clientMsgId == key:
                    event = p.ProtoOAOrderErrorEvent.FromString(frame.payload)
                    if (event.IsInitialized() and event.ctidTraderAccountId == self.account
                            and not event.HasField("orderId") and not event.HasField("positionId")):
                        return "verify_required" if acknowledged else "rejected"
                    continue
                if frame.payloadType != p.ProtoOAExecutionEvent().payloadType:
                    continue
                e = p.ProtoOAExecutionEvent.FromString(frame.payload)
                if (not e.IsInitialized() or e.ctidTraderAccountId != self.account or not e.HasField("order")
                        or e.executionType not in (m.ORDER_ACCEPTED,m.ORDER_FILLED,m.ORDER_PARTIAL_FILL,
                                                   m.ORDER_REJECTED,m.ORDER_CANCELLED,m.ORDER_EXPIRED)):
                    continue
                order=e.order
                refs=(order.clientOrderId,order.tradeData.label)
                if (order.orderId<=0 or order.closingOrder or order.tradeData.symbolId!=req.symbolId
                        or order.tradeData.tradeSide!=req.tradeSide or order.tradeData.volume!=req.volume
                        or any(ref and ref!=req.clientOrderId for ref in refs)
                        or not (frame.clientMsgId==key or req.clientOrderId in refs or order.orderId==broker_order_id)):
                    continue
                if broker_order_id is not None and order.orderId!=broker_order_id:
                    return "verify_required"
                if broker_order_id is None:
                    # Save the exact broker ID before classifying ack vs. fill.
                    if remember_order is not None and not remember_order(order.orderId):
                        return "verify_required"
                    broker_order_id=order.orderId
                if e.executionType == m.ORDER_ACCEPTED:
                    acknowledged = True
                    if req.orderType == m.LIMIT and verified_pending(order,req):
                        return "working"
                    continue
                if e.executionType in (m.ORDER_REJECTED,m.ORDER_CANCELLED,m.ORDER_EXPIRED):
                    # A cancel/rejection can carry contradictory evidence of execution.
                    exposure = e.HasField("position") or e.HasField("deal")
                    explicit_zero = e.order.HasField("executedVolume") and e.order.executedVolume == 0
                    immediate_rejection = (e.executionType == m.ORDER_REJECTED and not acknowledged
                                           and not e.order.HasField("executedVolume"))
                    return "rejected" if not exposure and (explicit_zero or immediate_rejection) else "verify_required"
                if e.executionType in (m.ORDER_FILLED,m.ORDER_PARTIAL_FILL):
                    if e.executionType != m.ORDER_FILLED:
                        return "verify_required"
                    return verified_fill(e,req)
        return "verify_required"


def verified_pending(order,req):
    return (order.orderType==m.LIMIT and order.orderStatus==m.ORDER_STATUS_ACCEPTED
            and order.timeInForce==m.GOOD_TILL_DATE
            and all(order.HasField(f) and getattr(order,f)==getattr(req,f)
                    for f in ("limitPrice","stopLoss","takeProfit","expirationTimestamp")))


def match_chart_exposure(exposure, intent, plan, reference, broker_id):
    side=m.BUY if intent.direction=="buy" else m.SELL
    for o in exposure.order:
        if (isinstance(intent,ChartIntent) and broker_id and o.orderId==broker_id and not o.closingOrder and
                reference in (o.clientOrderId,o.tradeData.label) and o.tradeData.symbolId==plan["symbol_id"]
                and o.tradeData.tradeSide==side and o.tradeData.volume==plan["volume"]
                and o.orderStatus==m.ORDER_STATUS_ACCEPTED and o.orderType==m.LIMIT
                and all(o.HasField(f) and D(str(getattr(o,f)))==expected for f,expected in (
                    ("limitPrice",intent.chart_entry),("stopLoss",intent.chart_stop),("takeProfit",intent.chart_target)))):
            return dict(state="working",entry=str(intent.chart_entry),stop=str(intent.chart_stop),
                        target=str(intent.chart_target))
    for pos in exposure.position:
        if (pos.positionStatus==m.POSITION_STATUS_OPEN and pos.tradeData.label==reference and
                pos.tradeData.symbolId==plan["symbol_id"] and pos.tradeData.tradeSide==side and
                pos.tradeData.volume==plan["volume"] and all(pos.HasField(x) for x in ("price","stopLoss","takeProfit"))):
            price=D(str(pos.price))
            stop=D(str(pos.stopLoss)); target=D(str(pos.takeProfit))
            if not all(x.is_finite() and x>0 for x in (price,stop,target)):
                continue
            if isinstance(intent,ChartIntent):
                valid=stop==intent.chart_stop and target==intent.chart_target
            else:
                sign=1 if intent.direction=="buy" else -1
                valid=(isinstance(intent,MarketChartIntent) and
                       0<(price-stop)*sign<=intent.stop+D("0.00000001") and
                       abs((target-price)*sign-intent.target)<=D("0.00001"))
            if not matches_entry_bound(price,plan):
                valid=False
            if valid:
                return dict(state="filled",entry=str(price),
                            stop=str(intent.chart_stop if isinstance(intent,ChartIntent) else stop),
                            target=str(intent.chart_target if isinstance(intent,ChartIntent) else target))
    return None


def verified_fill(e,req):
    if not e.HasField("deal") or not e.HasField("position"):
        return "verify_required"
    d, pos = e.deal, e.position
    if (d.dealStatus != m.FILLED or d.orderId != e.order.orderId or d.positionId != pos.positionId
            or req.volume <= 0 or d.filledVolume != req.volume or pos.tradeData.volume != req.volume
            or (e.order.HasField("executedVolume") and e.order.executedVolume != req.volume)
            or e.order.orderStatus != m.ORDER_STATUS_FILLED or pos.positionStatus != m.POSITION_STATUS_OPEN
            or d.symbolId != req.symbolId or d.tradeSide != req.tradeSide
            or pos.tradeData.symbolId != req.symbolId or pos.tradeData.tradeSide != req.tradeSide
            or not pos.HasField("price") or not pos.HasField("stopLoss") or not pos.HasField("takeProfit")):
        return "verify_required"
    sign = 1 if req.tradeSide == m.BUY else -1
    base = D(str(pos.price))
    stop, take = D(str(pos.stopLoss)), D(str(pos.takeProfit))
    if not all(value.is_finite() and value > 0 for value in (base, stop, take)):
        return "verify_required"
    if req.orderType == m.LIMIT:
        return "filled" if stop==D(str(req.stopLoss)) and take==D(str(req.takeProfit)) and (
                            (stop<base<take) if sign==1 else (take<base<stop)) else "verify_required"
    delta = (base-stop)*sign
    target = (take-base)*sign
    if (target > 0 and 0 < delta <= D(req.relativeStopLoss)/TICKS+D("0.00000001") and
            abs(target-D(req.relativeTakeProfit)/TICKS)<=D("0.00001")):
        return "filled"
    return "verify_required"


def order_candidates(deals,req,start,end):
    """Find a few IDs to look up, not evidence to confirm any order."""
    return sorted({d.orderId for d in deals.deal if d.orderId>0 and d.dealStatus==m.FILLED
                   and d.symbolId==req.symbolId and d.tradeSide==req.tradeSide
                   and d.filledVolume==req.volume and start<=d.executionTimestamp<=end
                   and not d.HasField("closePositionDetail")})


def matches_entry_bound(price, plan):
    if not price.is_finite() or price<=0:
        return False
    for key,sign in (("max_entry",1),("min_entry",-1)):
        if plan.get(key) is not None:
            bound=D(plan[key])
            if not bound.is_finite() or bound<=0 or sign*(price-bound)>D("0.00000001"):
                return False
    return True


def history_outcome(orders, deals, exposure, req, start, end, note=lambda _:None, trusted_id=None, *, max_entry=None, min_entry=None):
    """Read-only recovery. Absence, truncated data and partial fills are inconclusive."""
    def unclear(reason):
        note(reason)
        return None

    if any(not r.IsInitialized() or r.ctidTraderAccountId != req.ctidTraderAccountId
           for r in (orders,deals,exposure)) or orders.hasMore or deals.hasMore:
        return unclear("Broker returned incomplete or mismatched account history.")
    if len(orders.order)>500 or len(deals.deal)>500:
        return unclear("Broker history exceeds the pilot limit.")
    matched=([o for o in orders.order if o.orderId==trusted_id] if trusted_id is not None else
             [o for o in orders.order if o.clientOrderId==req.clientOrderId or o.tradeData.label==req.clientOrderId])
    if not matched and trusted_id is None:
        linked_pos={x.positionId for x in exposure.position if x.tradeData.label==req.clientOrderId}
        linked_orders={d.orderId for d in deals.deal if not d.HasField("closePositionDetail")
                       and (d.label==req.clientOrderId or d.positionId in linked_pos)}
        matched=[o for o in orders.order if o.orderId in linked_orders]
    if len(matched)!=1:
        return unclear("Broker history did not return one uniquely linked opening order.")
    order=matched[0]
    trade=order.tradeData
    if (order.orderId<=0 or order.closingOrder
            or trade.symbolId!=req.symbolId or trade.tradeSide!=req.tradeSide
            or trade.volume!=req.volume or req.volume<=0
            or (order.clientOrderId and order.clientOrderId!=req.clientOrderId)
            or (trade.label and trade.label!=req.clientOrderId)):
        return unclear("The linked broker order does not prove a full matching fill.")
    opening=[d for d in deals.deal if d.orderId==order.orderId]
    if order.orderStatus==m.ORDER_STATUS_CANCELLED:
        # A cancelled IOC can be partially filled. Require positive broker
        # evidence of zero execution, not merely a flat account or empty history.
        affected={d.positionId for d in opening}
        if order.HasField("positionId") and order.positionId>0:
            affected.add(order.positionId)
        if (order.orderType==req.orderType==m.MARKET_RANGE and opening
                and (not order.HasField("executedVolume") or order.executedVolume==0)
                and all(d.dealId>0 and d.positionId>0
                        and d.symbolId==req.symbolId and d.tradeSide==req.tradeSide
                        and (not order.HasField("positionId") or order.positionId==d.positionId)
                        and d.filledVolume==0 and not d.HasField("closePositionDetail")
                        and d.dealStatus in (m.REJECTED,m.INTERNALLY_REJECTED)
                        and start<=d.executionTimestamp<=end
                        and (not d.label or d.label==req.clientOrderId) for d in opening)
                and not any(d.orderId!=order.orderId and d.positionId in affected for d in deals.deal)
                and not any(o.orderId==order.orderId or o.positionId in affected
                            or req.clientOrderId in (o.clientOrderId,o.tradeData.label) for o in exposure.order)
                and not any(x.positionId in affected or x.tradeData.label==req.clientOrderId for x in exposure.position)):
            return "cancelled_zero"
        return unclear("The broker cancellation does not prove zero execution.")
    if (order.orderStatus!=m.ORDER_STATUS_FILLED
            or (order.HasField("executedVolume") and order.executedVolume!=req.volume)):
        return unclear("The linked broker order does not prove a full matching fill.")
    if len(opening)!=1:
        return unclear("Broker history did not return a unique opening deal.")
    deal=opening[0]
    if (deal.dealId<=0 or deal.positionId<=0 or deal.dealStatus!=m.FILLED
            or deal.symbolId!=req.symbolId or deal.tradeSide!=req.tradeSide
            or deal.filledVolume!=req.volume or deal.HasField("closePositionDetail")
            or not start<=deal.executionTimestamp<=end
            or (order.HasField("positionId") and order.positionId!=deal.positionId)
            or (deal.label and deal.label!=req.clientOrderId)):
        return unclear("The opening deal does not match the submitted ticket.")
    if max_entry is not None or min_entry is not None:
        price=D(str(deal.executionPrice)) if deal.HasField("executionPrice") else D(0)
        if not matches_entry_bound(price, {"max_entry":max_entry,"min_entry":min_entry}):
            return unclear("The broker deal did not verify the approved entry price bound.")
    if any(o.orderId==order.orderId or o.positionId==deal.positionId for o in exposure.order):
        return unclear("The broker still reports a pending order for this position.")
    pos=[x for x in exposure.position if x.positionId==deal.positionId]
    other=[d for d in deals.deal if d.positionId==deal.positionId and d.dealId!=deal.dealId]
    if len(pos)==1 and not other:
        e=p.ProtoOAExecutionEvent(ctidTraderAccountId=req.ctidTraderAccountId,
             executionType=m.ORDER_FILLED,order=order,deal=deal,position=pos[0])
        return "filled" if verified_fill(e,req)=="filled" else unclear("The matched open position did not confirm the original size and both protections.")
    if not pos and len(other)==1:
        close=other[0]
        if (close.dealId>0 and close.orderId>0 and close.orderId!=order.orderId
                and close.dealStatus==m.FILLED and close.symbolId==req.symbolId
                and close.tradeSide!=req.tradeSide and close.filledVolume==req.volume
                and deal.executionTimestamp<=close.executionTimestamp<=end
                and close.HasField("closePositionDetail")
                and close.closePositionDetail.HasField("closedVolume")
                and close.closePositionDetail.closedVolume==req.volume):
            return "filled_closed"
    return unclear("The matched fill could not be verified as protected or fully closed.")


PREVIEW_PERIODS={"1m":(m.M1,60),"5m":(m.M5,300),"15m":(m.M15,900),
                 "1h":(m.H1,3600),"4h":(m.H4,14400),"1d":(m.D1,86400),"1w":(m.W1,604800)}


def preview_bars(result, symbol, period, now):
    if not result.HasField("symbolId") or result.symbolId!=symbol or result.period!=period:
        raise Blocked("Broker candles could not be matched to the requested chart.")
    bars={}
    for data in result.trendbar:
        if not all(data.HasField(f) for f in ("utcTimestampInMinutes","low","deltaOpen","deltaClose","deltaHigh")):
            continue
        t=int(data.utcTimestampInMinutes)*60
        if not (0<t<=now and data.low>0 and data.deltaHigh>=max(data.deltaOpen,data.deltaClose)):
            continue
        bars[t]=dict(time=t,open=(data.low+data.deltaOpen)/100000,high=(data.low+data.deltaHigh)/100000,
                     low=data.low/100000,close=(data.low+data.deltaClose)/100000,vol=max(0,data.volume))
    return [bars[key] for key in sorted(bars)[-140:]]


class DemoBroker:
    def __init__(self, cfg, store):
        self.cfg, self.store = cfg, store

    @asynccontextmanager
    async def session(self, token):
        account = self.cfg.pilot_account
        ctx = ssl.create_default_context(cafile=requests.certs.where())
        async with asyncio.timeout(25):
            live = bool(getattr(self.cfg,"live_execution",False))
            reader, writer = await asyncio.open_connection(LIVE_HOST if live else HOST,5035,ssl=ctx)
            w = Wire(reader,writer,account)
            try:
                await w.request(p.ProtoOAApplicationAuthReq(clientId=self.cfg.client_id,
                         clientSecret=self.cfg.client_secret),p.ProtoOAApplicationAuthRes)
                result = await w.request(p.ProtoOAGetAccountListByAccessTokenReq(accessToken=token),
                                         p.ProtoOAGetAccountListByAccessTokenRes)
                if (not result.HasField("permissionScope") or result.permissionScope != m.SCOPE_TRADE
                        or len(result.ctidTraderAccount) != 1):
                    raise Blocked("Only an isolated trade grant for the approved demo account is accepted.")
                a = result.ctidTraderAccount[0]
                if a.ctidTraderAccountId != account or not a.HasField("isLive") or bool(a.isLive)!=live:
                    raise Blocked("Only the approved account and broker environment can be used.")
                await w.request(p.ProtoOAAccountAuthReq(ctidTraderAccountId=account,accessToken=token),
                                p.ProtoOAAccountAuthRes)
                yield w
            finally:
                writer.close()

    async def inspect(self,w,intent,*,review_only=False):
        from sentinel_engine import evaluate
        from zoneinfo import ZoneInfo
        if review_only and (not getattr(self.cfg,"chart_review_only",False)
                            or self.cfg.live_execution or not isinstance(intent,ChartIntent)):
            raise Blocked("Chart rehearsal is read-only and demo-only.")
        a = w.account
        now = deadline_ms()
        day = datetime.fromtimestamp(now/1000,timezone.utc).date().isoformat()
        day_start = int(datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp()*1000)
        earlier = max(0,day_start-1)
        before = (await w.request(p.ProtoOATraderReq(ctidTraderAccountId=a),p.ProtoOATraderRes)).trader
        if (before.ctidTraderAccountId!=a or not before.HasField("moneyDigits") or before.isLimitedRisk
                or before.accountType != m.HEDGED or before.accessRights != m.FULL_ACCESS):
            raise Blocked("This demo account type is not supported.")
        assets = await w.request(p.ProtoOAAssetListReq(ctidTraderAccountId=a),p.ProtoOAAssetListRes)
        if not any(x.assetId==before.depositAssetId and x.name=="USD" for x in assets.asset):
            raise Blocked("The pilot requires a USD deposit currency.")
        symbols = await w.request(p.ProtoOASymbolsListReq(ctidTraderAccountId=a),p.ProtoOASymbolsListRes)
        names = [s for s in symbols.symbol if s.symbolName==self.cfg.pilot_symbol and s.enabled]
        if len(names)!=1 or names[0].quoteAssetId!=before.depositAssetId:
            raise Blocked("The approved symbol is not available with matching quote and deposit currency.")
        sid=names[0].symbolId
        details = await w.request(p.ProtoOASymbolByIdReq(ctidTraderAccountId=a,symbolId=[sid]),p.ProtoOASymbolByIdRes)
        if len(details.symbol)!=1 or details.symbol[0].symbolId!=sid:
            raise Blocked("Broker symbol details were not verified.")
        s=details.symbol[0]
        check_symbol_rules(s, intent.direction)
        max_volume = pilot_volume_cap(self.cfg.pilot_symbol, s)
        local = datetime.fromtimestamp(now/1000,ZoneInfo(s.scheduleTimeZone))
        sec = ((local.weekday()+1)%7)*86400 + local.hour*3600+local.minute*60+local.second
        cushion=360 if isinstance(intent,ChartIntent) else 60
        if not any(x.startSecond<=sec and sec+cushion<x.endSecond for x in s.schedule):
            raise Blocked("The market is outside a verified trading session.")
        positions=await w.request(p.ProtoOAReconcileReq(ctidTraderAccountId=a),p.ProtoOAReconcileRes)
        if positions.order or positions.position:
            raise Blocked("The account must be flat, with no pending orders.")
        flows=await w.request(p.ProtoOACashFlowHistoryListReq(ctidTraderAccountId=a,fromTimestamp=earlier,toTimestamp=now),
                              p.ProtoOACashFlowHistoryListRes)
        if flows.depositWithdraw:
            raise Blocked("Account cash activity makes today's baseline uncertain.")
        deals=await w.request(p.ProtoOADealListReq(ctidTraderAccountId=a,fromTimestamp=earlier,toTimestamp=now,maxRows=500),
                              p.ProtoOADealListRes)
        if deals.hasMore or len(deals.deal)>=500 or len({deal.dealId for deal in deals.deal})!=len(deals.deal):
            raise Blocked("Today's full deal history could not be verified.")
        pnl={}
        opening_cost={}
        for deal in deals.deal:
            if not deal.HasField("closePositionDetail"):
                if deal.filledVolume > 0 and deal.HasField("commission"):
                    if not deal.HasField("moneyDigits"):
                        raise Blocked("Opening fees could not be verified.")
                    opening_cost[deal.positionId]=opening_cost.get(deal.positionId,D(0))+abs(money(deal.commission,deal.moneyDigits))
                continue
            d=deal.closePositionDetail
            if not d.HasField("moneyDigits"):
                raise Blocked("Closed-trade amounts could not be verified.")
            net=money(d.grossProfit+d.swap-abs(d.commission)-abs(d.pnlConversionFee),d.moneyDigits)
            pnl[deal.positionId]=pnl.get(deal.positionId,D(0))+net
        test_until = getattr(self.cfg,"hosted_smoke_until",0) or self.cfg.btc_demo_once_until
        once_active = (self.cfg.pilot_symbol=="BTCUSD" and time.time()<test_until
                       and self.store.one_time_available(str(a),test_until,self.cfg.btc_once_authorization))
        capproval=getattr(self.cfg,"hosted_chart_approval","")
        cactive=bool(capproval and self.store.chart_test_available(str(a),capproval))
        smoke = broker_fill_smoke(self.cfg,intent,once_active) or chart_smoke(self.cfg,intent,cactive)
        verdict = None
        if not (smoke or review_only):
            aria_key, period, duration_ms = aria_profile(self.cfg.pilot_symbol)
            days = 14 if period == m.H1 else 7
            bars=await w.request(p.ProtoOAGetTrendbarsReq(ctidTraderAccountId=a,fromTimestamp=now-days*86400000,
                     toTimestamp=now,period=period,symbolId=sid,count=220),p.ProtoOAGetTrendbarsRes)
            if not bars.HasField("symbolId") or bars.symbolId!=sid or bars.period!=period:
                raise Blocked("ARIA candles could not be matched to the approved symbol.")
            candles={}
            for k in bars.trendbar:
                if not all(k.HasField(f) for f in ("utcTimestampInMinutes","low","deltaOpen","deltaHigh","deltaClose")):
                    continue
                end=k.utcTimestampInMinutes*60000+duration_ms
                if end<=now and k.low>0 and k.deltaHigh>=max(k.deltaOpen,k.deltaClose):
                    candles[end]={key:(k.low+val)/100000 for key,val in
                                  {"open":k.deltaOpen,"high":k.deltaHigh,"low":0,"close":k.deltaClose}.items()}
                    candles[end]["volume"]=k.volume
            if len(candles)<200 or now-max(candles)>duration_ms+30000:
                raise Blocked("Fresh ARIA candles are not available.")
            verdict=evaluate([candles[x] for x in sorted(candles)],aria_key,
                             datetime.fromtimestamp(max(candles)/1000,timezone.utc).hour,
                             self.cfg.news_week)
        after=(await w.request(p.ProtoOATraderReq(ctidTraderAccountId=a),p.ProtoOATraderRes)).trader
        fresh=(await w.request(p.ProtoOAReconcileReq(ctidTraderAccountId=a),p.ProtoOAReconcileRes))
        if (not before.HasField("balanceVersion") or not after.HasField("balanceVersion")
                or before.balanceVersion!=after.balanceVersion or before.balance!=after.balance or
                fresh.order or fresh.position or datetime.now(timezone.utc).date().isoformat()!=day):
            raise Blocked("Account changed during risk checks; review again.")
        equity=money(after.balance,before.moneyDigits)
        start=self.store.baseline(a,day,equity,not deals.deal)
        await w.request(p.ProtoOASubscribeSpotsReq(ctidTraderAccountId=a,symbolId=[sid],
                         subscribeToSpotTimestamp=True),p.ProtoOASubscribeSpotsRes)
        bid,ask,quote_ts=await w.quote(sid)
        cap=D(getattr(self.cfg,"hosted_chart_entry_cap",0)) if (cactive and isinstance(intent,MarketChartIntent)) else D(0)
        if getattr(self.cfg,"production_demo_market",False) and isinstance(intent,MarketChartIntent):
            tick=D(1).scaleb(-s.digits)
            budget=min(D(10),intent.stop/10)
            cap=budget-(budget % tick)
            if cap<tick:
                raise Blocked("No valid broker price range for this demo ticket.")
        stop_min,target_min=protection_minimums(self.cfg.pilot_symbol,s,bid,ask,entry_cap=cap)
        if self.cfg.news_week is not False and not review_only:
            if not (once_active or cactive):
                raise Blocked("The broker protection check passed; News Week clearance is still required.")
            # The limited pilot exception never changes the News Week value given to ARIA.
            # OrderStore.fence enforces expiry and single use at the write boundary.
        snapshot=Snapshot(equity,start,sum(v-opening_cost.get(key,D(0))<0 for key,v in pnl.items()),False,bid,ask,
                   s.digits,s.minVolume,max_volume,s.stepVolume,s.lotSize,
                   stop_min,target_min,self.cfg.fee_reserve,
                   smoke or review_only or bool(verdict and verdict["verdict"]=="EXEC_READY" and verdict["dir"]==intent.direction))
        plan=size(intent,snapshot,entry_cap=cap)
        return sid,plan,quote_ts,day

    async def review(self,token,intent):
        async with self.session(token) as w:
            chart_review=getattr(self.cfg,"chart_review_only",False) and isinstance(intent,ChartIntent)
            if chart_review:
                sid,plan,_,_=await self.inspect(w,intent,review_only=True)
            else:
                sid,plan,_,_=await self.inspect(w,intent)
            return {**plan,"symbol_id":sid}

    async def reconcile(self,token,intent,plan,order_id,dispatched,note=lambda _:None,*,trusted_id=None,lookup_hint=None):
        """Fetch only demo symbol, order/deal history and current exposure."""
        end=deadline_ms()
        start=max(0,int(dispatched*1000)-5000)
        if not start<=end or end-start>7*86400000:
            raise Blocked("This demo order is outside the seven-day recovery window.")
        async with self.session(token) as w:
            a=w.account
            symbols=await w.request(p.ProtoOASymbolsListReq(ctidTraderAccountId=a),p.ProtoOASymbolsListRes)
            names=[s.symbolId for s in symbols.symbol if s.symbolName==self.cfg.pilot_symbol]
            if len(names)!=1 or (plan.get("symbol_id") is not None and plan["symbol_id"]!=names[0]):
                raise Blocked("The original demo symbol could not be verified.")
            req=p.ProtoOANewOrderReq(ctidTraderAccountId=a,symbolId=names[0],
                 orderType=m.MARKET_RANGE,tradeSide=m.BUY if intent.direction=="buy" else m.SELL,
                 volume=plan["volume"],relativeStopLoss=plan["relative_stop"],
                 relativeTakeProfit=plan["relative_target"],clientOrderId=order_id)
            if trusted_id is None:
                orders=await w.request(p.ProtoOAOrderListReq(ctidTraderAccountId=a,fromTimestamp=start,toTimestamp=end),
                                       p.ProtoOAOrderListRes)
            else:
                orders=p.ProtoOAOrderListRes(ctidTraderAccountId=a,hasMore=False)
            deals=await w.request(p.ProtoOADealListReq(ctidTraderAccountId=a,fromTimestamp=start,toTimestamp=end,
                                    maxRows=200),p.ProtoOADealListRes)
            exposure=await w.request(p.ProtoOAReconcileReq(ctidTraderAccountId=a,returnProtectionOrders=False),p.ProtoOAReconcileRes)
            messages=[]
            result=history_outcome(orders,deals,exposure,req,start,end,messages.append,trusted_id,max_entry=plan.get("max_entry"),min_entry=plan.get("min_entry"))
            # Some history lists omit the opening order or its client reference.
            # Order Details is a second read, never permission to infer the identity.
            if result is None and messages==["Broker history did not return one uniquely linked opening order."]:
                candidates=([trusted_id] if trusted_id is not None else [lookup_hint] if lookup_hint
                            else order_candidates(deals,req,start,min(end,start+20000)))
                if 0<len(candidates)<=3:
                    detailed=p.ProtoOAOrderListRes()
                    detailed.CopyFrom(orders)
                    history_deals=p.ProtoOADealListRes()
                    history_deals.CopyFrom(deals)
                    for candidate in candidates:
                        details=await w.request(p.ProtoOAOrderDetailsReq(ctidTraderAccountId=a,orderId=candidate),
                                                p.ProtoOAOrderDetailsRes)
                        if details.order.orderId!=candidate:
                            raise Blocked("Broker order details did not match the requested order.")
                        # Refuse contradictory IDs rather than replacing them.
                        previous=[o for o in detailed.order if o.orderId==candidate]
                        if len(previous)>1 or any(
                            (o.clientOrderId and details.order.clientOrderId and
                             o.clientOrderId!=details.order.clientOrderId) or
                            (o.tradeData.label and details.order.tradeData.label and
                             o.tradeData.label!=details.order.tradeData.label) for o in previous):
                            raise Blocked("Broker order records disagree about the client reference.")
                        if previous:
                            previous[0].MergeFrom(details.order)
                        else:
                            detailed.order.add().CopyFrom(details.order)
                        for d in details.deal:
                            if d.orderId!=candidate:
                                raise Blocked("Broker details included a deal from another order.")
                            matches=[record for record in history_deals.deal if record.dealId==d.dealId]
                            if len(matches)>1 or (matches and (matches[0].positionId!=d.positionId
                                    or matches[0].filledVolume!=d.filledVolume
                                    or matches[0].dealStatus!=d.dealStatus
                                    or matches[0].orderId!=d.orderId or
                                    (matches[0].label and d.label and matches[0].label!=d.label))):
                                raise Blocked("Broker deal records disagree.")
                            if matches:
                                matches[0].MergeFrom(d)
                            else:
                                history_deals.deal.add().CopyFrom(d)
                    messages=[]
                    result=history_outcome(detailed,history_deals,exposure,req,start,end,messages.append,trusted_id,max_entry=plan.get("max_entry"),min_entry=plan.get("min_entry"))
            if result is None and messages:
                note(messages[-1])
            return result

    async def preview_candles(self,token,granularity):
        if (not (self.cfg.hosted_preview or getattr(self.cfg,"production_demo_market",False))
                or self.cfg.live_execution or self.cfg.pilot_symbol!="BTCUSD"):
            raise Blocked("This candle feed is for BTCUSD demo only.")
        if granularity not in PREVIEW_PERIODS:
            raise Blocked("Choose one of the chart's supported timeframes.")
        period,seconds=PREVIEW_PERIODS[granularity]
        async with self.session(token) as w:
            a=w.account
            info=await w.request(p.ProtoOASymbolsListReq(ctidTraderAccountId=a),p.ProtoOASymbolsListRes)
            matches=[s.symbolId for s in info.symbol if s.symbolName=="BTCUSD" and s.enabled]
            if len(matches)!=1:
                raise Blocked("BTCUSD candle symbol could not be verified.")
            sid=matches[0]
            now=deadline_ms()
            res=await w.request(p.ProtoOAGetTrendbarsReq(ctidTraderAccountId=a,symbolId=sid,
                    fromTimestamp=max(0,now-seconds*1000*160),toTimestamp=now,period=period,count=140),
                    p.ProtoOAGetTrendbarsRes)
            rows=preview_bars(res,sid,period,now//1000)
            if not rows:
                raise Blocked("The demo broker returned no candles for this timeframe.")
            return rows

    async def chart_exposure(self,token,items):
        async with self.session(token) as w:
            a=w.account
            exposure=await w.request(p.ProtoOAReconcileReq(ctidTraderAccountId=a),p.ProtoOAReconcileRes)
            output=[]
            pnl=None
            if any(isinstance(i[0],MarketChartIntent) for i in items) and exposure.position:
                try:
                    pnl=await w.request(p.ProtoOAGetPositionUnrealizedPnLReq(ctidTraderAccountId=a),
                                        p.ProtoOAGetPositionUnrealizedPnLRes)
                except Exception:
                    pnl=None
            for intent,plan,ref,bid in items:
                status=match_chart_exposure(exposure,intent,plan,ref,bid)
                if status:
                    if pnl is not None and pnl.ctidTraderAccountId==a and status["state"]=="filled":
                        positions=[pos for pos in exposure.position if pos.tradeData.label==ref]
                        matches=[v for v in pnl.positionUnrealizedPnL if len(positions)==1 and v.positionId==positions[0].positionId]
                        if pnl.HasField("moneyDigits") and len(matches)==1 and pnl.moneyDigits<=10:
                            status["unrealized_usd"]=str(money(matches[0].netUnrealizedPnL,pnl.moneyDigits))
                    output.append({**status,"direction":intent.direction,"symbol":self.cfg.pilot_symbol})
            return output

    async def dispatch(self, token, intent, quote, order_id, fence, remember_order=None):
        if getattr(self.cfg,"chart_review_only",False):
            raise Blocked("This chart rehearsal cannot dispatch orders.")
        async with self.session(token) as w:
            reviewed_symbol,reviewed_size=quote.get("symbol_id"),quote.get("volume")
            if (type(reviewed_symbol) is not int or reviewed_symbol<=0
                    or type(reviewed_size) is not int or reviewed_size<=0):
                raise Blocked("The review is missing broker symbol or size evidence.")
            # Request margin for the reviewed size before the final fresh quote,
            # so this round trip cannot consume the quote freshness window.
            margin=await w.request(p.ProtoOAExpectedMarginReq(ctidTraderAccountId=w.account,symbolId=reviewed_symbol,
                                   volume=[reviewed_size]),p.ProtoOAExpectedMarginRes)
            if len(margin.margin)!=1 or margin.margin[0].volume!=reviewed_size or not margin.HasField("moneyDigits"):
                raise Blocked("Broker margin estimate could not be verified.")
            sid,plan,ts,day=await self.inspect(w,intent)
            if sid!=reviewed_symbol or any(plan[k]!=quote[k] for k in ("volume","relative_stop","relative_target")):
                raise Blocked("Current conditions changed the reviewed symbol or size. Review the order again.")
            buy=intent.direction=="buy"
            needed=money(margin.margin[0].buyMargin if buy else margin.margin[0].sellMargin,margin.moneyDigits)
            if needed<=0 or needed + D(plan["risk_usd"])>=D(plan["equity_usd"]):
                raise Blocked("There is not enough usable margin for this demo order.")
            final=await w.request(p.ProtoOAReconcileReq(ctidTraderAccountId=w.account),p.ProtoOAReconcileRes)
            if final.order or final.position:
                raise Blocked("The demo account acquired exposure. No order was sent.")
            if datetime.now(timezone.utc).date().isoformat()!=day:
                raise Blocked("The UTC trading day changed. Review the order again.")
            if deadline_ms()-ts>3000:
                raise Blocked("The broker quote became stale before the order could be sent. Review again.")
            approved_cap=D(getattr(self.cfg,"hosted_chart_entry_cap",0)) if isinstance(intent,MarketChartIntent) else D(0)
            release_market=getattr(self.cfg,"production_demo_market",False) and isinstance(intent,MarketChartIntent)
            bound="max_entry" if buy else "min_entry"
            sign=1 if buy else -1
            if release_market:
                if plan.get(bound) is None:
                    raise Blocked("Review the production demo market ticket with a broker price bound.")
                approved_cap=sign*(D(plan[bound])-D(plan["entry"]))
            if approved_cap and (
                (not release_market and (not self.cfg.hosted_preview or not buy)) or self.cfg.live_execution
                or quote.get(bound) is None or plan.get(bound) is None
                or sign*(D(quote[bound])-D(quote["entry"]))!=approved_cap
                or sign*(D(plan[bound])-D(plan["entry"]))!=approved_cap
                or quote["slippage"]!=plan["slippage"] or approved_cap<=0):
                raise Blocked("Review the order with the approved broker price cap.")
            if release_market and not matches_entry_bound(D(plan["entry"]),quote):
                raise PriceRefreshRequired({**plan,"symbol_id":sid})
            if abs(D(plan["entry"])-D(quote["entry"])) > intent.stop/10:
                raise PriceRefreshRequired({**plan,"symbol_id":sid})
            common=dict(ctidTraderAccountId=w.account,symbolId=sid,tradeSide=m.BUY if buy else m.SELL,
                        volume=plan["volume"],clientOrderId=order_id,label=order_id)
            if isinstance(intent,ChartIntent):
                req=p.ProtoOANewOrderReq(**common,orderType=m.LIMIT,timeInForce=m.GOOD_TILL_DATE,
                    expirationTimestamp=deadline_ms()+300000,limitPrice=float(intent.chart_entry),
                    stopLoss=float(intent.chart_stop),takeProfit=float(intent.chart_target))
            else:
                req=p.ProtoOANewOrderReq(**common,orderType=m.MARKET_RANGE,timeInForce=m.IMMEDIATE_OR_CANCEL,
                    baseSlippagePrice=float(D(quote["entry"] if approved_cap else plan["entry"])),slippageInPoints=plan["slippage"],
                    relativeStopLoss=plan["relative_stop"],relativeTakeProfit=plan["relative_target"])
            # Persist the uncertain dispatch boundary before the first socket write.
            def fence_with_quote():
                if deadline_ms()-ts>3000 or datetime.now(timezone.utc).date().isoformat()!=day:
                    raise Blocked("The quote or daily session expired before transmission.")
                fence()
            result=await w.submit(req,fence_with_quote,remember_order)
            # For the capped demo, independently verify the deal's actual fill
            # price from broker history before displaying a confirmed fill.
            return "verify_required" if approved_cap and result=="filled" else result
