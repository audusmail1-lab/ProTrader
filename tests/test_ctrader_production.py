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
from ctrader_production import ORIGIN, install_production, production_configs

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

    def get_client(self, env):
        def session(req: Request):
            cookie=req.cookies.get("pt_session")
            return {"id":"academy-owner" if cookie in {"owner","student"} else "other-owner",
                    "role":"student" if cookie=="student" else "teacher"} if cookie else None
        app=FastAPI()
        install_production(app,session,env,data=self.data,require_mount=False)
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
