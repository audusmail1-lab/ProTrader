import asyncio
from dataclasses import replace
from decimal import Decimal as D
import json
import tempfile
import time
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient

import ctrader_link as link
from ctrader_demo_risk import Blocked, Intent, Snapshot, size
from ctrader_demo_orders import OrderStore, ORDERS
from ctrader_demo_wire import DemoBroker, Wire, verified_fill
from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m, OpenApiCommonMessages_pb2 as c

ORIGIN="https://localhost:8443"
GRANT={"access":"fixture-token","refresh":"fixture-refresh","expires_at":2**35}
FORM={"direction":"buy","stop":"0.00100","target":"0.00300","risk":"0.5"}
SNAP=Snapshot(D(10000),D(10000),0,False,D("1.10000"),D("1.10006"),5,
              100000,100000000,10000,10000000,D("0.00010"),D("0.00010"),D(1),True)
BUY=Intent.parse(FORM,D(".5"))

class RiskTests(unittest.TestCase):
    def test_cap_step_and_protection(self):
        plan=size(BUY,SNAP)
        self.assertEqual(plan["volume"],1_000_000)  # 0.10 lot cap in this fixture
        self.assertEqual(plan["relative_stop"],100)
        self.assertEqual(plan["relative_target"],300)
        self.assertLessEqual(D(plan["risk_usd"]),50)
        self.assertLessEqual(D(size(BUY,replace(SNAP,lot_size=100_000_000))["risk_usd"]),50)
    def test_risk_input_and_limits(self):
        for form in ({**FORM,"stop":"0"}, {**FORM,"risk":"0.51"}, {**FORM,"risk":"NaN"},
                     {**FORM,"volume":"1"}, {**FORM,"stop":"1e-3"}):
            with self.assertRaises(Blocked):
                Intent.parse(form,D(".5"))
    def test_fail_closed(self):
        for override in ({"equity":D(9700)},{"losses":3},{"exposure":True},{"aria_ready":False},
                         {"ask":D("1.1008")},{"min_volume":9000000},{"bid":D(0)}):
            with self.subTest(override=override), self.assertRaises(Blocked):
                size(BUY,replace(SNAP,**override))
    def test_reserve_blocks_crossing_daily_limit(self):
        s=replace(SNAP,equity=D(9702))
        with self.assertRaises(Blocked):
            size(BUY,s)

class OrderTests(unittest.TestCase):
    def setUp(self):
        self.d=tempfile.TemporaryDirectory(); self.addCleanup(self.d.cleanup)
        self.cfg=link.Config(ORIGIN,self.d.name+"/p.sqlite",Fernet.generate_key(),False,
                            "fixture-id","fixture-secret",101,"owner","EURUSD",D(".5"),D(1),False)
        self.store=link.Store(self.cfg)
        self.add_grant()
        self.order_store=OrderStore(self.store)
        app=FastAPI()
        link.install(app,lambda req:{"id":req.headers.get("x-test-user","owner")},self.cfg)
        self.web=TestClient(app,base_url=ORIGIN,client=("127.0.0.1",1000),
                            headers={"origin":ORIGIN},cookies={"pt_session":"fixture-session"})
        self.addCleanup(self.web.close)

    def add_grant(self):
        self.store.start("owner","session","st","at")
        self.assertTrue(self.store.claim("owner","session","st","at"))
        self.assertTrue(self.store.finish("owner","st",GRANT,[{"id":"101","name":"Demo","display":"0101"}]))
        encrypted,_=self.store.selection_grant("owner","101")
        self.assertTrue(self.store.select("owner","101",encrypted))

    def get_review(self):
        with patch.object(DemoBroker,"review",return_value=size(BUY,SNAP)):
            response=self.web.post(ORDERS+"/review",data=FORM,follow_redirects=False)
        self.assertEqual(response.status_code,303,response.text)
        return response.headers["location"].split("intent=")[1]

    def test_preview_to_one_confirmed_fill_and_double_click(self):
        key=self.get_review()
        self.assertIn("Confirm demo order",self.web.get(ORDERS+"?intent="+key).text)
        calls=[]
        async def fake_dispatch(_broker,
                      token,intent,quote,order_id,fence):
            self.assertEqual(token,GRANT["access"])
            self.assertEqual(intent,BUY)
            self.assertGreater(quote["relative_stop"],0)
            fence()
            calls.append(order_id)
            return "filled"
        with patch.object(DemoBroker,"dispatch",new=fake_dispatch), patch("ctrader_demo_orders.time.monotonic",side_effect=lambda: time.time_ns()/1e7):
            # Explicit request repetition: only the first may reach transport.
            # Use distinct clocks across review and confirm.
            for _ in range(2):
                response=self.web.post(ORDERS+"/send",data={"intent":key})
                self.assertIn("Broker confirmed a demo fill",response.text)
        self.assertEqual(calls,[key])

    def test_timeout_locks_next_order(self):
        key=self.get_review()
        async def timeout(_broker,token,intent,quote,order_id,fence):
            fence()
            raise TimeoutError
        with patch.object(DemoBroker,"dispatch",new=timeout), patch("ctrader_demo_orders.time.monotonic",return_value=10**12):
            response=self.web.post(ORDERS+"/send",data={"intent":key})
        self.assertIn("Broker outcome needs verification",response.text)
        with self.assertRaises(Blocked):
            self.order_store.review("101","x","b"*32,BUY,size(BUY,SNAP))

    def test_fail_before_socket_write_if_consent_revoked(self):
        key=self.get_review()
        self.assertTrue(self.order_store.claim(key,"101",link.digest("fixture-session")))
        encrypted,_=self.store.selection_grant("owner","101")
        self.store.disconnect("owner")
        with self.assertRaises(Blocked):
            self.order_store.fence(key,"101","owner",encrypted)
        self.assertEqual(self.order_store.finish(key,"blocked"),"blocked")

    def test_host_origin_and_user_guards(self):
        self.assertEqual(self.web.get(ORDERS,headers={"x-test-user":"other"}).status_code,404)
        self.assertEqual(self.web.post(ORDERS+"/review",headers={"origin":"https://evil.invalid"},data=FORM).status_code,403)
        self.assertEqual(self.web.post(ORDERS+"/review",data={**FORM,"risk":"1"}).status_code,409)

    def test_baseline_requires_flat_first_observation_no_deals(self):
        with self.assertRaises(Blocked): self.order_store.baseline(101,"2026-12-07",D(10000),False)
        self.assertEqual(self.order_store.baseline(101,"2026-12-07",D(10000),True),D(10000))
        self.assertEqual(self.order_store.baseline(101,"2026-12-07",D(9800),False),D(10000))

    def test_pilot_oauth_requests_trading_only_for_owner(self):
        self.assertIn("scope=trading",link.Spotware(self.cfg).start_url("foo"))
        self.assertIn("scope=accounts",link.Spotware(replace(self.cfg,pilot_account=0)).start_url("foo"))

