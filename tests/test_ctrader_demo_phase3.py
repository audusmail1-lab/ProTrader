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
from ctrader_demo_risk import Blocked, Intent, MarketChartIntent, Snapshot, size
from ctrader_demo_orders import OrderStore, ORDERS
from ctrader_demo_wire import DemoBroker, Wire, aria_profile, check_symbol_rules, pilot_volume_cap, protection_minimums, verified_fill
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
    def test_capped_btc_demo_reserves_worst_case_risk_and_preserves_lot_ceiling(self):
        intent=MarketChartIntent("buy",D(100),D(150),D(".5"))
        snap=replace(SNAP,digits=3,bid=D("47867.358"),ask=D("47885.782"),
                     min_volume=1,max_volume=1,step_volume=1,lot_size=100,stop_min=D(20),target_min=D(20))
        capped=size(intent,snap,entry_cap=D(10))
        self.assertEqual(capped["volume"],1)
        self.assertEqual(capped["slippage"],10000)
        self.assertEqual(D(capped["max_entry"]),snap.ask+D(10))
        self.assertGreater(D(capped["risk_usd"]),D(size(intent,snap)["risk_usd"]))
        with self.assertRaises(Blocked):
            size(intent,snap,entry_cap=D("10.001"))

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

class BTCProfileTests(unittest.TestCase):
    def test_profile_uses_existing_sentinel_one_hour_slice(self):
        self.assertEqual(aria_profile("BTCUSD"), ("cryBTCUSD", m.H1, 3600000))
        self.assertEqual(aria_profile("EURUSD"), ("frxEURUSD", m.M15, 900000))
        with self.assertRaises(Blocked):
            aria_profile("ETHUSD")

    def test_symbol_gate_diagnoses_without_relaxing_rules(self):
        spec=m.ProtoOASymbol(symbolId=101,digits=3,pipPosition=3,
                            scheduleTimeZone="UTC",tradingMode=m.ENABLED,
                            distanceSetIn=m.SYMBOL_DISTANCE_IN_POINTS)
        spec.schedule.add(startSecond=0,endSecond=86400)
        check_symbol_rules(spec,"buy")
        for changes, message in (
            ({"digits":6},"price precision"),
            ({"scheduleTimeZone":""},"session schedule"),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(Blocked,message):
                changed=m.ProtoOASymbol(); changed.CopyFrom(spec)
                for field,val in changes.items():
                    setattr(changed,field,val)
                check_symbol_rules(changed,"buy")

    def test_percentage_protection_rounds_up_on_conservative_quote(self):
        spec=m.ProtoOASymbol(symbolId=101,digits=3,pipPosition=3,
                             distanceSetIn=m.SYMBOL_DISTANCE_IN_PERCENTAGE,
                             slDistance=4,tpDistance=4)
        bid,ask=D("46583.994"),D("46604.036")
        self.assertEqual(protection_minimums("BTCUSD",spec,bid,ask),(D("18.642"),D("18.642")))
        self.assertEqual(protection_minimums("BTCUSD",spec,bid,D("50000")),(D("20.001"),D("20.001")))
        with self.assertRaises(Blocked):
            protection_minimums("XAUUSD",spec,bid,ask)
        with self.assertRaises(Blocked):
            protection_minimums("BTCUSD",spec,ask,bid)
        spec.slDistance=5
        with self.assertRaises(Blocked):
            protection_minimums("BTCUSD",spec,bid,ask)
        spec.ClearField("slDistance")
        with self.assertRaises(Blocked):
            protection_minimums("BTCUSD",spec,bid,ask)
        spec.distanceSetIn=m.SYMBOL_DISTANCE_IN_POINTS
        spec.slDistance=20
        self.assertEqual(protection_minimums("XAUUSD",spec,bid,ask),(D("0.020"),D("0.004")))
        with self.assertRaises(Blocked):
            protection_minimums("BTCUSD",spec,bid,ask)

    def test_contract_minimum_and_metadata_fail_closed(self):
        spec=m.ProtoOASymbol(symbolId=101,digits=3,pipPosition=3,
                            lotSize=100,minVolume=1,maxVolume=2000,stepVolume=1)
        self.assertEqual(pilot_volume_cap("BTCUSD",spec),1)
        for attr,val in (("lotSize",1000),("minVolume",2),("stepVolume",0),
                         ("preciseTradingCommissionRate",1),("preciseMinCommission",1)):
            with self.subTest(field=attr), self.assertRaises(Blocked):
                changed=m.ProtoOASymbol(); changed.CopyFrom(spec); setattr(changed,attr,val)
                pilot_volume_cap("BTCUSD",changed)

    def test_btc_preview_uses_minimum_and_still_requires_aria_and_spread_limit(self):
        snapshot=replace(SNAP,bid=D("45960.000"),ask=D("45979.000"),digits=3,
                         min_volume=1,max_volume=1,step_volume=1,lot_size=100,
                         stop_min=D(0),target_min=D(0))
        intent=Intent("buy",D(100),D(150),D(".5"))
        plan=size(intent,snapshot)
        self.assertEqual(plan["volume"],1)
        self.assertEqual(plan["relative_stop"],10_000_000)
        self.assertEqual(plan["risk_usd"],"2.20")
        for s in (replace(snapshot,aria_ready=False),
                  replace(snapshot,ask=D("46000")),
                  replace(snapshot,equity=D(100),start_equity=D(100))):
            with self.assertRaises(Blocked):
                size(intent,s)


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
                      token,intent,quote,order_id,fence,remember_order):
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

    def test_workspace_entry_does_not_dispatch_until_explicit_demo_confirmation(self):
        from ctrader_workspace_preview import WORKSPACE, install_workspace_preview
        install_workspace_preview(self.web.app,lambda req:{"id":req.headers.get("x-test-user","owner")},
                                  self.cfg,self.store)
        with patch.object(DemoBroker,"dispatch",return_value="filled") as send:
            page=self.web.get(WORKSPACE)
            self.assertEqual(page.status_code,200)
            self.assertIn('id="ctWorkspaceTicket"',page.text)
            self.assertIn(f'<a href="{ORDERS}" id="ctWorkspaceTicket"',page.text)
            self.assertIn("Paper account",page.text)
            self.assertIn('data-broker-demo-preview="1"',page.text)
            self.assertEqual(self.web.get(WORKSPACE,headers={"x-test-user":"other"}).status_code,404)
            self.assertEqual(self.web.get("/static/sw.js").status_code,404)
            self.assertEqual(self.web.get("/vendor/lightweight-charts.standalone.production.js").status_code,200)
            self.assertEqual(self.web.get(ORDERS).status_code,200)
            key=self.get_review()
            self.assertIn("Confirm demo order",self.web.get(ORDERS+"?intent="+key).text)
            send.assert_not_called()

        async def simulated_dispatch(_broker,token,intent,quote,order_id,fence,save_broker_id):
            fence()
            self.assertEqual(order_id,key)
            self.assertTrue(save_broker_id(12345))
            return "filled"
        with patch.object(DemoBroker,"dispatch",new=simulated_dispatch), patch(
                "ctrader_demo_orders.time.monotonic",return_value=10**12):
            self.assertIn("Broker confirmed a demo fill",
                          self.web.post(ORDERS+"/send",data={"intent":key}).text)
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM demo_broker_refs").fetchone()[0],1)

    def test_workspace_requires_active_demo_and_private_local_host(self):
        from ctrader_workspace_preview import WORKSPACE, install_workspace_preview
        self.store.disconnect("owner")
        install_workspace_preview(self.web.app,lambda req:{"id":"owner"}, self.cfg,self.store)
        data=self.web.get(WORKSPACE)
        self.assertIn("Connect cTrader Demo",data.text)
        self.assertNotIn(f'<a href="{ORDERS}" id="ctWorkspaceTicket"',data.text)
        self.assertEqual(self.web.get(WORKSPACE,headers={"Host":"app.protraderacademy.company"}).status_code,404)
        prod=FastAPI()
        install_workspace_preview(prod,lambda req:{"id":"owner"},
                                  replace(self.cfg,origin="https://app.protraderacademy.company"),self.store)
        with TestClient(prod) as web:
            self.assertEqual(web.get(WORKSPACE).status_code,404)

    def test_timeout_locks_next_order(self):
        key=self.get_review()
        async def timeout(_broker,token,intent,quote,order_id,fence,remember_order):
            fence()
            raise TimeoutError
        with patch.object(DemoBroker,"dispatch",new=timeout), patch("ctrader_demo_orders.time.monotonic",return_value=10**12):
            response=self.web.post(ORDERS+"/send",data={"intent":key})
        self.assertIn("Broker outcome needs verification",response.text)
        with self.assertRaises(Blocked):
            self.order_store.review("101","x","b"*32,BUY,size(BUY,SNAP))

    def test_fresh_session_shows_pending_and_refuses_another_review_without_broker(self):
        key=self.get_review()
        async def disconnect(_broker,token,intent,quote,order_id,fence,remember_order):
            fence()
            raise ConnectionError
        with patch.object(DemoBroker,"dispatch",new=disconnect), patch("ctrader_demo_orders.time.monotonic",return_value=10**12):
            self.assertIn("Broker outcome needs verification",
                          self.web.post(ORDERS+"/send",data={"intent":key}).text)
        self.web.cookies.set("pt_session","another-fixture-session")
        page=self.web.get(ORDERS)
        self.assertEqual(page.status_code,409)
        self.assertIn("Demo orders paused",page.text)
        self.assertIn("order and deal history",page.text)
        self.assertNotIn('action="'+ORDERS+'/review"',page.text)
        self.assertIn("Check broker result",page.text)
        self.assertNotIn(key,page.text)
        self.assertEqual(self.web.get(ORDERS,headers={"x-test-user":"other"}).status_code,404)
        with patch.object(DemoBroker,"review") as review, patch("ctrader_demo_orders.time.monotonic",return_value=2*10**12):
            response=self.web.post(ORDERS+"/review",data=FORM)
            self.assertEqual(response.status_code,409)
            self.assertIn("earlier order has not been reconciled",response.text)
            review.assert_not_called()

    def test_read_only_reconciliation_works_after_browser_restart_without_resending(self):
        key=self.get_review()
        async def timeout(_broker,token,intent,quote,order_id,fence,remember_order):
            fence()
            return "verify_required"
        with patch.object(DemoBroker,"dispatch",new=timeout), patch("ctrader_demo_orders.time.monotonic",return_value=10**12):
            self.assertIn("Check broker result",self.web.post(ORDERS+"/send",data={"intent":key}).text)
        self.web.cookies.set("pt_session","fresh-browser")
        with patch.object(DemoBroker,"dispatch") as send, patch.object(DemoBroker,"reconcile",side_effect=[None,"filled"]) as read, patch(
                "ctrader_demo_orders.time.monotonic",return_value=2*10**12) as clock:
            self.assertEqual(self.web.post(ORDERS+"/reconcile",data={"check":"1"},headers={"origin":"https://evil.invalid"}).status_code,403)
            pending=self.web.post(ORDERS+"/reconcile",data={"check":"1"})
            self.assertEqual(pending.status_code,409)
            self.assertTrue(self.order_store.has_unresolved("101"))
            clock.return_value=3*10**12
            result=self.web.post(ORDERS+"/reconcile",data={"check":"1"})
            self.assertIn("Broker confirmed a demo fill with stop loss and take profit",result.text)
            self.assertEqual(read.await_count,2)
            send.assert_not_called()
        self.assertFalse(self.order_store.has_unresolved("101"))
        self.assertIn("Last recovered demo order:",self.web.get(ORDERS).text)
        self.assertTrue(self.order_store.one_time_used("101"))
        self.assertEqual(self.order_store.get(key,"101",link.digest("fixture-session"))["state"],"filled")

    def test_reconcile_cancelled_order_without_resetting_one_time_approval(self):
        key=self.get_review()
        async def dispatch(_broker,token,intent,quote,order_id,fence,remember_order):
            fence()
            self.assertTrue(remember_order(123))
            return "verify_required"
        with patch.object(DemoBroker,"dispatch",new=dispatch), patch("ctrader_demo_orders.time.monotonic",return_value=10**12):
            self.assertIn("Check broker result",self.web.post(ORDERS+"/send",data={"intent":key}).text)
        with patch.object(DemoBroker,"dispatch") as send, patch.object(DemoBroker,"reconcile",return_value="cancelled_zero"), patch(
                "ctrader_demo_orders.time.monotonic",return_value=2*10**12):
            self.assertIn("Broker cancelled the order. Zero filled; no position opened.",
                          self.web.post(ORDERS+"/reconcile",data={"check":"1"}).text)
            self.assertIn("Broker cancelled the order. Zero filled; no position opened.",
                          self.web.get(ORDERS,params={"intent":key}).text)
            self.web.post(ORDERS+"/send",data={"intent":key})
            send.assert_not_called()
        self.assertFalse(self.order_store.has_unresolved("101"))
        self.assertTrue(self.order_store.one_time_used("101"))

    def test_fail_before_socket_write_if_consent_revoked(self):
        key=self.get_review()
        self.assertTrue(self.order_store.claim(key,"101",link.digest("fixture-session")))
        encrypted,_=self.store.selection_grant("owner","101")
        self.store.disconnect("owner")
        with self.assertRaises(Blocked):
            self.order_store.fence(key,"101","owner",encrypted)
        self.assertEqual(self.order_store.finish(key,"blocked"),"blocked")

    def test_one_time_news_clearance_expires_and_never_sends_twice(self):
        plan=size(BUY,SNAP)
        key="a"*32
        def claim(key):
            self.order_store.review("101","session",key,BUY,plan)
            self.assertIsNotNone(self.order_store.claim(key,"101","session"))
        encrypted,_=self.store.selection_grant("owner","101")
        claim(key)
        with self.assertRaisesRegex(Blocked,"expired or already used"):
            self.order_store.fence(key,"101","owner",encrypted,once_until=int(time.time())-1)
        self.assertFalse(self.order_store.one_time_used("101"))
        self.order_store.fence(key,"101","owner",encrypted,once_until=int(time.time())+60)
        self.order_store.finish(key,"rejected")
        restarted=OrderStore(link.Store(self.cfg))
        self.assertTrue(restarted.one_time_used("101"))
        key="b"*32
        claim(key)
        with self.assertRaisesRegex(Blocked,"expired or already used"):
            restarted.fence(key,"101","owner",encrypted,once_until=int(time.time())+60)

    def test_separate_approval_allows_one_successor_without_deleting_old_audit(self):
        plan=size(BUY,SNAP)
        first,second,approval="a"*32,"b"*32,"d"*32
        expiry=int(time.time())+60
        encrypted,_=self.store.selection_grant("owner","101")
        db=self.order_store
        db.review("101","session",first,BUY,plan)
        db.claim(first,"101","session")
        db.fence(first,"101","owner",encrypted)
        self.assertTrue(db.remember_broker_order(first,"101",100))
        self.assertFalse(db.approve_successor_demo(approval,"101",first,expiry))
        db.finish(first,"verify_required")
        self.assertTrue(db.confirm_recovered(first,"101","owner",encrypted,"filled_closed"))
        self.assertTrue(db.approve_successor_demo(approval,"101",first,expiry))
        self.assertFalse(db.one_time_available("102",expiry,approval))
        self.assertFalse(db.one_time_available("101",expiry))
        self.assertTrue(db.one_time_available("101",expiry,approval))
        db.review("101","session",second,BUY,plan)
        db.claim(second,"101","session")
        db.fence(second,"101","owner",encrypted,once_until=expiry,authorization=approval)
        self.assertFalse(OrderStore(self.store).one_time_available("101",expiry,approval))
        self.assertEqual(db.get(first,"101","session")["state"],"filled_closed")

    def test_fill_smoke_only_accepts_fixed_ticket_with_single_use_window(self):
        from ctrader_demo_wire import broker_fill_smoke
        cfg=replace(self.cfg, pilot_symbol="BTCUSD", news_week=True, btc_fill_smoke=True)
        ticket=Intent("buy",D(100),D(150),D(".5"))
        self.assertTrue(broker_fill_smoke(cfg,ticket,True))
        self.assertFalse(broker_fill_smoke(replace(cfg,btc_fill_smoke=False),ticket,True))
        for candidate,plan,active in ((cfg,ticket,False),(replace(cfg,pilot_symbol="EURUSD"),ticket,True),
                (replace(cfg,news_week=False),ticket,True),(cfg,replace(ticket,direction="sell"),True),
                (cfg,replace(ticket,stop=D(0)),True)):
            with self.assertRaises(Blocked):
                broker_fill_smoke(candidate,plan,active)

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
