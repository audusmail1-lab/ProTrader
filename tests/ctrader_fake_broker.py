"""A simulated cTrader Open API server (plain TCP, loopback) for tests and previews.

It speaks the real protobuf framing and messages that ctrader_trade.py uses, keeps
per-account balances, positions, orders and deals, and can be told to lose an
answer, reject an order, or move a price. It never contacts cTrader.

    broker = FakeBroker(); broker.start()    # broker.port
    broker.add_user("tok-a", [(1001, False, 5551001)])
"""
from __future__ import annotations

import asyncio
import itertools
import struct
import threading
import time
from decimal import Decimal as D

from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
from ctrader_proto.OpenApiCommonMessages_pb2 import ProtoMessage, ProtoHeartbeatEvent

CLIENT_ID, CLIENT_SECRET = "fake-client", "fake-secret"
ASSETS = {1: "USD", 2: "EUR", 3: "JPY", 4: "XAU", 5: "BTC", 6: "GBP"}
# id: name, base, quote, digits, lotSize, minVolume, stepVolume, slDistance(points)
SYMBOLS = {
    1: ("EURUSD", 2, 1, 5, 10_000_000, 100_000, 100_000, 0),
    2: ("USDJPY", 1, 3, 3, 10_000_000, 100_000, 100_000, 0),
    3: ("XAUUSD", 4, 1, 2, 10_000, 100, 100, 0),
    4: ("BTCUSD", 5, 1, 2, 100, 1, 1, 0),
    5: ("US Tech 100", 0, 1, 2, 100, 10, 10, 0),
    6: ("GBPUSD", 6, 1, 5, 10_000_000, 100_000, 100_000, 0),
    7: ("Volatility 75 Index", 0, 1, 2, 100, 100, 100, 0),
}
PRICES = {1: (D("1.08500"), D("1.08510")), 2: (D("150.120"), D("150.135")), 3: (D("2650.10"), D("2650.40")),
          4: (D("97000.00"), D("97020.00")), 5: (D("21000.00"), D("21001.50")), 6: (D("1.27000"), D("1.27015")),
          7: (D("380000.00"), D("380020.00"))}


def now_ms():
    return time.time_ns() // 1_000_000


