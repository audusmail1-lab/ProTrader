from decimal import Decimal as D
import time
from unittest import TestCase
from unittest.mock import patch

from ctrader_demo_orders import LIVE_ORDERS
from ctrader_demo_risk import Blocked, ChartIntent, MarketChartIntent, size
from ctrader_demo_wire import match_chart_exposure, verified_pending
from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
import test_ctrader_live_pilot

FIXED={"direction":"buy","kind":"limit","risk":"0.5","chart_entry":"47000",
       "chart_stop":"46900","chart_target":"47150"}


class ChartWireTests(TestCase):
    def test_limit_and_absolute_protections_must_match(self):
        req=p.ProtoOANewOrderReq(ctidTraderAccountId=11,symbolId=19,orderType=m.LIMIT,
                 tradeSide=m.BUY,volume=1,timeInForce=m.GOOD_TILL_DATE,
                 expirationTimestamp=99999999999,limitPrice=47000,stopLoss=46900,takeProfit=47150)
        order=m.ProtoOAOrder(orderId=123,tradeData=m.ProtoOATradeData(symbolId=19,volume=1,
                 tradeSide=m.BUY,label="linked"),orderType=m.LIMIT,orderStatus=m.ORDER_STATUS_ACCEPTED,
                 timeInForce=m.GOOD_TILL_DATE,expirationTimestamp=req.expirationTimestamp,
                 limitPrice=req.limitPrice,stopLoss=req.stopLoss,takeProfit=req.takeProfit)
        self.assertTrue(verified_pending(order,req))
        intent=ChartIntent.parse(FIXED,D(".5"))
        ex=p.ProtoOAReconcileRes(ctidTraderAccountId=11,order=[order])
        plan={"symbol_id":19,"volume":1}
        self.assertEqual(match_chart_exposure(ex,intent,plan,"linked",123),
                         {"state":"working","entry":"47000","stop":"46900","target":"47150"})
        self.assertIsNone(match_chart_exposure(ex,intent,plan,"wrong-label",123))
        for field in ("limitPrice","stopLoss","takeProfit","expirationTimestamp"):
            bad=m.ProtoOAOrder()
            bad.CopyFrom(order)
            bad.ClearField(field)
            self.assertFalse(verified_pending(bad,req))

    def test_filled_chart_line_uses_actual_fill_price(self):
        intent=ChartIntent.parse(FIXED,D(".5"))
        pos=m.ProtoOAPosition(positionId=50,tradeData=m.ProtoOATradeData(symbolId=19,volume=1,
                               tradeSide=m.BUY,label="ref"),positionStatus=m.POSITION_STATUS_OPEN,
                               swap=0,price=46999.1,stopLoss=46900,takeProfit=47150)
        ex=p.ProtoOAReconcileRes(ctidTraderAccountId=11,position=[pos])
        plan={"symbol_id":19,"volume":1}
        self.assertEqual(match_chart_exposure(ex,intent,plan,"ref",123),
                         {"state":"filled","entry":"46999.1","stop":"46900","target":"47150"})
        ex.position[0].ClearField("takeProfit")
        self.assertIsNone(match_chart_exposure(ex,intent,plan,"ref",123))

    def test_market_strategy_exception_cannot_authorize_limit_or_changed_levels(self):
        from types import SimpleNamespace
        from ctrader_demo_wire import chart_smoke
        cfg=SimpleNamespace(hosted_chart_approval="test",hosted_chart_market=True,hosted_preview=True,
                            live_execution=False,pilot_symbol="BTCUSD",news_week=True,
                            hosted_chart_ticket=("buy",D(".5"),D(100),D(150)))
        market={"kind":"market","direction":"buy","stop":"100","target":"150","risk":"0.5"}
        intent=MarketChartIntent.parse(market,D(".5"))
        self.assertTrue(chart_smoke(cfg,intent,True))
        for wrong,available in ((intent,False),(ChartIntent.parse(FIXED,D(".5")),True),
                                 (MarketChartIntent.parse({**market,"target":"151"},D(".5")),True)):
            with self.assertRaises(Blocked):
                chart_smoke(cfg,wrong,available)

    def test_market_chart_projects_only_verified_fill_and_actual_protections(self):
        intent=MarketChartIntent.parse({"kind":"market","direction":"buy","stop":"100",
                                        "target":"150","risk":"0.5"},D(".5"))
        pos=m.ProtoOAPosition(positionId=50,tradeData=m.ProtoOATradeData(symbolId=19,volume=1,
                             tradeSide=m.BUY,label="ref"),positionStatus=m.POSITION_STATUS_OPEN,
                             swap=0,price=47010,stopLoss=46910,takeProfit=47160)
        ex=p.ProtoOAReconcileRes(ctidTraderAccountId=11,position=[pos])
        plan={"symbol_id":19,"volume":1}
        self.assertEqual(match_chart_exposure(ex,intent,plan,"ref",123),
                         {"state":"filled","entry":"47010.0","stop":"46910.0","target":"47160.0"})
        self.assertIsNone(match_chart_exposure(ex,intent,plan,"another",123))
        ex.position[0].stopLoss=46900
        self.assertIsNone(match_chart_exposure(ex,intent,plan,"ref",123))

    def test_bad_levels_and_stop_entry_never_fall_back_to_market(self):
        for change in ({"kind":"market"},{"kind":"stop"},{"chart_stop":"47001"},{"chart_target":"46999"}):
            with self.assertRaises(Blocked):
                ChartIntent.parse({**FIXED,**change},D(".5"))
        self.assertEqual(ChartIntent.parse({**FIXED,"direction":"sell","chart_stop":"47100",
                                         "chart_target":"46850"},D(".5")).stop,D(100))

    def test_sizing_uses_preset_entry_and_requires_a_resting_limit(self):
        from dataclasses import replace
        from test_ctrader_demo_phase3 import SNAP
        intent=ChartIntent.parse(FIXED,D(".5"))
        snapshot=replace(SNAP,bid=D("47019.99"),ask=D("47020"),digits=3,lot_size=100,min_volume=1,
                         max_volume=1,step_volume=1,stop_min=D(18),target_min=D(18))
        self.assertEqual(size(intent,snapshot)["entry"],"47000")
        with self.assertRaises(Blocked):
            size(intent,replace(snapshot,bid=D("46980"),ask=D("46981")))