class WireTests(unittest.IsolatedAsyncioTestCase):
    async def test_wire_ignores_unrelated_fill_and_broker_ack(self):
        req=p.ProtoOANewOrderReq(ctidTraderAccountId=101,symbolId=4,orderType=m.MARKET_RANGE,
                                tradeSide=m.BUY,volume=100000,relativeStopLoss=100,relativeTakeProfit=300,
                                clientOrderId="a"*32)
        tr=m.ProtoOATradeData(symbolId=4,volume=100000,tradeSide=m.BUY)
        o=m.ProtoOAOrder(orderId=9,tradeData=tr,orderType=m.MARKET_RANGE,
                         orderStatus=m.ORDER_STATUS_FILLED,clientOrderId=req.clientOrderId)
        e=p.ProtoOAExecutionEvent(ctidTraderAccountId=101,executionType=m.ORDER_FILLED,order=o)
        e.deal.CopyFrom(m.ProtoOADeal(dealId=11,orderId=9,positionId=12,volume=100000,filledVolume=100000,
            symbolId=4,createTimestamp=1,executionTimestamp=2,tradeSide=m.BUY,dealStatus=m.FILLED))
        e.position.CopyFrom(m.ProtoOAPosition(positionId=12,tradeData=tr,positionStatus=m.POSITION_STATUS_OPEN,
            swap=0,price=1.1,stopLoss=1.099,takeProfit=1.103))
        self.assertEqual(verified_fill(e,req),"filled")
        unprotected=p.ProtoOAExecutionEvent(); unprotected.CopyFrom(e); unprotected.position.ClearField("stopLoss")
        self.assertEqual(verified_fill(unprotected,req),"verify_required")
        frames=[]
        for kind,client_id in [(m.ORDER_FILLED,"b"*32),(m.ORDER_ACCEPTED,"a"*32),(m.ORDER_FILLED,"a"*32)]:
            f=p.ProtoOAExecutionEvent();f.CopyFrom(e);f.executionType=kind;f.order.clientOrderId=client_id
            frames.append(c.ProtoMessage(payloadType=f.payloadType,payload=f.SerializeToString()))
        sent=[]
        class FakeWire(Wire):
            async def send(self,data,request_id=None,before_write=None):
                if before_write: before_write()
                sent.append(data.clientOrderId)
            async def frame(self): return frames.pop(0)
        self.assertEqual(await FakeWire(None,None,101).submit(req),"filled")
        self.assertEqual(sent,["a"*32])

if __name__=="__main__":
    unittest.main()