class FakeBroker:
    def __init__(self, live=False):
        self.live = live              # True: plays live.ctraderapi.com (only live accounts authorise here)
        self.tokens, self.accounts = {}, {}
        self.prices = dict(PRICES)
        self.bars = {}                # symbol id -> {minute: (open, high, low, close)}
        self.ids = itertools.count(50_000_001)
        self.new_orders = []          # every ProtoOANewOrderReq received: (account, req)
        self.lose_next_answer = set() # accounts whose next order answer is dropped (order still fills)
        self.reject_next = {}         # account -> errorCode
        self.closed_market = set()    # symbol ids that send no spots
        self.port = 0
        self._loop = None

    # ── setup ──
    def add_user(self, token, accounts, *, scope=m.SCOPE_TRADE, balance=10_000_00):
        self.tokens[token] = {"scope": scope, "accounts": [a[0] for a in accounts]}
        for acct, live, login in accounts:
            self.accounts.setdefault(acct, {"live": live, "login": login, "balance": balance, "deposit": 1,
                                            "positions": {}, "orders": {}, "deals": [], "history": [], "flows": []})

    def start(self):
        ready = threading.Event()

        def run():
            self._loop = asyncio.new_event_loop()
            asyncio.set_event_loop(self._loop)
            server = self._loop.run_until_complete(asyncio.start_server(self._client, "127.0.0.1", 0))
            self.port = server.sockets[0].getsockname()[1]
            ready.set()
            self._loop.run_forever()
        threading.Thread(target=run, daemon=True).start()
        ready.wait(5)
        return self

    def call(self, fn):
        """Run fn on the broker thread (for state changes from tests)."""
        done, out = threading.Event(), []
        self._loop.call_soon_threadsafe(lambda: (out.append(fn()), done.set()))
        done.wait(5)
        return out[0] if out else None

    # ── helpers ──
    def rate_to_usd(self, quote):
        if quote == 1:
            return D(1)
        for sid, (name, base, q, *_r) in SYMBOLS.items():
            bid, ask = self.prices[sid]
            if base == 1 and q == quote:
                return 1 / ((bid + ask) / 2)
            if base == quote and q == 1:
                return (bid + ask) / 2
        return D(1)

    def unrealized(self, acct, pos):
        sid, side, vol, entry = pos["symbol"], pos["side"], pos["volume"], pos["price"]
        bid, ask = self.prices[sid]
        mark = bid if side == m.BUY else ask
        sign = 1 if side == m.BUY else -1
        return (mark - entry) * sign * D(vol) / 100 * self.rate_to_usd(SYMBOLS[sid][2])

    def position_msg(self, pos, status=m.POSITION_STATUS_OPEN):
        td = m.ProtoOATradeData(symbolId=pos["symbol"], volume=pos["volume"], tradeSide=pos["side"],
                                openTimestamp=pos["opened"], label=pos["label"], comment=pos.get("comment", ""))
        kw = {}
        if pos.get("sl"):
            kw["stopLoss"] = float(pos["sl"])
        if pos.get("tp"):
            kw["takeProfit"] = float(pos["tp"])
        if pos.get("usedMargin") is not None:
            kw["usedMargin"] = int(pos["usedMargin"])
        return m.ProtoOAPosition(
            positionId=pos["id"], tradeData=td, positionStatus=status,
            swap=int(pos.get("swap", 0)), price=float(pos["price"]),
            commission=int(pos.get("commission", 0)), moneyDigits=2,
            trailingStopLoss=bool(pos.get("trailing", False)),
            guaranteedStopLoss=bool(pos.get("guaranteed", False)),
            utcLastUpdateTimestamp=int(pos.get("updated", pos["opened"])),
            **kw,
        )

    def order_msg(self, o, status):
        td = m.ProtoOATradeData(symbolId=o["symbol"], volume=o["volume"], tradeSide=o["side"],
                                openTimestamp=o["created"], label=o["label"])
        kw = {k: float(o[k]) for k in ("limitPrice", "stopPrice", "stopLoss", "takeProfit") if o.get(k)}
        if o.get("executed") is not None:
            kw["executedVolume"] = o["executed"]
        return m.ProtoOAOrder(orderId=o["id"], tradeData=td, orderType=o["type"], orderStatus=status,
                              clientOrderId=o.get("cid", ""), closingOrder=o.get("closing", False),
                              positionId=o.get("position", 0), **kw)

    # ── server ──
    async def _client(self, reader, writer):
        authed, app_ok = set(), False

        def send(msg, mid=None):
            fields = {"payloadType": msg.payloadType, "payload": msg.SerializeToString()}
            if mid:
                fields["clientMsgId"] = mid
            wire = ProtoMessage(**fields).SerializeToString()
            writer.write(struct.pack(">I", len(wire)) + wire)

        def err(code, mid, acct=None):
            kw = {"ctidTraderAccountId": acct} if acct else {}
            send(p.ProtoOAErrorRes(errorCode=code, description="fake", **kw), mid)

        try:
            while True:
                n = struct.unpack(">I", await reader.readexactly(4))[0]
                frame = ProtoMessage.FromString(await reader.readexactly(n))
                mid, t = frame.clientMsgId, frame.payloadType

                def parse(cls):
                    return cls.FromString(frame.payload)
                if t == ProtoHeartbeatEvent().payloadType:
                    continue
                if t == p.ProtoOAApplicationAuthReq().payloadType:
                    r = parse(p.ProtoOAApplicationAuthReq)
                    if (r.clientId, r.clientSecret) != (CLIENT_ID, CLIENT_SECRET):
                        err("CH_CLIENT_AUTH_FAILURE", mid)
                    else:
                        app_ok = True
                        send(p.ProtoOAApplicationAuthRes(), mid)
                elif not app_ok:
                    err("CH_CLIENT_NOT_AUTHENTICATED", mid)
                elif t == p.ProtoOAGetAccountListByAccessTokenReq().payloadType:
                    r = parse(p.ProtoOAGetAccountListByAccessTokenReq)
                    tok = self.tokens.get(r.accessToken)
                    if not tok:
                        err("CH_ACCESS_TOKEN_INVALID", mid)
                        continue
                    send(p.ProtoOAGetAccountListByAccessTokenRes(
                        accessToken=r.accessToken, permissionScope=tok["scope"],
                        ctidTraderAccount=[m.ProtoOACtidTraderAccount(
                            ctidTraderAccountId=a, isLive=self.accounts[a]["live"], traderLogin=self.accounts[a]["login"],
                            brokerTitleShort="Deriv") for a in tok["accounts"]]), mid)
                elif t == p.ProtoOAAccountAuthReq().payloadType:
                    r = parse(p.ProtoOAAccountAuthReq)
                    tok = self.tokens.get(r.accessToken)
                    if not tok or r.ctidTraderAccountId not in tok["accounts"]:
                        err("CH_ACCESS_TOKEN_INVALID", mid)
                        continue
                    if self.accounts[r.ctidTraderAccountId]["live"] != self.live:
                        err("CH_CTID_TRADER_ACCOUNT_NOT_FOUND", mid)       # wrong host for this account
                        continue
                    authed.add(r.ctidTraderAccountId)
                    send(p.ProtoOAAccountAuthRes(ctidTraderAccountId=r.ctidTraderAccountId), mid)
                else:
                    self._account_request(t, frame, mid, authed, send, err)
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    def _account_request(self, t, frame, mid, authed, send, err):
        req_types = {x().payloadType: x for x in (
            p.ProtoOATraderReq, p.ProtoOAAssetListReq, p.ProtoOASymbolsListReq, p.ProtoOASymbolByIdReq,
            p.ProtoOASymbolsForConversionReq, p.ProtoOASubscribeSpotsReq, p.ProtoOAReconcileReq,
            p.ProtoOAGetPositionUnrealizedPnLReq, p.ProtoOADealListReq, p.ProtoOACashFlowHistoryListReq,
            p.ProtoOAOrderListReq, p.ProtoOAGetTrendbarsReq, p.ProtoOANewOrderReq, p.ProtoOAClosePositionReq,
            p.ProtoOAAmendPositionSLTPReq, p.ProtoOAAmendOrderReq, p.ProtoOACancelOrderReq)}
        cls = req_types.get(t)
        if cls is None:
            err("UNSUPPORTED_MESSAGE", mid)
            return
        r = cls.FromString(frame.payload)
        a = r.ctidTraderAccountId
        if a not in authed:
            err("ACCOUNT_NOT_AUTHORIZED", mid, a)
            return
        acct = self.accounts[a]
        if cls is p.ProtoOATraderReq:
            send(p.ProtoOATraderRes(ctidTraderAccountId=a, trader=m.ProtoOATrader(
                ctidTraderAccountId=a, balance=acct["balance"], depositAssetId=acct["deposit"], moneyDigits=2,
                traderLogin=acct["login"], accountType=m.HEDGED, balanceVersion=1)), mid)
        elif cls is p.ProtoOAAssetListReq:
            send(p.ProtoOAAssetListRes(ctidTraderAccountId=a, asset=[m.ProtoOAAsset(assetId=k, name=v) for k, v in ASSETS.items()]), mid)
        elif cls is p.ProtoOASymbolsListReq:
            send(p.ProtoOASymbolsListRes(ctidTraderAccountId=a, symbol=[
                m.ProtoOALightSymbol(symbolId=k, symbolName=v[0], enabled=True, baseAssetId=v[1], quoteAssetId=v[2])
                for k, v in SYMBOLS.items()]), mid)
        elif cls is p.ProtoOASymbolByIdReq:
            out = []
            for sid in r.symbolId:
                name, base, quote, digits, lot, minv, step, sld = SYMBOLS[sid]
                out.append(m.ProtoOASymbol(symbolId=sid, digits=digits, pipPosition=max(0, digits - 1), lotSize=lot,
                                           minVolume=minv, maxVolume=lot * 100, stepVolume=step, slDistance=sld,
                                           tpDistance=0, distanceSetIn=m.SYMBOL_DISTANCE_IN_POINTS,
                                           tradingMode=m.ENABLED, enableShortSelling=True, scheduleTimeZone="UTC"))
            send(p.ProtoOASymbolByIdRes(ctidTraderAccountId=a, symbol=out), mid)
        elif cls is p.ProtoOASymbolsForConversionReq:
            chain = []
            for sid, v in SYMBOLS.items():
                if {v[1], v[2]} == {r.firstAssetId, r.lastAssetId}:
                    chain = [sid]
            send(p.ProtoOASymbolsForConversionRes(ctidTraderAccountId=a, symbol=[
                m.ProtoOALightSymbol(symbolId=s, symbolName=SYMBOLS[s][0], baseAssetId=SYMBOLS[s][1],
                                     quoteAssetId=SYMBOLS[s][2]) for s in chain]), mid)
        elif cls is p.ProtoOASubscribeSpotsReq:
            send(p.ProtoOASubscribeSpotsRes(ctidTraderAccountId=a), mid)
            for sid in r.symbolId:
                if sid in self.closed_market:
                    continue
                bid, ask = self.prices[sid]
                send(p.ProtoOASpotEvent(ctidTraderAccountId=a, symbolId=sid, bid=int(bid * 100000),
                                        ask=int(ask * 100000), timestamp=now_ms()))
        elif cls is p.ProtoOAReconcileReq:
            send(p.ProtoOAReconcileRes(ctidTraderAccountId=a,
                                       position=[self.position_msg(x) for x in acct["positions"].values()],
                                       order=[self.order_msg(o, m.ORDER_STATUS_ACCEPTED) for o in acct["orders"].values()]), mid)
        elif cls is p.ProtoOAGetPositionUnrealizedPnLReq:
            rows = []
            for x in acct["positions"].values():
                gross_cents = int(self.unrealized(a, x) * 100)
                net_cents = gross_cents + int(x.get("swap", 0)) - abs(int(x.get("commission", 0)))
                rows.append(m.ProtoOAPositionUnrealizedPnL(
                    positionId=x["id"], grossUnrealizedPnL=gross_cents, netUnrealizedPnL=net_cents))
            send(p.ProtoOAGetPositionUnrealizedPnLRes(ctidTraderAccountId=a, moneyDigits=2, positionUnrealizedPnL=rows), mid)
        elif cls is p.ProtoOADealListReq:
            deals = [d for d in acct["deals"] if r.fromTimestamp <= d.executionTimestamp <= r.toTimestamp]
            send(p.ProtoOADealListRes(ctidTraderAccountId=a, deal=deals, hasMore=False), mid)
        elif cls is p.ProtoOACashFlowHistoryListReq:
            send(p.ProtoOACashFlowHistoryListRes(ctidTraderAccountId=a, depositWithdraw=acct["flows"]), mid)
        elif cls is p.ProtoOAOrderListReq:
            send(p.ProtoOAOrderListRes(ctidTraderAccountId=a, order=[
                self.order_msg(o, o["status"]) for o in acct["history"] if r.fromTimestamp <= o["created"] <= r.toTimestamp],
                hasMore=False), mid)
        elif cls is p.ProtoOAGetTrendbarsReq:
            # Practice candles: `bars` holds {minute: (open, high, low, close)}, at most 500 a reply, newest kept.
            rows = sorted((t, v) for t, v in self.bars.get(r.symbolId, {}).items() if r.fromTimestamp <= t * 60000 <= r.toTimestamp)
            more, rows = len(rows) > 500, rows[-500:]
            u = lambda v: int(round(v * 100000))
            send(p.ProtoOAGetTrendbarsRes(ctidTraderAccountId=a, period=r.period, timestamp=r.toTimestamp, symbolId=r.symbolId, hasMore=more,
                                          trendbar=[m.ProtoOATrendbar(volume=1, utcTimestampInMinutes=t, low=u(lo), deltaOpen=u(o) - u(lo),
                                                                      deltaHigh=u(h) - u(lo), deltaClose=u(c) - u(lo)) for t, (o, h, lo, c) in rows]), mid)
        elif cls is p.ProtoOANewOrderReq:
            self._new_order(a, acct, r, mid, send)
        elif cls is p.ProtoOAClosePositionReq:
            pos = acct["positions"].get(r.positionId)
            if not pos:
                send(p.ProtoOAOrderErrorEvent(ctidTraderAccountId=a, errorCode="POSITION_NOT_FOUND"), mid)
                return
            self._close(a, acct, pos, r.volume, mid, send)
        elif cls is p.ProtoOAAmendPositionSLTPReq:
            pos = acct["positions"].get(r.positionId)
            if not pos:
                send(p.ProtoOAOrderErrorEvent(ctidTraderAccountId=a, errorCode="POSITION_NOT_FOUND"), mid)
                return
            pos["sl"] = D(str(r.stopLoss)) if r.HasField("stopLoss") else None
            pos["tp"] = D(str(r.takeProfit)) if r.HasField("takeProfit") else None
            if r.HasField("trailingStopLoss"):
                pos["trailing"] = bool(r.trailingStopLoss)
            pos["updated"] = now_ms()
            o = {"id": next(self.ids), "symbol": pos["symbol"], "volume": pos["volume"], "side": pos["side"],
                 "created": now_ms(), "label": pos["label"], "type": m.STOP_LOSS_TAKE_PROFIT, "position": pos["id"]}
            send(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_REPLACED,
                                         position=self.position_msg(pos), order=self.order_msg(o, m.ORDER_STATUS_ACCEPTED)), mid)
        elif cls is p.ProtoOAAmendOrderReq:
            o = acct["orders"].get(r.orderId)
            if not o:
                send(p.ProtoOAOrderErrorEvent(ctidTraderAccountId=a, errorCode="OA_ORDER_NOT_FOUND"), mid)
                return
            if r.HasField("limitPrice"):
                o["limitPrice"] = D(str(r.limitPrice))
            if r.HasField("stopPrice"):
                o["stopPrice"] = D(str(r.stopPrice))
            o["stopLoss"] = D(str(r.stopLoss)) if r.HasField("stopLoss") else None
            o["takeProfit"] = D(str(r.takeProfit)) if r.HasField("takeProfit") else None
            send(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_REPLACED,
                                         order=self.order_msg(o, m.ORDER_STATUS_ACCEPTED)), mid)
        elif cls is p.ProtoOACancelOrderReq:
            o = acct["orders"].pop(r.orderId, None)
            if not o:
                send(p.ProtoOAOrderErrorEvent(ctidTraderAccountId=a, errorCode="OA_ORDER_NOT_FOUND"), mid)
                return
            o["status"], o["executed"] = m.ORDER_STATUS_CANCELLED, 0
            acct["history"].append(o)
            send(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_CANCELLED,
                                         order=self.order_msg(o, m.ORDER_STATUS_CANCELLED)), mid)

    def _new_order(self, a, acct, r, mid, send):
        self.new_orders.append((a, r))
        if acct["live"] != self.live:
            send(p.ProtoOAOrderErrorEvent(ctidTraderAccountId=a, errorCode="FAKE_WRONG_HOST"), mid)
            return
        code = self.reject_next.pop(a, None)
        if code:
            send(p.ProtoOAOrderErrorEvent(ctidTraderAccountId=a, errorCode=code), mid)
            return
        lost = a in self.lose_next_answer
        self.lose_next_answer.discard(a)
        reply = (lambda msg, i=None: None) if lost else send
        bid, ask = self.prices[r.symbolId]
        o = {"id": next(self.ids), "symbol": r.symbolId, "volume": r.volume, "side": r.tradeSide, "created": now_ms(),
             "label": r.label, "cid": r.clientOrderId, "type": r.orderType}
        if r.orderType in (m.LIMIT, m.STOP):
            o.update(limitPrice=D(str(r.limitPrice)) if r.HasField("limitPrice") else None,
                     stopPrice=D(str(r.stopPrice)) if r.HasField("stopPrice") else None,
                     stopLoss=D(str(r.stopLoss)) if r.HasField("stopLoss") else None,
                     takeProfit=D(str(r.takeProfit)) if r.HasField("takeProfit") else None, status=m.ORDER_STATUS_ACCEPTED)
            acct["orders"][o["id"]] = o
            reply(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_ACCEPTED,
                                          order=self.order_msg(o, m.ORDER_STATUS_ACCEPTED)), mid)
            return
        fill = ask if r.tradeSide == m.BUY else bid
        if r.orderType == m.MARKET_RANGE:
            tick = D(1).scaleb(-SYMBOLS[r.symbolId][3])
            if abs(fill - D(str(r.baseSlippagePrice))) > r.slippageInPoints * tick:
                o.update(status=m.ORDER_STATUS_CANCELLED, executed=0)
                acct["history"].append(o)
                reply(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_CANCELLED,
                                              order=self.order_msg(o, m.ORDER_STATUS_CANCELLED)), mid)
                return
        sign = 1 if r.tradeSide == m.BUY else -1
        sl = fill - sign * D(r.relativeStopLoss) / 100000 if r.HasField("relativeStopLoss") else None
        tp = fill + sign * D(r.relativeTakeProfit) / 100000 if r.HasField("relativeTakeProfit") else None
        pos = {"id": next(self.ids), "symbol": r.symbolId, "volume": r.volume, "side": r.tradeSide, "price": fill,
               "sl": sl, "tp": tp, "opened": now_ms(), "label": r.label, "comment": r.comment}
        acct["positions"][pos["id"]] = pos
        o.update(status=m.ORDER_STATUS_FILLED, executed=r.volume, position=pos["id"])
        acct["history"].append(o)
        deal = m.ProtoOADeal(dealId=next(self.ids), orderId=o["id"], positionId=pos["id"], volume=r.volume,
                             filledVolume=r.volume, symbolId=r.symbolId, createTimestamp=now_ms(),
                             executionTimestamp=now_ms(), executionPrice=float(fill), tradeSide=r.tradeSide,
                             dealStatus=m.FILLED, commission=0, moneyDigits=2, label=r.label)
        acct["deals"].append(deal)
        reply(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_ACCEPTED,
                                      order=self.order_msg(o, m.ORDER_STATUS_ACCEPTED)), mid)
        reply(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_FILLED,
                                      order=self.order_msg(o, m.ORDER_STATUS_FILLED), position=self.position_msg(pos),
                                      deal=deal), mid)

    def _close(self, a, acct, pos, volume, mid, send, *, by_stop=False):
        close_vol = min(int(volume), int(pos["volume"]))
        bid, ask = self.prices[pos["symbol"]]
        exit_ = (pos["sl"] if by_stop else (bid if pos["side"] == m.BUY else ask))
        sign = 1 if pos["side"] == m.BUY else -1
        gross = (exit_ - pos["price"]) * sign * D(close_vol) / 100 * self.rate_to_usd(SYMBOLS[pos["symbol"]][2])
        acct["balance"] += int(gross * 100)
        partial = close_vol < pos["volume"]
        if partial:
            pos["volume"] -= close_vol
            pos["updated"] = now_ms()
            pos_status = m.POSITION_STATUS_OPEN
        else:
            del acct["positions"][pos["id"]]
            pos_status = m.POSITION_STATUS_CLOSED
        side = m.SELL if pos["side"] == m.BUY else m.BUY
        o = {"id": next(self.ids), "symbol": pos["symbol"], "volume": close_vol, "side": side, "created": now_ms(),
             "label": pos["label"], "type": m.MARKET, "closing": True, "position": pos["id"],
             "status": m.ORDER_STATUS_FILLED, "executed": close_vol}
        acct["history"].append(o)
        deal = m.ProtoOADeal(dealId=next(self.ids), orderId=o["id"], positionId=pos["id"], volume=close_vol,
                             filledVolume=close_vol, symbolId=pos["symbol"], createTimestamp=now_ms(),
                             executionTimestamp=now_ms(), executionPrice=float(exit_), tradeSide=side,
                             dealStatus=m.FILLED, moneyDigits=2, label=pos["label"],
                             closePositionDetail=m.ProtoOAClosePositionDetail(
                                 entryPrice=float(pos["price"]), grossProfit=int(gross * 100), swap=0, commission=0,
                                 balance=acct["balance"], moneyDigits=2, closedVolume=close_vol))
        acct["deals"].append(deal)
        if send:
            send(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_ACCEPTED,
                                         order=self.order_msg(o, m.ORDER_STATUS_ACCEPTED)), mid)
            send(p.ProtoOAExecutionEvent(ctidTraderAccountId=a, executionType=m.ORDER_FILLED,
                                         order=self.order_msg(o, m.ORDER_STATUS_FILLED),
                                         position=self.position_msg(pos, pos_status), deal=deal), mid)
        return gross

    def hit_stop(self, account, position_id):
        """Close a position at its stop (a loss) as the broker would."""
        acct = self.accounts[account]
        return self.call(lambda: self._close(account, acct, acct["positions"][position_id],
                                             acct["positions"][position_id]["volume"], None, None, by_stop=True))
