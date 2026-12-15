from decimal import Decimal
from pathlib import Path
import time
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import AsyncMock, patch

import httpx
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from ctrader_hosted_preview import create_app, hosted_send_deadline, preflight_app, restore_verified_baseline
from ctrader_link import CALLBACK, Config, Store

ORIGIN = "https://protrader-ctrader-demo.onrender.com"
ORDERS = "/broker-connections/ctrader/demo-orders"


class HostedPreviewTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.config = {
            "CTRADER_LINK_MODE": "hosted-demo-preview",
            "CTRADER_REDIRECT_URI": ORIGIN+CALLBACK,
            "CTRADER_CALLBACK_LOGS_REDACTED": "1",
            "CTRADER_TOKEN_KEY": Fernet.generate_key().decode(),
            "CTRADER_LINK_DB_PATH": str(self.root/"ctrader-preview.sqlite"),
            "CTRADER_CLIENT_ID": "fake-app",
            "CTRADER_CLIENT_SECRET": "fake-secret",
            "CTRADER_PREVIEW_OWNER_KEY": "F"*43,
            "CTRADER_DEMO_ORDERS": "1",
            "CTRADER_DEMO_ACCOUNT_ID": "147",
            "CTRADER_DEMO_USER_ID": "hosted-owner",
            "CTRADER_DEMO_SYMBOL": "BTCUSD",
            "CTRADER_DEMO_FEE_RESERVE_USD": "1",
        }

    def client(self):
        c = TestClient(create_app(self.config, self.root, require_mount=False),
                       base_url=ORIGIN, client=("192.0.2.20", 4200))
        self.addCleanup(c.close)
        return c

    def login(self,c):
        r=c.post("/unlock", data={"key":"F"*43}, headers={"origin":ORIGIN},
                 follow_redirects=False)
        self.assertEqual(r.status_code,303)
        self.assertEqual(r.headers["location"],"/workspace-preview")
        for flag in ("httponly","secure","samesite=lax"):
            self.assertIn(flag,r.headers["set-cookie"].lower())

    def test_hosted_window_expires_and_does_not_clear_news(self):
        self.assertEqual(hosted_send_deadline({},1000),0)
        self.assertEqual(hosted_send_deadline({"CTRADER_HOSTED_ONE_SEND_UNTIL":"999"},1000),0)
        self.assertEqual(hosted_send_deadline({"CTRADER_HOSTED_ONE_SEND_UNTIL":"8200"},1000),8200)
        with self.assertRaises(ValueError):
            hosted_send_deadline({"CTRADER_HOSTED_ONE_SEND_UNTIL":"8201"},1000)
        self.assertTrue(Config.read(self.config, allow_hosted_preview=True).news_week)

    def test_preflight_needs_no_secrets_and_cannot_dispatch(self):
        with TestClient(preflight_app()) as c:
            r=c.get(CALLBACK+"?code=synthetic-canary")
            self.assertEqual(r.status_code,200)
            self.assertNotIn("synthetic-canary",r.text)
            self.assertEqual(c.get("/api/health").status_code,200)
            self.assertEqual(c.get("/workspace-preview").status_code,404)
            self.assertEqual(c.post(ORDERS+"/send").status_code,404)

    def test_restore_only_matching_day_and_linked_demo_baseline(self):
        cfg = Config.read(self.config, allow_hosted_preview=True)
        store = Store(cfg)
        day = "2026-12-07"
        env = {"CTRADER_PREVIEW_VERIFIED_BASELINE": day+":147:10000.00"}
        with self.assertRaises(ValueError):
            restore_verified_baseline(env, cfg, store, day)
        with store.db() as db:
            db.execute("INSERT INTO grants VALUES (?,?,?,?,?)",("hosted-owner",b"opaque","[]","147",9999999999))
        restore_verified_baseline(env, cfg, store, "2026-12-08")
        for _ in range(2):
            restore_verified_baseline(env, cfg, store, day)
        with self.assertRaises(ValueError):
            restore_verified_baseline({"CTRADER_PREVIEW_VERIFIED_BASELINE":day+":147:9999.00"},cfg,store,day)
        with self.assertRaises(ValueError):
            restore_verified_baseline({"CTRADER_PREVIEW_VERIFIED_BASELINE":day+":148:10000.00"},cfg,store,day)
        with store.db() as db:
            self.assertEqual([tuple(x) for x in db.execute("SELECT account,day,equity FROM demo_baselines")],
                             [("147",day,"10000.00")])
            self.assertEqual(db.execute("SELECT count(*) FROM demo_order_audit WHERE action=?",
                                        ("verified_baseline_import",)).fetchone()[0],1)

    def test_production_and_unsafe_config_fail_closed(self):
        with self.assertRaises(ValueError):
            Config.read(self.config)
        with self.assertRaises(ValueError):
            create_app(self.config, self.root)
        for changes in ({"CTRADER_REDIRECT_URI":"https://app.protraderacademy.company"+CALLBACK},
                        {"CTRADER_REDIRECT_URI":"https://other.onrender.com"+CALLBACK},
                        {"CTRADER_CALLBACK_LOGS_REDACTED":"0"},
                        {"CTRADER_DEMO_ORDERS":"0"},
                        {"CTRADER_DEMO_SYMBOL":"EURUSD"},
                        {"CTRADER_DEMO_RISK_PCT":"0.51"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                create_app({**self.config,**changes}, self.root, require_mount=False)

    def test_explicit_owner_login_and_origin_boundary(self):
        c=self.client()
        self.assertEqual(c.get("/api/health").text,"OK")
        self.assertEqual(c.get("/workspace-preview").status_code,404)
        self.assertEqual(c.get(ORDERS).status_code,401)
        self.assertEqual(c.post("/unlock",data={"key":"F"*43}).status_code,403)
        self.login(c)
        self.assertEqual(c.get("/workspace-preview",headers={"host":"wrong.test"}).status_code,404)
        self.assertIn("cTrader Demo", c.get("/workspace-preview").text)
        self.assertEqual(c.get("/api/bridge/status").status_code,404)
        self.assertEqual(c.get("/workspace-preview",headers={"cookie":"pt_session=forged"}).status_code,404)
        self.assertEqual(c.get(ORDERS).status_code,200)
        r=c.post("/api/brokers/ctrader/connect",headers={"origin": "https://other.test"})
        self.assertEqual(r.status_code,403)

    def test_hosted_chart_send_is_fixed_and_consumed_at_dispatch(self):
        from ctrader_demo_orders import OrderStore
        cfg=Config.read(self.config,allow_hosted_preview=True)
        store=Store(cfg)
        orders=OrderStore(store)
        store.start("hosted-owner","s","state","nonce")
        self.assertTrue(store.claim("hosted-owner","s","state","nonce"))
        self.assertTrue(store.finish("hosted-owner","state",
             {"access":"fixture-demo","expires_at":int(time.time())+600},
             [{"id":"147","name":"Deriv","display":"7609"}]))
        encrypted,_=store.selection_grant("hosted-owner","147")
        self.assertTrue(store.select("hosted-owner","147",encrypted))
        prior="a"*32
        with store.db() as db:
            db.execute("INSERT INTO demo_orders VALUES(?,?,?,?,?,?,?)",
                       (prior,"147","old","{}","{}",time.time(),"filled"))
            db.execute("INSERT INTO demo_broker_refs VALUES(?,?,?)",(prior,"147",50987633))
            orders._audit(db,prior,"dispatching","Fixture verified market predecessor")
        self.config.update(CTRADER_HOSTED_CHART_TEST_APPROVAL="Sentinel_"+"b"*32,
                           CTRADER_HOSTED_CHART_TICKET="buy:47000:46900:47150",
                           CTRADER_HOSTED_ONE_SEND_UNTIL=str(int(time.time())+600))
        c=self.client(); self.login(c)
        self.assertIn("Use cTrader Demo on chart",c.get("/workspace-preview").text)
        form={"kind":"limit","direction":"buy","symbol":"BTCUSD","chart_entry":"47000",
              "chart_stop":"46900","chart_target":"47150","risk":"0.5"}
        plan=dict(entry="47000",volume=1,relative_stop=10000000,relative_target=15000000,risk_usd="1")
        calls=[]
        async def dispatch(_b,t,i,p,k,fence,save):
            fence()
            self.assertTrue(save(1234))
            calls.append(k)
            return "working"
        with patch("ctrader_demo_orders.DemoBroker.review",return_value=plan), \
             patch("ctrader_demo_orders.DemoBroker.dispatch",new=dispatch), \
             patch("ctrader_demo_orders.time.monotonic",side_effect=lambda:time.time_ns()/1e5):
            mismatch=c.post(ORDERS+"/review-preset",data={**form,"chart_stop":"46910"},headers={"origin":ORIGIN})
            self.assertEqual(mismatch.status_code,409)
            r=c.post(ORDERS+"/review-preset",data=form,headers={"origin":ORIGIN},follow_redirects=False)
            self.assertEqual(r.status_code,303,r.text)
            url=r.headers["location"]
            key=url.split("=")[-1]
            self.assertIn("Send one demo order",c.get(url).text)
            self.assertIn("working, not filled",c.post(ORDERS+"/send",data={"intent":key},headers={"origin":ORIGIN}).text)
            self.assertEqual(c.post(ORDERS+"/send",data={"intent":key},headers={"origin":ORIGIN}).status_code,409)
        self.assertEqual(calls,[key])
        self.assertFalse(orders.chart_test_available("147",self.config["CTRADER_HOSTED_CHART_TEST_APPROVAL"]))
        c2=self.client(); self.login(c2)
        self.assertNotIn("Send one demo order",c2.get(ORDERS).text)

    def test_new_demo_approval_requires_exact_reconciled_cancel_and_cannot_replay_either_grant(self):
        from ctrader_demo_orders import OrderStore
        cfg=Config.read(self.config,allow_hosted_preview=True)
        store=Store(cfg); orders=OrderStore(store)
        before, cancelled="a"*32,"b"*32
        first, second, third=("Sentinel_"+x*32 for x in ("c","d","e"))
        ticket=("buy",Decimal(".5"),Decimal(100),Decimal(150))
        expiry=int(time.time())+600
        def insert(db,key,broker,status):
            db.execute("INSERT INTO demo_orders VALUES(?,?,?,?,?,?,?)",
                       (key,"147","old","{}","{}",time.time(),status))
            db.execute("INSERT INTO demo_broker_refs VALUES(?,?,?)",(key,"147",broker))
            orders._audit(db,key,"dispatching","fixture")
        with store.db() as db:
            insert(db,before,50987633,"filled_closed")
        orders.arm_chart_test("147",first,expiry,ticket,50987633)
        with store.db() as db:
            insert(db,cancelled,50989318,"cancelled_zero")
            db.execute("UPDATE hosted_chart_approval SET used_by=? WHERE account=?",(cancelled,"147"))
        with self.assertRaisesRegex(ValueError,"broker-verified"):
            orders.arm_chart_test("147",second,expiry,ticket,50989318,after_cancel=True)
        with store.db() as db:
            orders._audit(db,cancelled,"broker_reconciled","cancelled_zero")
        with self.assertRaisesRegex(ValueError,"broker-verified"):
            orders.arm_chart_test("147",second,expiry,ticket,50987633,after_cancel=True)
        with self.assertRaisesRegex(ValueError,"broker-verified"):
            orders.arm_chart_test("147",second,expiry,("sell",*ticket[1:]),50989318,after_cancel=True)
        self.assertFalse(orders.chart_test_available("147",first))
        orders.arm_chart_test("147",second,expiry,ticket,50989318,after_cancel=True)
        orders.arm_chart_test("147",second,expiry,ticket,50989318,after_cancel=True)
        self.assertTrue(orders.chart_test_available("147",second))
        with self.assertRaisesRegex(ValueError,"cannot be reused"):
            orders.arm_chart_test("147",first,expiry,ticket,50989318,after_cancel=True)
        with self.assertRaisesRegex(ValueError,"broker-verified"):
            orders.arm_chart_test("147",third,expiry,ticket,50989318,after_cancel=True)

    def test_successor_after_a_fill_requires_broker_confirmed_close_before_review(self):
        from ctrader_demo_orders import OrderStore
        cfg=Config.read(self.config,allow_hosted_preview=True)
        store=Store(cfg); orders=OrderStore(store)
        store.start("hosted-owner","s","state","nonce")
        self.assertTrue(store.claim("hosted-owner","s","state","nonce"))
        self.assertTrue(store.finish("hosted-owner","state",
             {"access":"fixture-demo","expires_at":int(time.time())+600},
             [{"id":"147","name":"Deriv","display":"7609"}]))
        encrypted,_=store.selection_grant("hosted-owner","147")
        self.assertTrue(store.select("hosted-owner","147",encrypted))
        before, opening="a"*32,"b"*32
        first, successor=("Sentinel_"+x*32 for x in ("c","d"))
        expiry=int(time.time())+600
        ticket=("buy",Decimal(".5"),Decimal(100),Decimal(150))
        form=dict(kind="market",direction="buy",stop="100",target="150",risk="0.5",symbol="BTCUSD")
        plan=dict(entry="47000",volume=1,relative_stop=10000000,relative_target=15000000,risk_usd="1")
        with store.db() as db:
            db.execute("INSERT INTO demo_orders VALUES(?,?,?,?,?,?,?)",(before,"147","old","{}","{}",time.time(),"filled_closed"))
            db.execute("INSERT INTO demo_broker_refs VALUES(?,?,?)",(before,"147",50987633))
            orders._audit(db,before,"dispatching","fixture predecessor")
        orders.arm_chart_test("147",first,expiry,ticket,50987633)
        with store.db() as db:
            db.execute("INSERT INTO demo_orders VALUES(?,?,?,?,?,?,?)",(opening,"147","old",
                '{"direction":"buy","stop":"100","target":"150","risk":"0.5","chart_market":true}',
                '{"volume":1,"relative_stop":10000000,"relative_target":15000000}',time.time(),"filled"))
            db.execute("INSERT INTO demo_broker_refs VALUES(?,?,?)",(opening,"147",50990567))
            orders._audit(db,opening,"dispatching","fixture previous test")
            db.execute("UPDATE hosted_chart_approval SET used_by=? WHERE account=?",(opening,"147"))
        with self.assertRaisesRegex(ValueError,"broker-verified fill"):
            orders.arm_chart_test("147",successor,expiry,ticket,50990567,after_fill=True)
        with store.db() as db:
            orders._audit(db,opening,"broker_reconciled","filled")
        self.config.update(CTRADER_HOSTED_CHART_TEST_APPROVAL=successor,
                           CTRADER_HOSTED_CHART_FILLED_BROKER_ORDER="50990567",
                           CTRADER_HOSTED_CHART_TICKET="buy:market:100:150",
                           CTRADER_HOSTED_ONE_SEND_UNTIL=str(expiry))
        c=self.client(); self.login(c)
        with patch("ctrader_demo_orders.DemoBroker.reconcile",side_effect=["filled","filled_closed"]) as check, \
             patch("ctrader_demo_orders.DemoBroker.review",return_value=plan) as review, \
             patch("ctrader_demo_orders.DemoBroker.dispatch") as write, \
             patch("ctrader_demo_orders.time",wraps=time) as clock:
            clock.monotonic.side_effect=iter(range(10,1000,5))
            blocked=c.post(ORDERS+"/review-preset",data=form,headers={"origin":ORIGIN})
            self.assertEqual(blocked.status_code,409)
            self.assertIn("could not be verified closed",blocked.text)
            review.assert_not_called()
            accepted=c.post(ORDERS+"/review-preset",data=form,headers={"origin":ORIGIN},follow_redirects=False)
            self.assertEqual(accepted.status_code,303,accepted.text)
            self.assertEqual(check.await_count,2)
            self.assertEqual(check.await_args.kwargs["trusted_id"],50990567)
            review.assert_awaited_once()
            write.assert_not_called()
            self.assertEqual(orders.chart_predecessor("147",successor)["state"],"filled_closed")

    def test_pending_market_auto_checks_read_only_then_renders_the_result(self):
        from ctrader_demo_orders import OrderStore
        for events,phrase,attempts in (
            (["filled"], "Broker confirmed a demo fill with stop loss and take profit.", 1),
            ([TimeoutError(), None, "filled_closed"], "Broker confirmed the demo fill and full close.", 3),
            (["cancelled_zero"], "Broker cancelled the order. Zero filled; no position opened.", 1),
            ([None,None,None], "Broker outcome needs verification", 3),
        ):
            with self.subTest(events=events), TemporaryDirectory() as tmp:
                cfg_env={**self.config,"CTRADER_LINK_DB_PATH":str(Path(tmp)/"ctrader-preview.sqlite"),
                         "CTRADER_HOSTED_AUTO_CONFIRM":"1","CTRADER_HOSTED_ONE_SEND_UNTIL":str(int(time.time())+600),
                         "CTRADER_HOSTED_CHART_TICKET":"buy:market:100:150",
                         "CTRADER_HOSTED_CHART_TEST_APPROVAL":"Sentinel_"+"b"*32}
                cfg=Config.read(cfg_env,allow_hosted_preview=True)
                store=Store(cfg); orders=OrderStore(store)
                store.start("hosted-owner","s","state","nonce")
                self.assertTrue(store.claim("hosted-owner","s","state","nonce"))
                self.assertTrue(store.finish("hosted-owner","state",
                     {"access":"fixture-demo","expires_at":int(time.time())+600},
                     [{"id":"147","name":"Deriv","display":"7609"}]))
                encrypted,_=store.selection_grant("hosted-owner","147")
                self.assertTrue(store.select("hosted-owner","147",encrypted))
                prior="a"*32
                with store.db() as db:
                    db.execute("INSERT INTO demo_orders VALUES(?,?,?,?,?,?,?)",
                               (prior,"147","old","{}","{}",time.time(),"filled_closed"))
                    db.execute("INSERT INTO demo_broker_refs VALUES(?,?,?)",(prior,"147",50987633))
                    orders._audit(db,prior,"dispatching","Fixture predecessor")
                app=create_app(cfg_env,Path(tmp),require_mount=False)
                with TestClient(app,base_url=ORIGIN) as c:
                    self.login(c)
                    plan=dict(entry="47000",volume=1,relative_stop=10000000,relative_target=15000000,risk_usd="1")
                    form=dict(kind="market",symbol="BTCUSD",direction="buy",stop="100",target="150",risk="0.5")
                    writes=[]; reads=[]
                    async def write(_b,token,intent,quote,key,fence,remember):
                        fence()
                        self.assertTrue(remember(123))
                        writes.append(key)
                        return "verify_required"
                    async def read(_b,token,intent,plan,key,dispatched,note,*,trusted_id,lookup_hint):
                        self.assertEqual(trusted_id,123)
                        self.assertEqual(key,writes[0])
                        self.assertEqual(plan["volume"],1)
                        self.assertIsNone(lookup_hint)
                        if not reads:
                            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                                         base_url=ORIGIN,cookies=dict(c.cookies.items())) as viewer:
                                auto=await viewer.get(url)
                                self.assertEqual(auto.headers.get("Refresh"),"2")
                                self.assertIn("Checking cTrader automatically",auto.text)
                                self.assertNotIn("Send one demo order",auto.text)
                        answer=events[len(reads)]
                        reads.append(True)
                        if isinstance(answer,Exception):
                            raise answer
                        return answer
                    with patch("ctrader_demo_orders.DemoBroker.review",return_value=plan), \
                         patch("ctrader_demo_orders.DemoBroker.dispatch",new=write), \
                         patch("ctrader_demo_orders.DemoBroker.reconcile",new=read), \
                         patch("ctrader_demo_orders.AUTO_DELAYS",(0,0,0)), \
                         patch("ctrader_demo_orders.time",wraps=time) as clock:
                        clock.monotonic.side_effect=iter(range(10,1000,5))
                        review=c.post(ORDERS+"/review-preset",data=form,headers={"origin":ORIGIN},follow_redirects=False)
                        self.assertEqual(review.status_code,303,review.text)
                        url=review.headers["location"]
                        key=url.split("=")[-1]
                        done=c.post(ORDERS+"/send",data={"intent":key},headers={"origin":ORIGIN})
                        self.assertIn(phrase,done.text)
                        self.assertIsNone(done.headers.get("Refresh"))
                        self.assertEqual("Check broker result" in done.text,events[-1] is None)
                        duplicate=c.post(ORDERS+"/send",data={"intent":key},headers={"origin":ORIGIN})
                        self.assertIn(phrase,duplicate.text)
                        self.assertEqual(writes,[key])
                        self.assertEqual(len(reads),attempts)
                        self.assertEqual(orders.has_unresolved("147"),events[-1] is None)

    def test_market_retry_stays_typed_and_moved_quote_never_sends_itself(self):
        from ctrader_demo_orders import OrderStore
        from ctrader_demo_risk import MarketChartIntent, PriceRefreshRequired
        cfg=Config.read(self.config,allow_hosted_preview=True)
        store=Store(cfg); orders=OrderStore(store)
        store.start("hosted-owner","s","state","nonce")
        self.assertTrue(store.claim("hosted-owner","s","state","nonce"))
        self.assertTrue(store.finish("hosted-owner","state",
             {"access":"fixture-demo","expires_at":int(time.time())+600},
             [{"id":"147","name":"Deriv","display":"7609"}]))
        enc,_=store.selection_grant("hosted-owner","147")
        self.assertTrue(store.select("hosted-owner","147",enc))
        prior="a"*32
        with store.db() as db:
            db.execute("INSERT INTO demo_orders VALUES(?,?,?,?,?,?,?)",
                       (prior,"147","old","{}","{}",time.time(),"filled"))
            db.execute("INSERT INTO demo_broker_refs VALUES(?,?,?)",(prior,"147",50987633))
            orders._audit(db,prior,"dispatching","Fixture verified market predecessor")
        approval="Sentinel_"+"c"*32
        self.config.update(CTRADER_HOSTED_CHART_TEST_APPROVAL=approval,
                           CTRADER_HOSTED_CHART_TICKET="buy:market:100:150",
                           CTRADER_HOSTED_ONE_SEND_UNTIL=str(int(time.time())+600))
        c=self.client(); self.login(c)
        h={"origin":ORIGIN}
        page=c.get(ORDERS)
        self.assertIn(ORDERS+"/review-preset",page.text)
        self.assertNotIn('action="'+ORDERS+'/review"',page.text)
        plan=dict(entry="47000",symbol_id=11,volume=1,relative_stop=10000000,relative_target=15000000,risk_usd="1")
        newer={**plan,"entry":"47025"}
        body={"kind":"market","direction":"buy","symbol":"BTCUSD","stop":"100","target":"150","risk":"0.5"}
        calls=[]
        async def simulate(_b,t,i,p,key,fence,save):
            self.assertIsInstance(i,MarketChartIntent)
            if p["entry"]=="47000":
                raise PriceRefreshRequired(newer)
            fence()
            self.assertTrue(save(1234))
            calls.append(key)
            return "filled"
        with patch("ctrader_demo_orders.DemoBroker.review",return_value=plan), \
             patch("ctrader_demo_orders.DemoBroker.dispatch",new=simulate), \
             patch("ctrader_demo_orders.time.monotonic",side_effect=lambda:time.time_ns()/1e5):
            self.assertEqual(c.post(ORDERS+"/review",data=body,headers=h).status_code,409)
            z=c.post(ORDERS+"/review-preset",data=body,headers=h,follow_redirects=False)
            self.assertEqual(z.status_code,303,z.text)
            old=z.headers["location"].split("=")[1]
            fresh=c.post(ORDERS+"/send",data={"intent":old},headers=h,follow_redirects=False)
            self.assertEqual(fresh.status_code,303,fresh.text)
            page=c.get(fresh.headers["location"])
            self.assertIn("Reviewed broker entry: 47025",page.text)
            self.assertIn("Nothing was sent",page.text)
            self.assertEqual(calls,[])
            self.assertTrue(orders.chart_test_available("147",approval))
            c.post(ORDERS+"/send",data={"intent":old},headers=h)
            self.assertEqual(calls,[])
            new=fresh.headers["location"].split("=")[1].split("&")[0]
            outcome=c.post(ORDERS+"/send",data={"intent":new},headers=h)
            self.assertIn("Broker confirmed a demo fill",outcome.text)
            self.assertEqual(calls,[new])
            self.assertFalse(orders.chart_test_available("147",approval))

    def test_hosted_chart_review_does_not_reuse_existing_send_approval(self):
        self.config.update(CTRADER_HOSTED_CHART_REVIEW="1",
                           CTRADER_HOSTED_ONE_SEND_UNTIL=str(int(time.time())+600),
                           CTRADER_HOSTED_SMOKE_APPROVAL="Sentinel_"+"a"*32)
        cfg=Config.read(self.config,allow_hosted_preview=True)
        store=Store(cfg)
        store.start("hosted-owner","s","state","nonce")
        self.assertTrue(store.claim("hosted-owner","s","state","nonce"))
        self.assertTrue(store.finish("hosted-owner","state",
             {"access":"fixture-demo","expires_at":int(time.time())+600},
             [{"id":"147","name":"Deriv","display":"7609"}]))
        encrypted,_=store.selection_grant("hosted-owner","147")
        self.assertTrue(store.select("hosted-owner","147",encrypted))
        c=self.client()
        self.login(c)
        self.assertIn("Use cTrader Demo on chart",c.get("/workspace-preview").text)
        form={"kind":"limit","direction":"buy","symbol":"BTCUSD","chart_entry":"47000",
              "chart_stop":"46900","chart_target":"47150","risk":"0.5"}
        plan=dict(entry="47000",volume=1,relative_stop=10000000,relative_target=15000000,risk_usd="1")
        with patch("ctrader_demo_orders.DemoBroker.review",return_value=plan), \
             patch("ctrader_demo_orders.DemoBroker.dispatch",new_callable=AsyncMock) as send:
            r=c.post(ORDERS+"/review-preset",data=form,headers={"origin":ORIGIN},follow_redirects=False)
            self.assertEqual(r.status_code,303)
            url=r.headers["location"]
            page=c.get(url).text
            self.assertIn("Limit entry 47000 · SL 46900 · TP 47150",page)
            self.assertNotIn("Send one demo order",page)
            failure=c.post(ORDERS+"/send",data={"intent":url.split("=")[-1]},headers={"origin":ORIGIN})
            self.assertEqual(failure.status_code,409)
            send.assert_not_awaited()

    def test_hosted_smoke_requires_the_linked_deriv_demo(self):
        self.config.update(CTRADER_HOSTED_ONE_SEND_UNTIL=str(int(time.time())+600),
                           CTRADER_HOSTED_SMOKE_APPROVAL="Sentinel_"+"a"*32)
        cfg=Config.read(self.config,allow_hosted_preview=True)
        store=Store(cfg)
        with self.assertRaises(ValueError):
            self.client()
        with store.db() as db:
            db.execute("INSERT INTO grants VALUES (?,?,?,?,?)",
                       ("hosted-owner",b"opaque",'[{"id":"147","name":"Deriv","display":"7609"}]',
                        "147",time.time()+1000))
        c=self.client()
        self.login(c)
        order = c.get(ORDERS).text
        self.assertIn("Review the one-time BTCUSD test",order)
        self.assertIn("strategy checks are skipped",order)
        self.assertNotIn("All risk and ARIA checks still apply",order)
        self.config["CTRADER_HOSTED_SMOKE_APPROVAL"]="invalid"
        with self.assertRaises(ValueError):
            self.client()

    def test_only_one_explicit_hosted_dispatch_survives_restart(self):
        self.config["CTRADER_HOSTED_ONE_SEND_UNTIL"] = str(int(time.time())+600)
        cfg = Config.read(self.config, allow_hosted_preview=True)
        store = Store(cfg)
        store.start("hosted-owner","session","state","nonce")
        self.assertTrue(store.claim("hosted-owner","session","state","nonce"))
        self.assertTrue(store.finish("hosted-owner","state",
                                    {"access":"demo-fixture","expires_at":time.time()+1000},
                                    [{"id":"147","name":"Demo","display":"0147"}]))
        e,_ = store.selection_grant("hosted-owner","147")
        self.assertTrue(store.select("hosted-owner","147",e))
        calls = []
        async def simulate(_broker, token, intent, plan, oid, fence, remember):
            self.assertEqual(token,"demo-fixture")
            fence()
            calls.append(oid)
            return "filled"
        plan = dict(volume=1, relative_stop=10000000, relative_target=15000000, risk_usd="1")
        with patch("ctrader_demo_orders.DemoBroker.review",return_value=plan), \
             patch("ctrader_demo_orders.DemoBroker.dispatch",new=simulate), \
             patch("ctrader_demo_orders.time.monotonic",side_effect=lambda:time.time_ns()/1e5):
            for idx in range(2):
                c=self.client()
                self.login(c)
                data={"direction":"buy","risk":"0.5","stop":"100","target":"150"}
                confirm=c.post(ORDERS+"/review",data=data,headers={"origin":ORIGIN},follow_redirects=False)
                self.assertEqual(confirm.status_code,303,confirm.text)
                intent=confirm.headers["location"].split("intent=")[1]
                self.assertEqual("Send one demo order" in c.get(confirm.headers["location"]).text,idx==0)
                response=c.post(ORDERS+"/send",data={"intent":intent},headers={"origin":ORIGIN})
                self.assertEqual(response.status_code,200 if idx==0 else 409,response.text)
        self.assertEqual(len(calls),1)

    @patch("ctrader_demo_orders.DemoBroker.dispatch", new_callable=AsyncMock)
    def test_send_gate_is_closed_even_with_a_valid_owner(self, dispatch):
        c=self.client()
        self.login(c)
        r=c.post(ORDERS+"/send", data={"intent":"a"*32}, headers={"origin":ORIGIN})
        self.assertEqual(r.status_code,409)
        self.assertIn("Hosted demo dispatch is paused",r.text)
        dispatch.assert_not_awaited()
