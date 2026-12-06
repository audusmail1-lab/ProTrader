"""Bounded cTrader demo transport. No live destination and no retries after send."""
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import asyncio
import secrets
import ssl
import struct
import time

import requests

from ctrader_demo_risk import Blocked, D, Snapshot, TICKS, size
from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
from ctrader_proto import OpenApiCommonMessages_pb2 as c

HOST = "demo.ctraderapi.com"
TF_MS = 15 * 60 * 1000


def money(value, digits):
    if not 0 <= digits <= 10:
        raise Blocked("Broker money units are unavailable.")
    return D(value).scaleb(-digits)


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

    async def submit(self, req, before_write=None):
        key = secrets.token_hex(12)
        async with asyncio.timeout(8):
            await self.send(req,key,before_write)
            for _ in range(120):
                frame = await self.frame()
                if frame.payloadType == p.ProtoOAOrderErrorEvent().payloadType and frame.clientMsgId == key:
                    event = p.ProtoOAOrderErrorEvent.FromString(frame.payload)
                    if (event.IsInitialized() and event.ctidTraderAccountId == self.account
                            and not event.HasField("orderId") and not event.HasField("positionId")):
                        return "rejected"
                    continue
                if frame.payloadType != p.ProtoOAExecutionEvent().payloadType:
                    continue
                e = p.ProtoOAExecutionEvent.FromString(frame.payload)
                if (not e.IsInitialized() or e.ctidTraderAccountId != self.account or not e.HasField("order")
                        or e.order.clientOrderId != req.clientOrderId or e.order.tradeData.symbolId != req.symbolId
                        or e.order.tradeData.tradeSide != req.tradeSide):
                    continue
                if e.executionType in (m.ORDER_REJECTED,m.ORDER_CANCELLED,m.ORDER_EXPIRED):
                    # A cancel can follow a partial fill. Only a definitive zero-execution cancel is terminal.
                    if e.executionType == m.ORDER_REJECTED and not e.HasField("position") and not e.HasField("deal"):
                        return "rejected"
                    if (e.order.HasField("executedVolume") and e.order.executedVolume == 0
                            and not e.HasField("position") and not e.HasField("deal")):
                        return "rejected"
                    return "verify_required"
                if e.executionType in (m.ORDER_FILLED,m.ORDER_PARTIAL_FILL):
                    if e.executionType != m.ORDER_FILLED:
                        return "verify_required"
                    return verified_fill(e,req)
        return "verify_required"


def verified_fill(e,req):
    if not e.HasField("deal") or not e.HasField("position"):
        return "verify_required"
    d, pos = e.deal, e.position
    if (d.dealStatus != m.FILLED or d.orderId != e.order.orderId or d.positionId != pos.positionId
            or not 0 < d.filledVolume <= req.volume or not 0 < pos.tradeData.volume <= req.volume
            or d.symbolId != req.symbolId or d.tradeSide != req.tradeSide
            or pos.tradeData.symbolId != req.symbolId or pos.tradeData.tradeSide != req.tradeSide
            or not pos.HasField("price") or not pos.HasField("stopLoss") or not pos.HasField("takeProfit")):
        return "verify_required"
    sign = 1 if req.tradeSide == m.BUY else -1
    base = D(str(pos.price))
    delta = (base-D(str(pos.stopLoss)))*sign
    target = (D(str(pos.takeProfit))-base)*sign
    if (0 < delta <= D(req.relativeStopLoss)/TICKS and
            abs(target-D(req.relativeTakeProfit)/TICKS)<=D("0.00001")):
        return "filled"
    return "verify_required"