class ChartRouteTests(TestCase):
    def test_chart_buy_review_one_send_then_broker_backed_plot(self):
        case=test_ctrader_live_pilot.LiveOwnerTests()
        try:
            case.setUp()
            # Same reviewed route, selected under a dedicated pilot flag.
            from fastapi import FastAPI
            from fastapi.testclient import TestClient
            from ctrader_production import ORIGIN, install_production
            app=FastAPI()
            install_production(app,lambda _:{"id":"owner","role":"teacher"},
                               {**case.env,"CTRADER_PRODUCTION_LIVE_CHART_LIMIT":"1"},
                               data=case.root,require_mount=False)
            case.web=TestClient(app,base_url=ORIGIN,headers={"Origin":ORIGIN},cookies={"pt_session":"owner"})
            case.addCleanup(case.web.close)
            case.allow(); case.acknowledge()
            calls=[]
            async def send(_,token,intent,plan,oid,fence,remember):
                self.assertIsInstance(intent,ChartIntent)
                self.assertEqual((intent.chart_entry,intent.chart_stop,intent.chart_target),(D(47000),D(46900),D(47150)))
                fence()
                self.assertTrue(remember(123))
                calls.append(oid)
                return "working"
            data={**FIXED,"symbol":"BTCUSD"}
            with patch("ctrader_demo_orders.DemoBroker.review",return_value={**case.plan,"symbol_id":19}), \
                 patch("ctrader_demo_orders.DemoBroker.dispatch",new=send):
                bad=case.web.post(LIVE_ORDERS+"/review-preset",data={**data,"symbol":"EURUSD"})
                self.assertEqual(bad.status_code,409)
                result=case.web.post(LIVE_ORDERS+"/review-preset",data=data,follow_redirects=False)
                self.assertEqual(result.status_code,303,result.text)
                path=result.headers["location"]
                self.assertIn("Limit entry 47000 · SL 46900 · TP 47150",case.web.get(path).text)
                self.assertEqual(calls,[])
                send_result=case.web.post(LIVE_ORDERS+"/send",data={"intent":path.split("=")[1]})
                self.assertIn("working, not filled",send_result.text)
                self.assertEqual(len(calls),1)
            with patch("ctrader_demo_orders.DemoBroker.chart_exposure",return_value=[]) as read:
                self.assertEqual(case.web.get(LIVE_ORDERS+"/chart-positions").json(),{"orders":[]})
                self.assertEqual(read.call_args.args[1][0][-1],123)
        finally:
            case.doCleanups()
