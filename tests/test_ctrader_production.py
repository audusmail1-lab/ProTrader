from html import unescape
from pathlib import Path
from tempfile import TemporaryDirectory
import re
import time
from unittest import TestCase
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from ctrader_link import API, CALLBACK, LIVE_API, LIVE_CALLBACK, LIVE_PAGE, PAGE, Store
from ctrader_production import ORIGIN, install_demo_release, install_production, production_configs

OWNER_OPTIONS="/api/brokers/ctrader/workspace-options"


class ProductionBrokerTests(TestCase):
    def setUp(self):
        data=TemporaryDirectory()
        self.addCleanup(data.cleanup)
        self.data=Path(data.name)
        self.env={
            "CTRADER_PRODUCTION_DEMO":"1","CTRADER_PRODUCTION_LIVE_VIEW":"1",
            "CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED":"1",
            "CTRADER_PRODUCTION_OWNER_ID":"academy-owner",
            "CTRADER_PRODUCTION_DEMO_ACCOUNT_ID":"11",
            "CTRADER_PRODUCTION_DEMO_FEE_USD":"1",
        }
        for kind in ("DEMO","LIVE"):
            self.env.update({f"CTRADER_PRODUCTION_{kind}_{k}":v for k,v in {
                "CLIENT_ID":"fixture-"+kind,"CLIENT_SECRET":"fake-"+kind,
                "TOKEN_KEY":Fernet.generate_key().decode()}.items()})
        self.env["CTRADER_HOSTED_SMOKE_APPROVAL"]="Sentinel_"+"f"*32
        self.env["CTRADER_HOSTED_ONE_SEND_UNTIL"]=str(int(time.time())+300)
        self.web=self.get_client(self.env)

    def get_client(self, env, install=install_production):
        def session(req: Request):
            cookie=req.cookies.get("pt_session")
            return {"id":"academy-owner" if cookie in {"owner","student"} else "other-owner",
                    "role":"student" if cookie=="student" else "teacher"} if cookie else None
        app=FastAPI()
        install(app,session,env,data=self.data,require_mount=False)
        web=TestClient(app,base_url=ORIGIN)
        self.addCleanup(web.close)
        return web

    def test_disabled_defaults_and_precise_owner_entitlement(self):
        off=self.get_client({})
        self.assertEqual(off.get(OWNER_OPTIONS).status_code,404)
        self.assertEqual(off.get(PAGE).status_code,404)
        for mode in (None,"student","other"):
            h={"Cookie":f"pt_session={mode}"} if mode else {}
            self.assertIn(self.web.get(LIVE_PAGE,headers=h).status_code,(401,404))
            self.assertEqual(self.web.get(OWNER_OPTIONS,headers=h).status_code,404)
        self.web.cookies.set("pt_session","owner")
        r=self.web.get(OWNER_OPTIONS)
        self.assertEqual(r.json(),{"demo":True,"liveView":True,"livePilot":False})
        self.assertIn("no-store",r.headers["Cache-Control"])
        self.assertEqual(self.web.get(OWNER_OPTIONS,headers={"host":"other.test"}).status_code,404)
        self.assertEqual(self.web.post(LIVE_API+"/connect").status_code,403)
        self.assertEqual(self.web.post(LIVE_API+"/orders/send",headers={"Origin":ORIGIN}).status_code,404)

    def test_separate_scopes_redirects_keys_and_no_smoke(self):
        self.web.cookies.set("pt_session","owner")
        for api,callback,scope in ((API,CALLBACK,"trading"),(LIVE_API,LIVE_CALLBACK,"accounts")):
            result=self.web.post(api+"/connect",headers={"Origin":ORIGIN})
            self.assertEqual(result.status_code,200)
            link=unescape(re.search(r'rel="noreferrer" href="([^"]+)"',result.text).group(1))
            q=parse_qs(urlsplit(link).query)
            self.assertEqual(q["scope"],[scope])
            self.assertEqual(q["redirect_uri"],[ORIGIN+callback])
            self.assertNotIn("CLIENT_SECRET",result.text)
        cd,lv=production_configs(self.env,data=self.data,require_mount=False)
        self.assertFalse(cd.hosted_smoke_until)
        self.assertNotEqual(cd.path,lv.path)
        self.assertIn("sending is paused",self.web.get(PAGE+"/demo-orders").text)
        self.assertNotIn("Review a demo order",self.web.get(LIVE_PAGE).text)
        with self.assertRaises(ValueError):
            production_configs({**self.env,"CTRADER_PRODUCTION_LIVE_CLIENT_ID":"fixture-DEMO"},
                               data=self.data,require_mount=False)

    def test_live_callback_and_disconnect_cannot_change_demo_grant(self):
        self.web.cookies.set("pt_session","owner")
        settings=production_configs(self.env,data=self.data,require_mount=False)
        demo=Store(settings[0])
        with demo.db() as d:
            d.execute("INSERT INTO grants VALUES (?,?,?,?,?)",
                      ("academy-owner",b"demo-independent","[]","11",time.time()+600))
        consent=self.web.post(LIVE_API+"/connect",headers={"Origin":ORIGIN})
        link=unescape(re.search(r'rel="noreferrer" href="([^"]+)"',consent.text).group(1))
        state=parse_qs(urlsplit(link).query)["state"][0]
        tokens={"access":"live-token-not-for-browser","refresh":"live-private","expires_at":int(time.time())+600}
        with patch("ctrader_link.Spotware.exchange",return_value=tokens), \
             patch("ctrader_link.Spotware.discover",new=AsyncMock(return_value=[{"id":"81","name":"Broker","display":"9801"}])), \
             patch("ctrader_link.Spotware.authenticate_demo",new=AsyncMock()):
            r=self.web.get(LIVE_CALLBACK,params={"code":"fixture","state":state})
            self.assertIn("View",r.text.title())
            r=self.web.post(LIVE_API+"/select",data={"account":"81"},headers={"Origin":ORIGIN})
            self.assertIn("•9801 · Linked",r.text)
            self.assertNotIn(tokens["access"],r.text)
            self.web.post(LIVE_API+"/disconnect",headers={"Origin":ORIGIN})
        self.assertFalse(Store(settings[1]).view("academy-owner")["connected"])
        self.assertEqual(demo.view("academy-owner")["selected"],"11")


    def test_demo_release_disallows_live_and_unrehearsed_chart_even_with_flags(self):
        web=self.get_client({**self.env,"CTRADER_PRODUCTION_LIVE_PILOT":"1",
                             "CTRADER_PRODUCTION_DEMO_CHART_LIMIT":"1"},install_demo_release)
        for who in ("student","other"):
            self.assertEqual(web.get(OWNER_OPTIONS,headers={"Cookie":f"pt_session={who}"}).status_code,404)
        web.cookies.set("pt_session","owner")
        self.assertEqual(web.get(OWNER_OPTIONS).json(),{"demo":True,"liveView":False,"livePilot":False})
        self.assertIn("Demo sending is paused",web.get(PAGE+"/demo-orders").text)
        self.assertEqual(web.get(LIVE_PAGE).status_code,404)
        self.assertEqual(web.get("/broker-connections/ctrader/live-trading").status_code,404)
        self.assertEqual(web.get(PAGE+"/demo-orders/chart-positions").status_code,404)

    def test_release_can_sync_exact_full_close_without_placing_order(self):
        from ctrader_demo_orders import OrderStore, ORDERS
        web=self.get_client(self.env,install_demo_release)
        web.cookies.set("pt_session","owner")
        cd,_=production_configs(self.env,data=self.data,require_mount=False)
        store=Store(cd); orders=OrderStore(store)
        store.start("academy-owner","s","state","nonce")
        self.assertTrue(store.claim("academy-owner","s","state","nonce"))
        self.assertTrue(store.finish("academy-owner","state",
                     {"access":"fixture-demo","expires_at":int(time.time())+600},
                     [{"id":"11","name":"Deriv","display":"7609"}]))
        encrypted,_=store.selection_grant("academy-owner","11")
        self.assertTrue(store.select("academy-owner","11",encrypted))
        # Capture the session value from a route-created ticket, not the cookie.
        plan={"entry":"48000","volume":1,"relative_stop":10000000,"relative_target":15000000,"risk_usd":"1"}
        with patch("ctrader_demo_orders.DemoBroker.review",new=AsyncMock(return_value=plan)):
            reviewed=web.post(ORDERS+"/review",data={"direction":"buy","stop":"100","target":"150","risk":"0.5"},
                              headers={"Origin":ORIGIN},follow_redirects=False)
        self.assertEqual(reviewed.status_code,303,reviewed.text)
        status=reviewed.headers["location"]; key=status.rsplit("=",1)[1]
        with store.db() as db:
            db.execute("UPDATE demo_orders SET state='filled' WHERE id=?",(key,))
            db.execute("INSERT INTO demo_broker_refs VALUES(?,?,?)",(key,"11",123))
            orders._audit(db,key,"dispatching")
        self.assertIn("Check whether cTrader closed this position",web.get(status).text)
        start=int(time.monotonic())+10
        with patch("ctrader_demo_orders.time",wraps=time) as clock, \
             patch("ctrader_demo_orders.DemoBroker.reconcile",new=AsyncMock(side_effect=["filled","filled_closed"])) as read, \
             patch("ctrader_demo_orders.DemoBroker.dispatch",new=AsyncMock()) as dispatch:
            clock.monotonic.side_effect=iter(range(start,start+900,10))
            first=web.post(ORDERS+"/check-close",data={"intent":key},headers={"Origin":ORIGIN})
            self.assertEqual(first.status_code,409)
            self.assertNotIn("full close.",web.get(status).text)
            second=web.post(ORDERS+"/check-close",data={"intent":key},headers={"Origin":ORIGIN})
            self.assertEqual(second.status_code,200,second.text)
            self.assertIn("Broker confirmed the demo fill and full close",second.text)
            self.assertEqual(read.await_args.kwargs["trusted_id"],123)
            self.assertEqual(read.await_count,2)
            dispatch.assert_not_called()
        self.assertEqual(orders.last_recovered("11"),"filled_closed")

    def test_release_chart_market_sell_to_close_and_refuses_limit_and_duplicate(self):
        from ctrader_demo_orders import OrderStore, ORDERS
        from ctrader_demo_risk import MarketChartIntent
        env={**self.env,"CTRADER_PRODUCTION_DEMO_CHART_MARKET":"1"}
        web=self.get_client(env,install_demo_release)
        web.cookies.set("pt_session","owner")
        options=web.get(OWNER_OPTIONS).json()
        self.assertTrue(options["chartDemoMarket"])
        self.assertFalse(options["livePilot"])
        cd,_=production_configs(env,data=self.data,require_mount=False)
        store=Store(cd)
        store.start("academy-owner","s","state","nonce")
        self.assertTrue(store.claim("academy-owner","s","state","nonce"))
        self.assertTrue(store.finish("academy-owner","state",
                     {"access":"fixture-demo","expires_at":int(time.time())+600},
                     [{"id":"11","name":"Deriv","display":"7609"}]))
        encrypted,_=store.selection_grant("academy-owner","11")
        self.assertTrue(store.select("academy-owner","11",encrypted))
        (self.data/"ctrader"/"demo-send-until").write_text(str(int(time.time())+300),"ascii")
        plan={"entry":"48000","min_entry":"47990","volume":1,"relative_stop":10000000,
              "relative_target":15000000,"risk_usd":"1.10","symbol_id":501,"slippage":10000}
        form={"direction":"sell","stop":"100","target":"150","risk":"0.5","symbol":"BTCUSD","kind":"market"}
        headers={"Origin":ORIGIN}
        writes=[]
        async def write(_broker, token, intent, quote, key, fence, remember):
            self.assertIsInstance(intent,MarketChartIntent)
            self.assertEqual(intent.direction,"sell")
            fence()
            self.assertTrue(remember(321))
            writes.append(key)
            return "verify_required"
        with patch("ctrader_demo_orders.DemoBroker.review",new=AsyncMock(return_value=plan)) as review, \
             patch("ctrader_demo_orders.DemoBroker.dispatch",new=write), \
             patch("ctrader_demo_orders.DemoBroker.chart_exposure",new=AsyncMock(return_value=[])), \
             patch("ctrader_demo_orders.DemoBroker.reconcile",new=AsyncMock(side_effect=["filled","filled_closed"])) as history, \
             patch("ctrader_demo_orders.time",wraps=time) as clock:
            start=int(time.monotonic())+10
            clock.monotonic.side_effect=iter(range(start,start+3000,35))
            rejected=web.post(ORDERS+"/review-preset",data={**form,"kind":"limit"},headers=headers)
            self.assertEqual(rejected.status_code,409)
            review.assert_not_called()
            result=web.post(ORDERS+"/review-preset",data=form,headers=headers)
            self.assertIn("Minimum fill price: 47990",result.text)
            self.assertIn("Send one demo order",result.text)
            status=result.url.path+"?"+result.url.query.decode()
            key=status.rsplit("=",1)[1]
            filled=web.post(ORDERS+"/send",data={"intent":key},headers=headers)
            self.assertIn("Broker confirmed a demo fill with stop loss and take profit.",filled.text)
            self.assertEqual(history.await_count,1)
            web.post(ORDERS+"/send",data={"intent":key},headers=headers)
            self.assertEqual(writes,[key])
            chart=web.get(ORDERS+"/chart-positions")
            self.assertEqual(chart.status_code,200,chart.text)
            self.assertTrue(chart.json()["lastCloseConfirmed"])
            self.assertEqual(history.await_count,2)
            closed=web.get(status)
            self.assertIn("Broker confirmed the demo fill and full close",closed.text)
        self.assertEqual(OrderStore(store).last_recovered("11"),"filled_closed")
        self.write_release_preview(result.text,filled.text,closed.text)

    def write_release_preview(self,review,filled,closed):
        import html
        import os
        import re
        output=os.environ.get("CTRADER_RELEASE_PREVIEW")
        if not output:
            return
        panels=[]
        for name, src in (("01 · Review",review),("02 · Broker fill",filled),("03 · Broker close",closed)):
            src=re.sub(r'<input[^>]*>', '', src)
            src=re.sub(r'<a [^>]*>', '<a>', src)
            src=re.sub(r'<form [^>]*>', '<form>', src)
            panels.append(f'<section><h2>{name}</h2><iframe sandbox title="{name}" srcdoc="{html.escape(src,quote=True)}"></iframe></section>')
        Path(output).write_text('''<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PROTrader cTrader demo release preview</title>
<style>
*{box-sizing:border-box}body{background:#090e16;color:#edf7f2;font:16px/1.6 system-ui;margin:0;padding:clamp(18px,5vw,70px)}
main{max-width:1440px;margin:auto}header{max-width:760px;margin-bottom:38px}h1{font-size:clamp(32px,6vw,58px);line-height:1.05;margin:.3em 0}
strong{color:#5ee6af}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,315px),1fr));gap:16px}
section{background:#111b27;border:1px solid #243243;border-radius:16px;overflow:hidden}h2{margin:0;padding:14px 18px;font-size:15px;color:#8fe9c3}
iframe{display:block;border:0;width:100%;height:450px;background:#090e16;pointer-events:none}footer{padding-top:26px;color:#adbed1;max-width:820px}
</style><main><header><strong>PROTRADER / OWNER DEMO</strong><h1>Review, fill, close</h1>
<p>These are screens rendered by the release candidate using simulated broker data. They are read-only.
Paper remains the default. No real-money account or order is available.</p></header><div class="grid">'''
            +''.join(panels)+'''</div><footer>First release scope: owner-only BTCUSD market orders.
Buy and Sell use the broker quote and retain a reviewed price bound. Stop and target distances are measured from the fill.
Pending limit orders are not enabled. The close shows only after matching broker history confirms it.</footer></main></html>''',encoding="utf-8")
