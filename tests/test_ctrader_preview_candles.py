from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase

from ctrader_demo_risk import Blocked, Intent, MarketChartIntent
from ctrader_demo_wire import DemoBroker, deadline_ms, preview_bars
from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m


class CandleTests(TestCase):
    def test_only_valid_broker_bars_are_returned_in_order(self):
        a=m.ProtoOATrendbar(volume=3,utcTimestampInMinutes=20,low=4700000000,deltaOpen=200000,
                            deltaHigh=500000,deltaClose=100000)
        b=m.ProtoOATrendbar(volume=7,utcTimestampInMinutes=19,low=4690000000,deltaOpen=0,
                            deltaHigh=500000,deltaClose=400000)
        future=m.ProtoOATrendbar(volume=7,utcTimestampInMinutes=55,low=4690000000,deltaOpen=0,
                                 deltaHigh=500000,deltaClose=400000)
        payload=p.ProtoOAGetTrendbarsRes(ctidTraderAccountId=11,period=m.M1,timestamp=0,symbolId=7,
                                        trendbar=[a,future,b])
        bars=preview_bars(payload,7,m.M1,2000)
        self.assertEqual([x["time"] for x in bars],[1140,1200])
        self.assertEqual(bars[1],{"time":1200,"open":47002.0,"high":47005.0,"low":47000.0,"close":47001.0,"vol":3})
        with self.assertRaises(Blocked):
            preview_bars(payload,8,m.M1,2000)