class DemoBroker:
    def __init__(self, cfg, store):
        self.cfg, self.store = cfg, store

    @asynccontextmanager
    async def session(self, token):
        account = self.cfg.pilot_account
        ctx = ssl.create_default_context(cafile=requests.certs.where())
        async with asyncio.timeout(25):
            reader, writer = await asyncio.open_connection(HOST,5035,ssl=ctx)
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
                if a.ctidTraderAccountId != account or not a.HasField("isLive") or a.isLive:
                    raise Blocked("Only the approved demo account can be used.")
                await w.request(p.ProtoOAAccountAuthReq(ctidTraderAccountId=account,accessToken=token),
                                p.ProtoOAAccountAuthRes)
                yield w
            finally:
                writer.close()

    async def inspect(self,w,intent):
        from sentinel_engine import evaluate
        from zoneinfo import ZoneInfo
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
        if (s.tradingMode!=m.ENABLED or (intent.direction=="sell" and not s.enableShortSelling)
                or s.distanceSetIn!=m.SYMBOL_DISTANCE_IN_POINTS or not 0<=s.digits<=5
                or not s.scheduleTimeZone or not s.schedule):
            raise Blocked("This broker’s trading mode or stop-distance rules are not supported.")
        local = datetime.fromtimestamp(now/1000,ZoneInfo(s.scheduleTimeZone))
        sec = ((local.weekday()+1)%7)*86400 + local.hour*3600+local.minute*60+local.second
        if not any(x.startSecond<=sec and sec+60<x.endSecond for x in s.schedule):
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
        bars=await w.request(p.ProtoOAGetTrendbarsReq(ctidTraderAccountId=a,fromTimestamp=now-7*86400000,
                 toTimestamp=now,period=m.M15,symbolId=sid,count=220),p.ProtoOAGetTrendbarsRes)
        if not bars.HasField("symbolId") or bars.symbolId!=sid or bars.period!=m.M15:
            raise Blocked("ARIA candles could not be matched to the approved symbol.")
        candles={}
        for k in bars.trendbar:
            if not all(k.HasField(f) for f in ("utcTimestampInMinutes","low","deltaOpen","deltaHigh","deltaClose")):
                continue
            end=k.utcTimestampInMinutes*60000+TF_MS
            if end<=now and k.low>0 and k.deltaHigh>=max(k.deltaOpen,k.deltaClose):
                candles[end]={key:(k.low+val)/100000 for key,val in
                              {"open":k.deltaOpen,"high":k.deltaHigh,"low":0,"close":k.deltaClose}.items()}
                candles[end]["volume"]=k.volume
        if len(candles)<200 or now-max(candles)>TF_MS+30000 or self.cfg.news_week is not False:
            raise Blocked("Fresh ARIA data and a clear News Week status are required.")
        verdict=evaluate([candles[x] for x in sorted(candles)],"frx"+self.cfg.pilot_symbol,
                         datetime.fromtimestamp(now/1000,timezone.utc).hour,False)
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
        tick=D(1).scaleb(-s.digits)
        snapshot=Snapshot(equity,start,sum(v-opening_cost.get(key,D(0))<0 for key,v in pnl.items()),False,bid,ask,
                   s.digits,s.minVolume,s.maxVolume,s.stepVolume,s.lotSize,
                   s.slDistance*tick,s.tpDistance*tick,self.cfg.fee_reserve,
                   bool(verdict and verdict["verdict"]=="EXEC_READY" and verdict["dir"]==intent.direction))
        plan=size(intent,snapshot)
        return sid,plan,quote_ts,day

    async def review(self,token,intent):
        async with self.session(token) as w:
            _,plan,_,_=await self.inspect(w,intent)
            return plan

    async def dispatch(self, token, intent, quote, order_id, fence):
        async with self.session(token) as w:
            sid,plan,ts,day=await self.inspect(w,intent)
            if any(plan[k]!=quote[k] for k in ("volume","relative_stop","relative_target")):
                raise Blocked("Current conditions changed the reviewed size. Review the order again.")
            # A broker estimate is necessary even for a correctly risk-sized demo order.
            margin=await w.request(p.ProtoOAExpectedMarginReq(ctidTraderAccountId=w.account,symbolId=sid,
                                   volume=[plan["volume"]]),p.ProtoOAExpectedMarginRes)
            if len(margin.margin)!=1 or margin.margin[0].volume!=plan["volume"] or not margin.HasField("moneyDigits"):
                raise Blocked("Broker margin estimate could not be verified.")
            buy=intent.direction=="buy"
            needed=money(margin.margin[0].buyMargin if buy else margin.margin[0].sellMargin,margin.moneyDigits)
            if needed<=0 or needed + D(plan["risk_usd"])>=D(plan["equity_usd"]):
                raise Blocked("There is not enough usable margin for this demo order.")
            final=await w.request(p.ProtoOAReconcileReq(ctidTraderAccountId=w.account),p.ProtoOAReconcileRes)
            if final.order or final.position:
                raise Blocked("The demo account acquired exposure. No order was sent.")
            if (deadline_ms()-ts>3000 or datetime.now(timezone.utc).date().isoformat()!=day
                    or abs(D(plan["entry"])-D(quote["entry"])) > intent.stop/10):
                raise Blocked("Price or session changed. Review the order again.")
            req=p.ProtoOANewOrderReq(ctidTraderAccountId=w.account,symbolId=sid,
                    orderType=m.MARKET_RANGE,tradeSide=m.BUY if buy else m.SELL,
                    volume=plan["volume"],timeInForce=m.IMMEDIATE_OR_CANCEL,
                    baseSlippagePrice=float(D(plan["entry"])),slippageInPoints=plan["slippage"],
                    relativeStopLoss=plan["relative_stop"],relativeTakeProfit=plan["relative_target"],
                    clientOrderId=order_id,label=order_id)
            # Persist the uncertain dispatch boundary before the first socket write.
            def fence_with_quote():
                if deadline_ms()-ts>3000 or datetime.now(timezone.utc).date().isoformat()!=day:
                    raise Blocked("The quote or daily session expired before transmission.")
                fence()
            return await w.submit(req,fence_with_quote)
