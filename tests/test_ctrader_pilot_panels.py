from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import AsyncMock, patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from ctrader_pilot_panels import CATALOG, LIVE_PREVIEW, install_pilot_panels


class PanelsTests(TestCase):
    def setUp(self):
        self.app=FastAPI()
        self.cfg=SimpleNamespace(pilot_account=101,pilot_user="owner",pilot_symbol="BTCUSD",mock=False)
        store=SimpleNamespace(view=lambda _:{"selected":"101"},
                              selection_grant=lambda *_:(b"opaque","fake-grant"))
        install_pilot_panels(self.app,lambda req:{"id":req.headers.get("x-preview-user")},self.cfg,store)
        self.client=TestClient(self.app,base_url="https://localhost:8443",client=("127.0.0.1",1))
        self.addCleanup(self.client.close)
        self.owner={"x-preview-user":"owner"}

    def test_owner_only_and_no_write_routes(self):
        for route in (CATALOG,LIVE_PREVIEW):
            self.assertEqual(self.client.get(route).status_code,404)
            self.assertEqual(self.client.post(route,headers=self.owner).status_code,405)
        self.assertEqual(self.client.get(LIVE_PREVIEW,headers={**self.owner,"host":"wrong"}).status_code,404)

    def test_live_preview_cannot_enable_anything(self):
        response=self.client.get(LIVE_PREVIEW,headers=self.owner)
        self.assertEqual(response.status_code,200)
        self.assertIn("LIVE DISABLED",response.text)
        self.assertEqual(response.text.count("<button disabled>"),2)
        self.assertNotIn("<form",response.text)

    def test_catalog_uses_broker_rows_and_labels_unreviewed_symbols(self):
        rows=(("BTCUSD","Bitcoin",True),("USDZAR","South African rand",True),
              ("XAUUSD","<script>alert(1)</script>",False))
        with patch("ctrader_pilot_panels.fetch_catalog",new=AsyncMock(return_value=rows)) as fetch:
            response=self.client.get(CATALOG,headers=self.owner)
            self.assertEqual(response.status_code,200)
            self.assertIn("Discovery only",response.text)
            self.assertIn("Demo pilot",response.text)
            self.assertIn("Unavailable from broker",response.text)
            self.assertNotIn("<script>",response.text)
            filtered=self.client.get(CATALOG+"?q=rand",headers=self.owner)
            self.assertIn("USDZAR",filtered.text)
            self.assertNotIn("BTCUSD",filtered.text)
            self.assertEqual(fetch.await_count,1)