class FreshQuoteTests(IsolatedAsyncioTestCase):
    async def test_margin_before_quote_and_drift_still_blocks_send(self):
        seen=[]
        cfg=SimpleNamespace(chart_review_only=False)
        broker=DemoBroker(cfg,None)
        wallet=p.ProtoOAExpectedMarginRes(ctidTraderAccountId=11,moneyDigits=2)
        wallet.margin.add(volume=1,buyMargin=100,sellMargin=100)
        class Stub:
            account=11
            async def request(self,req,expected):
                if expected==p.ProtoOAExpectedMarginRes:
                    seen.append("margin")
                    return wallet
                seen.append("flat")
                return p.ProtoOAReconcileRes(ctidTraderAccountId=11)
            async def submit(self,*args):
                seen.append("socket write")
                return "filled"
        @asynccontextmanager
        async def session(_):
            yield Stub()
        async def inspect(_,intent):
            seen.append("fresh quote")
            return (4,dict(volume=1,relative_stop=10000000,relative_target=15000000,
                           risk_usd="2",equity_usd="10000",slippage=2,entry="47025"),
                    deadline_ms(),datetime.now(timezone.utc).date().isoformat())
        broker.session=session
        broker.inspect=inspect
        intent=Intent("buy",Decimal(100),Decimal(150),Decimal(".5"))
        quote=dict(symbol_id=4,volume=1,relative_stop=10000000,relative_target=15000000,entry="47000")
        with self.assertRaisesRegex(Blocked,"moved beyond"):
            await broker.dispatch("fixture",intent,quote,"id",lambda:None)
        self.assertEqual(seen,["margin","fresh quote","flat"])

    async def test_approved_market_cap_uses_reviewed_price_not_latest_quote(self):
        calls=[]
        cfg=SimpleNamespace(chart_review_only=False,hosted_preview=True,live_execution=False,hosted_chart_entry_cap=10)
        broker=DemoBroker(cfg,None)
        wallet=p.ProtoOAExpectedMarginRes(ctidTraderAccountId=11,moneyDigits=2)
        wallet.margin.add(volume=1,buyMargin=100,sellMargin=100)
        class Stub:
            account=11
            async def request(self,req,expected):
                return wallet if expected==p.ProtoOAExpectedMarginRes else p.ProtoOAReconcileRes(ctidTraderAccountId=11)
            async def submit(self,req,fence,remember):
                fence()
                calls.append(req)
                return "filled"
        @asynccontextmanager
        async def session(_):
            yield Stub()
        base=dict(symbol_id=4,volume=1,relative_stop=10000000,relative_target=15000000,
                  risk_usd="2.30",equity_usd="10000",slippage=10000,entry="47877.291",max_entry="47887.291")
        fresh={"entry":"47885.782","max_entry":"47895.782"}
        async def inspect(_,intent):
            return 4,{**base,**fresh},deadline_ms(),datetime.now(timezone.utc).date().isoformat()
        broker.session=session
        broker.inspect=inspect
        intent=MarketChartIntent("buy",Decimal(100),Decimal(150),Decimal(".5"))
        self.assertEqual(await broker.dispatch("fixture",intent,base,"id",lambda:None),"verify_required")
        req,=calls
        self.assertEqual(req.baseSlippagePrice,47877.291)
        self.assertEqual(req.slippageInPoints,10000)
        self.assertEqual(req.orderType,m.MARKET_RANGE)
        self.assertEqual(req.relativeStopLoss,10000000)
        self.assertEqual(req.relativeTakeProfit,15000000)
        fresh.update(entry="47887.292",max_entry="47897.292")
        with self.assertRaisesRegex(Blocked,"moved beyond"):
            await broker.dispatch("fixture",intent,base,"id-new",lambda:None)
        self.assertEqual(len(calls),1)
        with self.assertRaisesRegex(Blocked,"approved broker price cap"):
            await broker.dispatch("fixture",intent,{**base,"max_entry":"47897.291"},"id-tamper",lambda:None)
        self.assertEqual(len(calls),1)

    async def test_production_demo_sell_price_floor_stays_anchored(self):
        calls=[]
        cfg=SimpleNamespace(chart_review_only=False,hosted_preview=False,live_execution=False,production_demo_market=True)
        broker=DemoBroker(cfg,None)
        wallet=p.ProtoOAExpectedMarginRes(ctidTraderAccountId=11,moneyDigits=2)
        wallet.margin.add(volume=1,buyMargin=100,sellMargin=100)
        class Stub:
            account=11
            async def request(self,req,expected):
                return wallet if expected==p.ProtoOAExpectedMarginRes else p.ProtoOAReconcileRes(ctidTraderAccountId=11)
            async def submit(self,req,fence,remember):
                fence()
                calls.append(req)
                return "filled"
        @asynccontextmanager
        async def session(_):
            yield Stub()
        base=dict(symbol_id=4,volume=1,relative_stop=10000000,relative_target=15000000,
                  risk_usd="2.30",equity_usd="10000",slippage=10000,entry="47877.291",min_entry="47867.291")
        fresh={"entry":"47870.782","min_entry":"47860.782"}
        async def inspect(_,intent):
            return 4,{**base,**fresh},deadline_ms(),datetime.now(timezone.utc).date().isoformat()
        broker.session=session
        broker.inspect=inspect
        intent=MarketChartIntent("sell",Decimal(100),Decimal(150),Decimal(".5"))
        self.assertEqual(await broker.dispatch("fixture",intent,base,"id",lambda:None),"verify_required")
        req,=calls
        self.assertEqual(req.baseSlippagePrice,47877.291)
        self.assertEqual(req.slippageInPoints,10000)
        self.assertEqual(req.orderType,m.MARKET_RANGE)
        self.assertEqual(req.relativeStopLoss,10000000)
        self.assertEqual(req.relativeTakeProfit,15000000)
        fresh.update(entry="47867.290",min_entry="47857.290")
        with self.assertRaisesRegex(Blocked,"moved beyond"):
            await broker.dispatch("fixture",intent,base,"id-new",lambda:None)
        self.assertEqual(len(calls),1)
        with self.assertRaisesRegex(Blocked,"approved broker price cap"):
            await broker.dispatch("fixture",intent,{**base,"min_entry":"47857.291"},"id-tamper",lambda:None)
        self.assertEqual(len(calls),1)
