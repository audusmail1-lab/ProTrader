from pathlib import Path
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, patch

from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient

import ctrader_demo_wire as wire
from ctrader_demo_orders import LIVE_ORDERS
from ctrader_demo_risk import Blocked
from ctrader_link import Config, Store, TRADE_API, install
from ctrader_production import ORIGIN, install_production


class LiveOwnerTests(TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.env={
            "CTRADER_PRODUCTION_DEMO":"1","CTRADER_PRODUCTION_LIVE_PILOT":"1",
            "CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED":"1",
            "CTRADER_PRODUCTION_OWNER_ID":"owner","CTRADER_PRODUCTION_DEMO_ACCOUNT_ID":"121",
            "CTRADER_PRODUCTION_DEMO_FEE_USD":"1","CTRADER_PRODUCTION_TRADE_ACCOUNT_ID":"777",
            "CTRADER_PRODUCTION_TRADE_FEE_USD":"1","CTRADER_PRODUCTION_NEWS_WEEK":"clear"
        }
        for kind in ("DEMO","TRADE"):
            for name,value in (("CLIENT_ID",kind+"-fixture-id"),("CLIENT_SECRET",kind+"-fake-secret"),
                               ("TOKEN_KEY",Fernet.generate_key().decode())):
                self.env[f"CTRADER_PRODUCTION_{kind}_{name}"]=value
        self.app=FastAPI()
        def owner(req):
            cookie=req.cookies.get("pt_session","")
            if cookie=="teacher-live":
                return {"id":"owner","role":"teacher"}
            if cookie=="someone-else":
                return {"id":"not-owner","role":"teacher"}
        install_production(self.app,owner,self.env,data=self.root,require_mount=False)
        self.web=TestClient(self.app,base_url=ORIGIN,headers={"Origin":ORIGIN},cookies={"pt_session":"teacher-live"})
        self.addCleanup(self.web.close)
        self.cfg=Config(ORIGIN,str(self.root/"ctrader"/"real-execution.sqlite"),
                        self.env["CTRADER_PRODUCTION_TRADE_TOKEN_KEY"].encode(),False)
        self.state=Store(self.cfg)
        self.state.start("owner","s","state","nonce")
        self.assertTrue(self.state.claim("owner","s","state","nonce"))
        self.assertTrue(self.state.finish("owner","state",
                        {"access":"mock-live","expires_at":int(time.time())+600},
                        [{"id":"777","name":"Deriv","display":"1234"}]))
        enc,_=self.state.selection_grant("owner","777")
        self.assertTrue(self.state.select("owner","777",enc))
        self.deadline=self.root/"ctrader"/"live-send-until"
        self.order={"direction":"buy","risk":"0.5","stop":"100","target":"150"}
        self.plan={"entry":"47000","volume":1,"relative_stop":10000000,"relative_target":15000000,"risk_usd":"1"}
        timer=patch("ctrader_demo_orders.time.monotonic",side_effect=lambda:time.time_ns()/1e5)
        timer.start()
        self.addCleanup(timer.stop)

    def allow(self):
        self.deadline.write_text(str(int(time.time())+600))

    def acknowledge(self):
        self.assertEqual(self.web.post(LIVE_ORDERS+"/acknowledge",data={"ack":"real-money"},
                                       follow_redirects=False).status_code,303)

    def review(self):
        with patch.object(wire.DemoBroker,"review",return_value=self.plan):
            return self.web.post(LIVE_ORDERS+"/review",data=self.order,follow_redirects=False)

    def test_acknowledgment_global_pause_and_masked_confirmation(self):
        self.assertIn("REAL MONEY",self.web.get(LIVE_ORDERS).text)
        self.assertEqual(self.web.get(LIVE_ORDERS,headers={"cookie":"pt_session=someone-else"}).status_code,404)
        self.assertIn("acknowledge risk",self.review().text)
        self.allow()
        self.assertIn("acknowledge risk",self.review().text)
        self.acknowledge()
        response=self.review()
        self.assertEqual(response.status_code,303)
        path=response.headers["location"]
        page=self.web.get(path)
        for text in ("Confirm live order","•1234","0.01 units","SL 46900","TP 47150","Send live order"):
            self.assertIn(text,page.text)
        self.assertNotIn("mock-live",page.text)
        self.deadline.unlink()
        with patch.object(wire.DemoBroker,"dispatch",new_callable=AsyncMock) as dispatch:
            self.assertEqual(self.web.post(LIVE_ORDERS+"/send",data={"intent":path.split("=")[-1]}).status_code,409)
            dispatch.assert_not_awaited()

    def test_only_first_owner_submit_and_pause_rechecked_at_socket_boundary(self):
        self.allow()
        self.acknowledge()
        reviewed=self.review().headers["location"].split("=")[-1]
        count=[]
        async def stopped(_b,token,intent,plan,key,fence,save):
            self.deadline.unlink()
            fence()
            count.append(key)
        with patch.object(wire.DemoBroker,"dispatch",new=stopped):
            self.assertEqual(self.web.post(LIVE_ORDERS+"/send",data={"intent":reviewed}).status_code,409)
        self.assertEqual(count,[])
        self.allow()
        self.web.post(LIVE_ORDERS+"/pause")
        self.assertIn("acknowledge risk",self.review().text)
        self.acknowledge()
        key=self.review().headers["location"].split("=")[-1]
        async def matched(b,token,intent,plan,key,fence,save):
            self.assertTrue(b.cfg.live_execution)
            fence()
            self.assertTrue(save(1234))
            count.append(key)
            return "filled"
        with patch.object(wire.DemoBroker,"dispatch",new=matched):
            send=self.web.post(LIVE_ORDERS+"/send",data={"intent":key})
            self.assertIn("Broker confirmed a live fill",send.text)
            self.web.post(LIVE_ORDERS+"/send",data={"intent":key})
        self.assertEqual(count,[key])
        with self.state.db() as d:
            self.assertEqual(d.execute("select count(*) from demo_order_audit where action='dispatching'").fetchone()[0],1)

    def test_trade_credentials_and_consent_are_not_view_only(self):
        self.assertIn("LIVE TRADING",self.web.post(TRADE_API+"/connect").text)
        self.assertIn("scope=trading",self.web.post(TRADE_API+"/connect").text)
        bad={**self.env,"CTRADER_PRODUCTION_TRADE_CLIENT_ID":"DEMO-fixture-id"}
        with self.assertRaises(ValueError):
            install_production(FastAPI(),lambda r:None,bad,data=self.root,require_mount=False)
        with self.assertRaises(ValueError):
            install(FastAPI(),lambda r:None,Config(ORIGIN,"/unused",b"unused",False,live_execution=True))


class BrokerEnvironmentTests(IsolatedAsyncioTestCase):
    async def test_wire_refuses_mismatched_environment_even_after_trade_scope(self):
        for live in (True,False):
            cfg=SimpleNamespace(pilot_account=101,client_id="id",client_secret="secret",live_execution=live)
            broker=wire.DemoBroker(cfg,None)
            w=SimpleNamespace(close=lambda:None)
            return_list=wire.p.ProtoOAGetAccountListByAccessTokenRes(permissionScope=wire.m.SCOPE_TRADE)
            return_list.ctidTraderAccount.add(ctidTraderAccountId=101,isLive=not live)
            request=AsyncMock(side_effect=[object(),return_list])
            with patch.object(wire.asyncio,"open_connection",new=AsyncMock(return_value=(None,w))) as connect, \
                 patch.object(wire.Wire,"request",new=request):
                with self.assertRaises(Blocked):
                    async with broker.session("fake"): self.fail("wrong environment accepted")
                self.assertEqual(connect.call_args.args[0],wire.LIVE_HOST if live else wire.HOST)
                self.assertEqual(request.await_count,2)
