"""Single-account demo preview: deliberately separate from production execution."""
import asyncio
import hashlib
import html
import json
import re
import secrets
import time
from dataclasses import asdict
from decimal import Decimal
from urllib.parse import parse_qs

from fastapi import HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from starlette.background import BackgroundTask

from ctrader_demo_risk import Blocked, ChartIntent, MarketChartIntent, ID, Intent, PriceRefreshRequired, stored_intent
from ctrader_demo_wire import DemoBroker, chart_smoke

ORDERS = "/broker-connections/ctrader/demo-orders"
LIVE_ORDERS = "/broker-connections/ctrader/live-trading/orders"
DB_SCHEMA = """
CREATE TABLE IF NOT EXISTS demo_baselines(
 account TEXT NOT NULL, day TEXT NOT NULL, equity TEXT NOT NULL, PRIMARY KEY (account,day)
);
CREATE TABLE IF NOT EXISTS demo_orders(
 id TEXT PRIMARY KEY, account TEXT NOT NULL, session TEXT NOT NULL, body TEXT NOT NULL,
 plan TEXT NOT NULL, created REAL NOT NULL, state TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_unresolved_demo_order ON demo_orders(account)
 WHERE state IN ('checking','dispatching','verify_required');
CREATE TABLE IF NOT EXISTS demo_test_approvals(
 approval TEXT PRIMARY KEY, account TEXT NOT NULL, predecessor TEXT NOT NULL,
 expires INTEGER NOT NULL, used_by TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS demo_broker_refs(
 intent TEXT PRIMARY KEY, account TEXT NOT NULL, broker_order_id INTEGER NOT NULL, UNIQUE(account,broker_order_id)
);
CREATE TABLE IF NOT EXISTS live_owner_gate(
 account TEXT PRIMARY KEY, session TEXT NOT NULL, until REAL NOT NULL);
CREATE TABLE IF NOT EXISTS hosted_chart_approval(
 account TEXT PRIMARY KEY, approval TEXT NOT NULL, prior TEXT NOT NULL, expires INTEGER NOT NULL,
 ticket TEXT NOT NULL, used_by TEXT);
CREATE TABLE IF NOT EXISTS demo_order_audit(
 seq INTEGER PRIMARY KEY, at REAL NOT NULL, intent TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL
);"""
DONE = {"blocked","filled","rejected","verify_required","working"}
UNRESOLVED = "An earlier order has not been reconciled. Check cTrader order and deal history; do not retry."
AUTO_DELAYS = (0, 2, 4)
AUTO_READ_TIMEOUT = 6


class OrderStore:
    def __init__(self, store):
        self.store=store
        with store.db() as db:
            db.executescript(DB_SCHEMA)

    @staticmethod
    def _audit(db, key, state, detail=""):
        db.execute("INSERT INTO demo_order_audit(at,intent,action,detail) VALUES(?,?,?,?)",
                   (time.time(),key,state,str(detail)[:250]))

    def audit(self,key,state,detail=""):
        with self.store.db() as db:
            self._audit(db,key,state,detail)

    def baseline(self,account,day,equity,no_deals):
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row=db.execute("SELECT equity FROM demo_baselines WHERE account=? AND day=?",(str(account),day)).fetchone()
            if row:
                return Decimal(row["equity"])
            if not no_deals:
                raise Blocked("No verified start-of-day baseline. Use a flat demo account before its first order of the UTC day.")
            db.execute("INSERT INTO demo_baselines VALUES(?,?,?)",(str(account),day,str(equity)))
            return equity

    def review(self,account,session,key,intent,plan):
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM demo_orders WHERE account=? AND state IN ('dispatching','verify_required','checking')",
                          (account,)).fetchone():
                raise Blocked(UNRESOLVED)
            db.execute("UPDATE demo_orders SET state='blocked' WHERE account=? AND state='review'",(account,))
            db.execute("INSERT INTO demo_orders VALUES(?,?,?,?,?,?,?)",
                       (key,account,session,json.dumps(asdict(intent),default=str),json.dumps(plan),
                        time.time(),"review"))
            self._audit(db,key,"review",plan["risk_usd"])

    def has_unresolved(self, account):
        with self.store.db() as db:
            return db.execute(
                "SELECT 1 FROM demo_orders WHERE account=? AND state IN ('checking','dispatching','verify_required')",
                (account,),
            ).fetchone() is not None

    def pending_dispatch(self,account):
        with self.store.db() as db:
            return db.execute("""SELECT o.*, a.at AS dispatched, b.broker_order_id
                         FROM demo_orders o JOIN demo_order_audit a ON a.intent=o.id
                         LEFT JOIN demo_broker_refs b ON b.intent=o.id AND b.account=o.account
                         WHERE o.account=? AND o.state IN ('dispatching','verify_required')
                         AND a.action='dispatching' LIMIT 1""",(account,)).fetchone()

    def remember_broker_order(self,key,account,broker_id):
        if type(broker_id) is not int or not 0<broker_id<2**63:
            return False
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM demo_orders WHERE id=? AND account=? AND state='dispatching'",
                              (key,account)).fetchone():
                return False
            seen=db.execute("SELECT account,broker_order_id FROM demo_broker_refs WHERE intent=?",(key,)).fetchone()
            if seen:
                return (seen["account"],seen["broker_order_id"])==(account,broker_id)
            added=db.execute("INSERT OR IGNORE INTO demo_broker_refs VALUES(?,?,?)",(key,account,broker_id))
            if added.rowcount!=1:
                return False
            self._audit(db,key,"broker_id_saved","Matched the broker response to the dispatched intent.")
            return True

    def last_recovered(self,account):
        with self.store.db() as db:
            row=db.execute("""SELECT o.state FROM demo_order_audit a
                           JOIN demo_orders o ON o.id=a.intent
                           WHERE o.account=? AND a.action='broker_reconciled'
                           ORDER BY a.seq DESC LIMIT 1""",(account,)).fetchone()
            return row["state"] if row else None

    def confirm_recovered(self,key,account,uid,encrypted,result):
        if result not in ("filled","filled_closed","working","cancelled_zero"):
            return False
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row=db.execute("SELECT selected,encrypted,expires FROM grants WHERE uid=?",(uid,)).fetchone()
            if (not row or row["selected"]!=account or row["encrypted"]!=encrypted or row["expires"]<=time.time()):
                return False
            changed=db.execute("""UPDATE demo_orders SET state=? WHERE id=? AND account=?
                        AND state IN ('dispatching','verify_required') AND EXISTS
                        (SELECT 1 FROM demo_order_audit WHERE intent=? AND action='dispatching')""",
                        (result,key,account,key))
            if changed.rowcount!=1:
                return False
            self._audit(db,key,"broker_reconciled",result)
            return True

    def filled_for_session(self,key,account,session):
        with self.store.db() as db:
            return db.execute("""SELECT o.*, a.at AS dispatched, b.broker_order_id
                FROM demo_orders o JOIN demo_order_audit a ON a.intent=o.id
                JOIN demo_broker_refs b ON b.intent=o.id AND b.account=o.account
                WHERE o.id=? AND o.account=? AND o.session=? AND o.state='filled'
                AND a.action='dispatching'""",(key,account,session)).fetchone()

    def latest_chart_fill(self,account):
        with self.store.db() as db:
            return db.execute("""SELECT o.*, a.at AS dispatched, b.broker_order_id
                FROM demo_orders o JOIN demo_order_audit a ON a.intent=o.id
                JOIN demo_broker_refs b ON b.intent=o.id AND b.account=o.account
                WHERE o.account=? AND o.state IN ('filled','filled_closed')
                AND o.body LIKE ? AND a.action='dispatching' ORDER BY o.created DESC LIMIT 1""",
                (account,'%"chart_market"%')).fetchone()

    def confirm_demo_close(self,key,account,uid,encrypted):
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            grant=db.execute("SELECT selected,encrypted,expires FROM grants WHERE uid=?",(uid,)).fetchone()
            if (not grant or (grant["selected"],grant["encrypted"])!=(account,encrypted)
                    or grant["expires"]<=time.time()):
                return False
            changed=db.execute("""UPDATE demo_orders SET state='filled_closed'
                WHERE id=? AND account=? AND state='filled'""",(key,account))
            if changed.rowcount!=1:
                return False
            self._audit(db,key,"broker_reconciled","filled_closed")
            return True

    def chart_items(self,account):
        with self.store.db() as db:
            rows=db.execute("""SELECT o.id,o.body,o.plan,b.broker_order_id FROM demo_orders o
                JOIN demo_broker_refs b ON b.intent=o.id AND b.account=o.account WHERE o.account=?
                AND o.state IN ('working','filled','verify_required','dispatching') AND (o.body LIKE ? OR o.body LIKE ?)
                ORDER BY o.created DESC LIMIT 12""",(account,'%"chart_entry"%','%"chart_market"%')).fetchall()
        return [(stored_intent(json.loads(row["body"]),Decimal(1)),json.loads(row["plan"]),
                 row["id"],row["broker_order_id"]) for row in rows]

    def get(self, key, account, session):
        with self.store.db() as db:
            return db.execute("SELECT * FROM demo_orders WHERE id=? AND account=? AND session=?",
                              (key,account,session)).fetchone()

    def claim(self, key, account, session):
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row=db.execute("SELECT * FROM demo_orders WHERE id=? AND account=? AND session=?",
                           (key,account,session)).fetchone()
            if not row:
                raise Blocked("This order review is not yours.")
            if row["state"]!="review":
                self._audit(db,key,"duplicate_suppressed",row["state"])
                return None
            if time.time()-row["created"]>90:
                db.execute("UPDATE demo_orders SET state='blocked' WHERE id=?",(key,))
                self._audit(db,key,"blocked","Review expired")
                return None
            if db.execute("SELECT 1 FROM demo_orders WHERE account=? AND state IN ('dispatching','verify_required','checking')",
                          (account,)).fetchone():
                raise Blocked(UNRESOLVED)
            db.execute("UPDATE demo_orders SET state='checking' WHERE id=?",(key,))
            self._audit(db,key,"checked","Risk and authorization are checked again before dispatch.")
            return row

    @staticmethod
    def _one_time_used(db, account):
        return db.execute("""SELECT 1 FROM demo_order_audit a
             JOIN demo_orders o ON o.id=a.intent
             WHERE o.account=? AND a.action='dispatching' LIMIT 1""",(account,)).fetchone() is not None

    def one_time_used(self, account):
        with self.store.db() as db:
            return self._one_time_used(db,account)

    def approve_successor_demo(self,authorization,account,predecessor,expires):
        if not ID.fullmatch(authorization) or not ID.fullmatch(predecessor) or not time.time()<expires<=time.time()+7200:
            return False
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            previous=db.execute("""SELECT o.state FROM demo_orders o
                JOIN demo_broker_refs b ON b.intent=o.id AND b.account=o.account
                WHERE o.id=? AND o.account=?""",(predecessor,account)).fetchone()
            latest=db.execute("""SELECT a.intent FROM demo_order_audit a
                JOIN demo_orders o ON o.id=a.intent WHERE a.action='dispatching' AND o.account=?
                ORDER BY a.seq DESC LIMIT 1""",(account,)).fetchone()
            if not previous or previous["state"]!="filled_closed" or not latest or latest["intent"]!=predecessor:
                return False
            added=db.execute("INSERT OR IGNORE INTO demo_test_approvals VALUES(?,?,?,?,NULL)",
                             (authorization,account,predecessor,expires))
            if added.rowcount!=1:
                return False
            self._audit(db,predecessor,"successor_demo_approved","Separate one-use approval for one protected BTC demo.")
            return True

    @staticmethod
    def _approval_available(db,authorization,account,expires):
        return db.execute("""SELECT 1 FROM demo_test_approvals g
             WHERE g.approval=? AND g.account=? AND g.expires=? AND g.expires>?
             AND g.used_by IS NULL AND g.predecessor=(
                 SELECT a.intent FROM demo_order_audit a
                 JOIN demo_orders o ON o.id=a.intent WHERE o.account=g.account AND a.action='dispatching'
                 ORDER BY a.seq DESC LIMIT 1)""",(authorization,account,expires,time.time())).fetchone() is not None

    def one_time_available(self,account,expires,authorization=""):
        with self.store.db() as db:
            return (self._approval_available(db,authorization,account,expires)
                    if authorization else time.time()<expires and not self._one_time_used(db,account))

    @staticmethod
    def _chart_test_available(db,account,approval):
        return db.execute("""SELECT 1 FROM hosted_chart_approval g
             WHERE g.account=? AND g.approval=? AND g.expires>? AND g.used_by IS NULL AND g.prior=(
               SELECT a.intent FROM demo_order_audit a JOIN demo_orders o ON o.id=a.intent
                WHERE o.account=g.account AND a.action='dispatching' ORDER BY a.seq DESC LIMIT 1)""",
             (account,approval,time.time())).fetchone() is not None

    def chart_test_available(self,account,approval):
        with self.store.db() as db:
            return self._chart_test_available(db,account,approval)

    def arm_chart_test(self,account,approval,expires,ticket,prior_broker_id,*,after_cancel=False,after_fill=False,entry_cap=0):
        if after_cancel and after_fill:
            raise ValueError("Choose one verified predecessor outcome")
        if not re.fullmatch(r"Sentinel_[0-9a-f]{32}",approval) or not time.time()<expires<=time.time()+7200:
            raise ValueError("Invalid chart test approval")
        if entry_cap not in (0,10) or (entry_cap and (not after_cancel or
                ticket!=("buy",Decimal("0.5"),Decimal(100),Decimal(150)))):
            raise ValueError("Invalid demo price cap")
        ticket_spec=json.dumps(ticket,default=str,separators=(",",":"))
        stored_spec=json.dumps((*ticket,"entry_cap",entry_cap),default=str,separators=(",",":")) if entry_cap else ticket_spec
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            prior=db.execute("""SELECT o.id,o.state,b.broker_order_id FROM demo_order_audit a
             JOIN demo_orders o ON o.id=a.intent JOIN demo_broker_refs b ON b.intent=o.id
             WHERE o.account=? AND a.action='dispatching' ORDER BY a.seq DESC LIMIT 1""",(account,)).fetchone()
            existing=db.execute("SELECT approval,expires,ticket,used_by FROM hosted_chart_approval WHERE account=?",
                                (account,)).fetchone()
            if existing and existing["approval"]==approval:
                if (existing["expires"],existing["ticket"])!=(expires,stored_spec):
                    raise ValueError("Cannot reset or alter the existing hosted chart approval")
                return
            if db.execute("SELECT 1 FROM demo_order_audit WHERE action='hosted_chart_test_authorized' AND detail=?",
                          (approval,)).fetchone():
                raise ValueError("A hosted chart approval cannot be reused")
            if after_cancel or after_fill:
                allowed=("cancelled_zero",) if after_cancel else ("filled","filled_closed")
                if (not existing or not prior or existing["used_by"]!=prior["id"]
                        or tuple(json.loads(existing["ticket"])[:len(ticket)])!=tuple(json.loads(ticket_spec)) or prior["state"] not in allowed
                        or prior["broker_order_id"]!=prior_broker_id
                        or not db.execute("""SELECT 1 FROM demo_order_audit
                              WHERE intent=? AND action='broker_reconciled' AND detail=?""",
                              (prior["id"],prior["state"])).fetchone()):
                    requirement=("broker-verified zero-fill cancellation" if after_cancel else "broker-verified fill")
                    raise ValueError(f"Requires the exact used approval and {requirement}")
                changed=db.execute("""UPDATE hosted_chart_approval SET approval=?,prior=?,expires=?,ticket=?,used_by=NULL
                                    WHERE account=? AND approval=? AND used_by=?""",
                                   (approval,prior["id"],expires,stored_spec,account,existing["approval"],prior["id"]))
                if changed.rowcount!=1:
                    raise ValueError("Hosted chart approval changed")
            else:
                if existing or not prior or prior["state"] not in ("filled","filled_closed") or prior["broker_order_id"]!=prior_broker_id:
                    raise ValueError("Requires the verified previous hosted demo fill and no chart approval")
                db.execute("INSERT INTO hosted_chart_approval VALUES(?,?,?,?,?,NULL)",
                           (account,approval,prior["id"],expires,ticket_spec))
            self._audit(db,prior["id"],"hosted_chart_test_authorized",approval)

    def chart_predecessor(self,account,approval):
        with self.store.db() as db:
            return db.execute("""SELECT o.*, a.at AS dispatched, b.broker_order_id
                FROM hosted_chart_approval g JOIN demo_orders o ON g.prior=o.id AND g.account=o.account
                JOIN demo_order_audit a ON a.intent=o.id AND a.action='dispatching'
                JOIN demo_broker_refs b ON b.intent=o.id AND b.account=o.account
                WHERE g.account=? AND g.approval=? AND g.used_by IS NULL""",(account,approval)).fetchone()

    def confirm_chart_predecessor_closed(self,key,account,uid,encrypted,approval):
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            grant=db.execute("SELECT selected,encrypted,expires FROM grants WHERE uid=?",(uid,)).fetchone()
            if (not grant or (grant["selected"],grant["encrypted"])!=(account,encrypted)
                    or grant["expires"]<=time.time()):
                return False
            changed=db.execute("""UPDATE demo_orders SET state='filled_closed' WHERE id=? AND account=?
                AND state='filled' AND EXISTS (SELECT 1 FROM hosted_chart_approval
                WHERE account=? AND approval=? AND prior=? AND used_by IS NULL)""",
                (key,account,account,approval,key))
            if changed.rowcount!=1:
                return False
            self._audit(db,key,"broker_reconciled","filled_closed")
            return True

    def live_enabled(self, account, session):
        with self.store.db() as db:
            return self._live_enabled(db,account,session)

    @staticmethod
    def _live_enabled(db,account,session):
        return db.execute("SELECT 1 FROM live_owner_gate WHERE account=? AND session=? AND until>?",
                          (account,session,time.time())).fetchone() is not None

    def set_live_enabled(self,account,session,enabled):
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if enabled:
                db.execute("INSERT OR REPLACE INTO live_owner_gate VALUES (?,?,?)",(account,session,time.time()+3600))
            else:
                db.execute("DELETE FROM live_owner_gate WHERE account=?",(account,))
            self._audit(db,"live_gate","live_acknowledged" if enabled else "live_paused")

    def fence(self,key,account,uid,encrypted,*,once_until=0,authorization="",hosted_approval="",live_session=None,chart_approval="",verify_predecessor_close=False):
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row=db.execute("SELECT selected,encrypted,expires FROM grants WHERE uid=?",(uid,)).fetchone()
            if (not row or row["selected"]!=account or row["encrypted"]!=encrypted or row["expires"]<=time.time()):
                raise Blocked("Demo consent changed. No order was sent.")
            if live_session is not None and (not self._live_enabled(db,account,live_session)
                                             or self._one_time_used(db,account)):
                raise Blocked("Live trading is paused or the first-order allowance has been used.")
            if chart_approval:
                if not self._chart_test_available(db,account,chart_approval):
                    raise Blocked("The hosted chart test is already used or expired.")
                if verify_predecessor_close and not db.execute("""SELECT 1
                        FROM hosted_chart_approval g JOIN demo_orders o ON g.prior=o.id AND g.account=o.account
                        WHERE g.account=? AND g.approval=? AND o.state='filled_closed'""",
                        (account,chart_approval)).fetchone():
                    raise Blocked("The prior demo has not been verified closed. No order was sent.")
                db.execute("UPDATE hosted_chart_approval SET used_by=? WHERE account=? AND approval=?",
                           (key,account,chart_approval))
                self._audit(db,key,"hosted_chart_strategy_exception",chart_approval)
            elif authorization:
                if not self._approval_available(db,authorization,account,once_until):
                    raise Blocked("The one-time BTCUSD demo clearance is expired or already used.")
                db.execute("UPDATE demo_test_approvals SET used_by=? WHERE approval=? AND account=?",
                           (key,authorization,account))
            elif once_until and (time.time()>=once_until or self._one_time_used(db,account)):
                raise Blocked("The one-time BTCUSD demo clearance is expired or already used.")
            result=db.execute("UPDATE demo_orders SET state='dispatching' WHERE id=? AND state='checking'",(key,))
            if result.rowcount!=1:
                raise Blocked("This order has already been processed.")
            if hosted_approval:
                self._audit(db,key,"hosted_strategy_test_approval",hosted_approval)
            self._audit(db,key,"dispatching","Request identity reserved before writing to the broker.")

    def finish(self,key,desired):
        assert desired in DONE
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row=db.execute("SELECT state FROM demo_orders WHERE id=?",(key,)).fetchone()
            prior=row["state"]
            if prior not in ("checking","dispatching"):
                return prior
            outcome=desired if (prior=="dispatching" or desired=="blocked") else "blocked"
            if prior=="dispatching" and desired=="blocked":
                outcome="verify_required"
            db.execute("UPDATE demo_orders SET state=? WHERE id=?",(outcome,key))
            self._audit(db,key,outcome)
            return outcome


def install_orders(app,cfg,link_store,identity,mutate,view_html,headers,*,allow_send=None,hosted_once_until=0,automatic_confirmation=False,verify_predecessor_close=False):
    if not cfg.pilot_account:
        return
    state=OrderStore(link_store)
    broker=DemoBroker(cfg,state)
    serial=asyncio.Lock()
    previous=0.0
    chart_previous=0.0
    chart_close_previous=0.0
    form_headers={**headers,"Referrer-Policy":"same-origin"}
    hosted_smoke=bool(getattr(cfg,"hosted_smoke_until",0))
    chart_approval=cfg.hosted_chart_approval
    account=str(cfg.pilot_account)
    live = bool(cfg.live_execution)
    automatic_confirmation = bool(automatic_confirmation and not live)
    automatic_pending = set()  # Single-process preview; the dispatch fence itself is durable.
    orders_path = LIVE_ORDERS if live else ORDERS
    connection_path = "/broker-connections/ctrader/live-trading" if live else "/broker-connections/ctrader"
    label = "live" if live else "demo"
    title = label.title()

    def send_available(session=""):
        if cfg.chart_review_only:
            return False
        if chart_approval:
            return bool(allow_send() and state.chart_test_available(account,chart_approval))
        if live:
            return bool(allow_send() and state.live_enabled(account,session) and not state.one_time_used(account))
        return allow_send is None or (allow_send() and (cfg.production or state.one_time_available(account,hosted_once_until)))

    def owner(req,post=False):
        uid,session=(mutate if post else identity)(req)
        if uid!=cfg.pilot_user:
            raise HTTPException(404,headers=headers)
        return uid,session

    def render(body, status=200, *, refresh=False):
        banner=('<p>One-time BTCUSD fill test: strategy checks are skipped. Broker and risk protections stay on.</p>'
                if cfg.btc_fill_smoke or hosted_smoke else "")
        if chart_approval:
            kind="market" if cfg.hosted_chart_market else "limit"
            banner = f"<p>One approved BTCUSD demo {kind} test only. Broker and loss protections stay on.</p>"
        elif cfg.chart_review_only:
            banner = "<p>Chart rehearsal only. Strategy gates are not evaluated for this review, and sending is disabled.</p>"
        elif live:
            banner = "<p>Real orders can lose money. This pilot permits at most one send.</p>"
        elif cfg.production:
            banner = ("<p>Demo only. All risk and ARIA checks apply.</p>" if send_available()
                      else "<p>Demo sending is paused. No orders can be placed.</p>")
        elif allow_send is not None:
            banner += (("<p>One hosted demo send authorised.</p>" if hosted_smoke else
                        "<p>One hosted demo send authorised. All risk and ARIA checks still apply.</p>")
                       if send_available() else "<p>Hosted demo sending is paused.</p>")
        back = '<p><a href="/">Back to workspace</a></p>' if cfg.production else '<p><a href="/workspace-preview">Back to workspace preview</a></p>'
        heading = "LIVE · REAL MONEY" if live else "DEMO ONLY · NO REAL MONEY"
        return HTMLResponse(view_html(f'<span class="pill">{heading}</span>'+banner+body+back),
                            status_code=status,headers={**form_headers,"Refresh":"2"} if refresh else form_headers)

    def error(msg):
        return render('<h1>Order not sent</h1><p>'+html.escape(msg)+'</p><a href="'+orders_path+'">Back to order review</a>',409)

    def go(key,*,refreshed=False,background=None):
        return RedirectResponse(orders_path+"?intent="+key+("&refreshed=1" if refreshed else ""),
                                303,headers=headers,background=background)

    async def fields(req, max_fields=4):
        if req.headers.get("content-type","").split(";")[0]!="application/x-www-form-urlencoded":
            raise Blocked("Use the preview order form.")
        chunks=[]
        remaining=1024
        async for chunk in req.stream():
            remaining-=len(chunk)
            if remaining<0:
                raise Blocked("Order input is too large.")
            chunks.append(chunk)
        try:
            p=parse_qs(b"".join(chunks).decode("ascii"),keep_blank_values=True,
                        strict_parsing=True,max_num_fields=max_fields,errors="strict")
        except (ValueError,UnicodeError):
            raise Blocked("Invalid order form.") from None
        if any(len(v)!=1 for v in p.values()):
            raise Blocked("Duplicate order input.")
        return {k:v[0] for k,v in p.items()}

    def access(uid):
        if (link_store.view(uid)["selected"]!=account):
            raise Blocked(f"Link the approved {label} account before reviewing an order.")
        grant=link_store.selection_grant(uid,account)
        if not grant:
            raise Blocked(f"Your {label} authorization expired. Reconnect first.")
        return grant

    def rate():
        nonlocal previous
        now=time.monotonic()
        if now-previous<2:
            raise Blocked("Wait briefly before another review or confirmation.")
        previous=now

    reconcile_button=(f'<form method="post" action="{orders_path}/reconcile">'
                      '<p><label>Broker order ID (optional lookup only) <input name="broker_hint" maxlength="22"></label></p>'
                      '<button name="check" value="1">Check broker result</button></form>')
    open_text=f"Broker confirmed a {label} fill with stop loss and take profit."
    closed_text=f"Broker confirmed the {label} fill and full close. Historical protection was not reverified."

    if live:
        @app.post(orders_path+"/acknowledge",include_in_schema=False)
        async def acknowledge(req:Request):
            uid,session=owner(req,True)
            try:
                if await fields(req)!={"ack":"real-money"}:
                    raise Blocked("Explicit real-money acknowledgment is required.")
                access(uid)
                state.set_live_enabled(account,session,True)
                return RedirectResponse(orders_path,303,headers=headers)
            except Blocked as exc:
                return error(str(exc))

        @app.post(orders_path+"/pause",include_in_schema=False)
        def pause(req:Request):
            owner(req,True)
            state.set_live_enabled(account,"",False)
            return RedirectResponse(orders_path,303,headers=headers)

    @app.get(orders_path,include_in_schema=False)
    def display(req:Request):
        uid,session=owner(req)
        gate = ""
        if live:
            grant=link_store.view(uid)
            selected=next((a for a in grant["accounts"] if a["id"]==account and grant["selected"]==account),None)
            masked=(html.escape(selected["name"])+" · •"+html.escape(selected["display"])) if selected else "Not linked"
            gate = f'<p>Live cTrader account: {masked}</p>'
            gate += (f'<form method="post" action="{orders_path}/pause"><button>Pause live trading</button></form>'
                     if state.live_enabled(account,session) else
                     f'<form method="post" action="{orders_path}/acknowledge"><p><label><input type="checkbox" '
                     'name="ack" value="real-money" required> I understand this is my real-money account.</label></p>'
                     '<button>Enable review for this session</button></form>')
            if not send_available(session):
                gate += "<p>Live sending is locked unless both the operator and this session permit it.</p>"
        key=req.query_params.get("intent","")
        row=state.get(key,account,session) if ID.fullmatch(key) else None
        if row:
            s=row["state"]
            if s=="review":
                plan=json.loads(row["plan"])
                direction=json.loads(row["body"])["direction"]
                confirmation = (f'<form method="post" action="{orders_path}/send"><input type="hidden" name="intent" value="{key}">'
                                f'<button>{"Send live order · Real money" if live else "Send one demo order"}</button></form>' if send_available(session) else "")
                price = ""
                stored = json.loads(row["body"])
                if stored.get("chart_market") is True:
                    price = (f'<p>Reviewed broker entry: {html.escape(plan.get("entry",""))}. '
                             'Market execution uses the broker quote. Stop and target distances are measured from the fill.</p>')
                    if "max_entry" in plan:
                        price+=f'<p>Maximum fill price: {html.escape(plan["max_entry"])}. The broker cancels rather than exceed this cap.</p>'
                    if "min_entry" in plan:
                        price+=f'<p>Minimum fill price: {html.escape(plan["min_entry"])}. The broker cancels rather than go below this price.</p>'
                    if req.query_params.get("refreshed")=="1":
                        price = '<p role="status">Price moved. Nothing was sent. Confirm this fresh quote if you still want to send.</p>'+price
                elif "chart_entry" in stored:
                    price = (f'<p>Limit entry {html.escape(stored["chart_entry"])} · SL {html.escape(stored["chart_stop"])} '
                             f'· TP {html.escape(stored["chart_target"])}. Working orders expire in five minutes.</p>')
                elif live:
                    indicative=Decimal(plan["entry"])
                    distance=Decimal(plan["relative_stop"])/100000
                    target=Decimal(plan["relative_target"])/100000
                    stop_at=indicative-distance if direction=="buy" else indicative+distance
                    target_at=indicative+target if direction=="buy" else indicative-target
                    price=f'<p>Indicative entry {indicative:f} · SL {stop_at:f} · TP {target_at:f}. Final prices may move before fill.</p>'
                return render(gate+f'<h1>Confirm {label} order</h1><p>{direction.upper()} {html.escape(cfg.pilot_symbol)} · '
                              f'{plan["volume"]/100:g} units · estimated risk reserve ${html.escape(plan["risk_usd"])}.</p>'
                              f'<p>Stop distance {plan["relative_stop"]/100000:g} · target distance '
                              f'{plan["relative_target"]/100000:g} in price units. The server checks price, risk and margin again.</p>'
                              f'{price}{confirmation}<a href="{orders_path}">Cancel</a>')
            if s=="filled" and cfg.production and not live:
                gate += (f'<form method="post" action="{orders_path}/check-close">'
                         f'<input type="hidden" name="intent" value="{key}">'
                         '<button>Check whether cTrader closed this position</button></form>')
            msgs={"filled":open_text,
                  "filled_closed":closed_text,
                  "working":"Broker accepted the protected limit order. It is working, not filled.",
                  "rejected":f"Broker rejected the {label} order.",
                  "cancelled_zero":"Broker cancelled the order. Zero filled; no position opened.",
                  "blocked":"The order was not sent. A fresh, eligible review is required.",
                  "checking":"An order is being checked. Do not submit again.",
                  "dispatching":"Broker result is pending. Check cTrader; do not retry.",
                  "verify_required":"Broker outcome needs verification. Check cTrader; new orders are blocked."}
            pending=s in ("dispatching","verify_required")
            auto=pending and key in automatic_pending
            message="Checking cTrader automatically. Do not submit again." if auto else msgs[s]
            return render(gate+f'<h1>{title} order status</h1><p role="status">{message}</p>'
                          +(reconcile_button if pending and not auto else "")
                          +f'<a href="{orders_path}">Back to review</a>',refresh=auto)
        if state.has_unresolved(account):
            pending=state.pending_dispatch(account)
            auto=bool(pending and pending["id"] in automatic_pending)
            return render(gate+f'<h1>{title} orders paused</h1><p role="status">'+
                          ("Checking cTrader automatically. Do not submit again." if auto else UNRESOLVED)+'</p>'
                          '<p>No open positions does not prove the order never filled.</p>'
                          +(reconcile_button if pending and not auto else "")
                          +f'<a href="{connection_path}">Broker connection</a>',200 if auto else 409,refresh=auto)
        recent=state.last_recovered(account)
        previous_result=(f'<p>Last recovered {label} order: {open_text if recent=="filled" else closed_text}</p>'
                         if recent in ("filled","filled_closed") else "")
        if recent=="cancelled_zero":
            previous_result='<p>Last reconciled order: broker cancelled, zero filled; no position opened.</p>'
        if chart_approval:
            if not send_available(session):
                return render(previous_result+'<h1>Demo chart test is paused</h1><p>The one-time approval was used or expired.</p>')
            ticket=cfg.hosted_chart_ticket
            if cfg.hosted_chart_market:
                direction,risk,sl,tp=ticket
                fields={"symbol":cfg.pilot_symbol,"kind":"market","direction":direction,
                        "risk":str(risk),"stop":str(sl),"target":str(tp)}
                desc=f'Fixed demo market {direction}. Stop distance {sl}; target distance {tp}.'
            else:
                direction,risk,entry,sl,tp=ticket
                fields={"symbol":cfg.pilot_symbol,"kind":"limit","direction":direction,
                        "risk":str(risk),"chart_entry":str(entry),"chart_stop":str(sl),"chart_target":str(tp)}
                desc=f'Fixed demo limit {direction}. Entry {entry}; stop {sl}; target {tp}.'
            inputs="".join(f'<input type="hidden" name="{k}" value="{html.escape(v,quote=True)}">'
                           for k,v in fields.items())
            return render('<h1>Review the approved BTCUSD demo ticket</h1><p>'+html.escape(desc)+'</p>'
                          f'<form method="post" action="{orders_path}/review-preset">'+inputs+
                          '<button>Review approved demo order</button></form>')
        if hosted_smoke and send_available():
            return render(previous_result+'<h1>Review the one-time BTCUSD test</h1>'
                '<p>Buy 0.01 BTC on Deriv Demo only. Stop distance $100; target distance $150. '
                'The server checks the broker quote, margin, and all loss limits.</p>'
                f'<form method="post" action="{orders_path}/review">'
                '<input type="hidden" name="direction" value="buy">'
                '<input type="hidden" name="stop" value="100">'
                '<input type="hidden" name="target" value="150">'
                '<input type="hidden" name="risk" value="0.5">'
                '<button>Review demo order</button></form>')
        if cfg.production_demo_market:
            return render(previous_result+'<h1>Review a BTCUSD demo market order</h1>'
                          '<p>Open the workspace and select cTrader Demo from the account chooser.</p>')
        return render(gate+previous_result+f'<h1>Review {label} order</h1><p>{html.escape(cfg.pilot_symbol)} only. Enter distances in price units. '
                      'The server calculates position size.</p>'
                      f'<form method="post" action="{orders_path}/review">'
                      '<label>Direction <select name="direction"><option value="buy">Buy</option><option value="sell">Sell</option></select></label>'
                      '<p><label>Stop distance <input name="stop" inputmode="decimal" required></label></p>'
                      '<p><label>Target distance <input name="target" inputmode="decimal" required></label></p>'
                      f'<p><label>Risk % (cap {cfg.risk_ceiling}) <input name="risk" inputmode="decimal" required></label></p>'
                      f'<button>Review {label} order</button></form><a href="{connection_path}">Broker connection</a>')

    if (cfg.chart_limit and cfg.hosted_preview) or cfg.production_demo_market:
        candle_cache={}
        candle_last=0.0

        @app.get(orders_path+"/chart-candles",include_in_schema=False)
        async def chart_candles(req:Request):
            nonlocal candle_last
            uid,_=owner(req)
            try:
                encrypted,token=access(uid)
                tf=req.query_params.get("tf","15m")
                cached=candle_cache.get(tf)
                now=time.monotonic()
                if cached and cached[0]==encrypted and now-cached[1]<15:
                    return JSONResponse({"candles":cached[2],"source":"cTrader demo"},headers=headers)
                if serial.locked() or now-candle_last<3:
                    return JSONResponse({"candles":[],"error":"Chart connection busy; try again."},
                                        status_code=429,headers=headers)
                candle_last=now
                async with serial:
                    rows=await broker.preview_candles(token,tf)
                candle_cache[tf]=(encrypted,now,rows)
                return JSONResponse({"candles":rows,"source":"cTrader demo"},headers=headers)
            except Blocked as exc:
                return JSONResponse({"candles":[],"error":str(exc)},status_code=409,headers=headers)
            except Exception:
                return JSONResponse({"candles":[],"error":"cTrader candles are unavailable."},
                                    status_code=503,headers=headers)

    if cfg.chart_limit or cfg.production_demo_market:
        @app.get(orders_path+"/chart-positions",include_in_schema=False)
        async def chart_positions(req:Request):
            nonlocal chart_previous,chart_close_previous
            uid,_=owner(req)
            try:
                encrypted,token=access(uid)
                items=state.chart_items(account)
                latest=state.latest_chart_fill(account) if cfg.production_demo_market else None
                if not items:
                    body={"orders":[]}
                    if latest and latest["state"]=="filled_closed":
                        body["lastCloseConfirmed"]=True
                    return JSONResponse(body,headers=headers)
                # Do not use the submit/review limiter for background reads.
                now=time.monotonic()
                if serial.locked() or now-chart_previous<4:
                    return JSONResponse({"orders":[],"error":"Broker chart check is busy."},
                                        status_code=429,headers=headers)
                chart_previous=now
                async with serial:
                    live_positions=await broker.chart_exposure(token,items)
                    closed=bool(latest and latest["state"]=="filled_closed")
                    if (latest and not closed and not live_positions and now-chart_close_previous>=30
                            and 0<=time.time()-latest["dispatched"]<7*86400-60):
                        chart_close_previous=now
                        intent=stored_intent(json.loads(latest["body"]),Decimal(1))
                        try:
                            result=await asyncio.wait_for(broker.reconcile(
                                token,intent,json.loads(latest["plan"]),latest["id"],latest["dispatched"],
                                trusted_id=latest["broker_order_id"]),timeout=AUTO_READ_TIMEOUT)
                        except Exception:
                            result=None  # No exposure is not proof of a close.
                        if result=="filled_closed":
                            closed=state.confirm_demo_close(latest["id"],account,uid,encrypted)
                body={"orders":live_positions}
                if cfg.production_demo_market:
                    body["lastCloseConfirmed"]=closed and not live_positions
                return JSONResponse(body,headers=headers)
            except Blocked as exc:
                return JSONResponse({"orders":[],"error":str(exc)},status_code=409,headers=headers)
            except Exception:
                return JSONResponse({"orders":[],"error":"Broker chart status is unavailable."},status_code=503,headers=headers)

        @app.post(orders_path+"/review-preset",include_in_schema=False)
        async def review_preset(req:Request):
            return await prepare_review(req, chart=True)

    @app.post(orders_path+"/review",include_in_schema=False)
    async def review(req:Request):
        return await prepare_review(req, chart=False)

    async def prepare_review(req, *, chart):
        uid,session=owner(req,True)
        key=secrets.token_hex(16)
        state.audit(key,"review_requested")
        async with serial:
            try:
                if (chart_approval or cfg.production_demo_market) and not chart:
                    raise Blocked("Use the workspace chart ticket for this demo order.")
                rate()
                if state.has_unresolved(account):
                    raise Blocked(UNRESOLVED)
                if live and not send_available(session):
                    raise Blocked("Unpause live trading and acknowledge risk before reviewing.")
                if chart:
                    ticket=await fields(req, 7)
                    if ticket.pop("symbol","") != cfg.pilot_symbol:
                        raise Blocked("The selected chart symbol does not match the approved broker symbol.")
                    if cfg.production_demo_market and ticket.get("kind")!="market":
                        raise Blocked("Pending limits are not enabled in this demo release.")
                    if ticket.get("kind")=="market" and (cfg.hosted_chart_market or cfg.production_demo_market):
                        intent=MarketChartIntent.parse(ticket,cfg.risk_ceiling)
                    else:
                        intent=ChartIntent.parse(ticket,cfg.risk_ceiling)
                else:
                    intent=Intent.parse(await fields(req),cfg.risk_ceiling)
                if chart_approval:
                    chart_smoke(cfg,intent,send_available(session))
                encrypted,token=access(uid)
                if chart_approval and verify_predecessor_close:
                    prior=state.chart_predecessor(account,chart_approval)
                    if not prior or prior["state"] not in ("filled","filled_closed"):
                        raise Blocked("The prior demo could not be verified closed.")
                    if prior["state"]=="filled":
                        earlier=stored_intent(json.loads(prior["body"]),Decimal(1))
                        result=await broker.reconcile(token,earlier,json.loads(prior["plan"]),prior["id"],
                                                      prior["dispatched"],trusted_id=prior["broker_order_id"])
                        if result!="filled_closed" or not state.confirm_chart_predecessor_closed(
                                prior["id"],account,uid,encrypted,chart_approval):
                            raise Blocked("The prior demo could not be verified closed.")
                plan=await broker.review(token,intent)
                state.review(account,session,key,intent,plan)
                return go(key)
            except Blocked as exc:
                state.audit(key,"blocked",str(exc))
                return error(str(exc))
            except Exception:
                state.audit(key,"blocked","Broker data could not be verified.")
                return error("Broker data could not be verified.")

    async def recover(row,uid,hint=None):
        encrypted,token=access(uid)
        # Read the originally dispatched ticket, even after a risk-cap change.
        intent=stored_intent(json.loads(row["body"]),Decimal(1))
        plan=json.loads(row["plan"])
        reason=[]
        if isinstance(intent,ChartIntent):
            positions=await broker.chart_exposure(token,[(intent,plan,row["id"],row["broker_order_id"])])
            result=positions[0]["state"] if len(positions)==1 else None
        else:
            result=await broker.reconcile(token,intent,plan,row["id"],row["dispatched"],reason.append,
                                          trusted_id=row["broker_order_id"],lookup_hint=hint)
        if state.confirm_recovered(row["id"],account,uid,encrypted,result):
            return result,None
        detail=reason[0] if reason else "No conclusive, currently authorized broker evidence."
        state.audit(row["id"],"reconcile_pending",detail)
        return None,detail

    async def automatic_recover(key,uid):
        async def once():
            async with serial:
                row=state.pending_dispatch(account)
                if row is None or row["id"]!=key:
                    return True
                result,_=await recover(row,uid)
                return result is not None

        try:
            for delay in AUTO_DELAYS:
                if delay:
                    await asyncio.sleep(delay)
                try:
                    if await asyncio.wait_for(once(),timeout=AUTO_READ_TIMEOUT):
                        return
                except Blocked:
                    state.audit(key,"automatic_reconcile_stopped","Access or broker verification is unavailable.")
                    return
                except Exception:
                    # Report a bounded read failure; never submit a second order
                    # or expose a raw broker error/token to the page or logs.
                    state.audit(key,"automatic_reconcile_pending","Broker history request failed or timed out.")
            state.audit(key,"automatic_reconcile_stopped","No conclusive broker evidence; manual verification remains available.")
        finally:
            automatic_pending.discard(key)

    if cfg.production and not live:
        @app.post(orders_path+"/check-close",include_in_schema=False)
        async def check_close(req:Request):
            uid,session=owner(req,True)
            async with serial:
                try:
                    rate()
                    form=await fields(req)
                    key=form.get("intent","")
                    if set(form)!={"intent"} or not ID.fullmatch(key):
                        raise Blocked("Select a confirmed demo order.")
                    row=state.filled_for_session(key,account,session)
                    if row is None:
                        raise Blocked("A broker-linked demo fill in this session is required.")
                    encrypted,token=access(uid)
                    intent=stored_intent(json.loads(row["body"]),Decimal(1))
                    result=await broker.reconcile(token,intent,json.loads(row["plan"]),key,row["dispatched"],
                                                  trusted_id=row["broker_order_id"])
                    if result!="filled_closed" or not state.confirm_demo_close(key,account,uid,encrypted):
                        return render("<h1>Full close not confirmed</h1><p>Check cTrader history. No order was sent.</p>"
                                      +f'<a href="{orders_path}?intent={key}">Back to demo status</a>',409)
                    return go(key)
                except Blocked as exc:
                    return error(str(exc))
                except Exception:
                    return error("Broker history is unavailable. No order was sent.")

    @app.post(orders_path+"/reconcile",include_in_schema=False)
    async def reconcile(req:Request):
        uid,_=owner(req,True)
        async with serial:
            try:
                rate()
                form=await fields(req)
                hint=form.pop("broker_hint","").strip().upper().removeprefix("OID")
                if form!={"check":"1"} or (hint and (not re.fullmatch(r"[0-9]{1,19}",hint) or not 0<int(hint)<2**63)):
                    raise Blocked("Use the broker result button and a valid broker order ID.")
                row=state.pending_dispatch(account)
                if row is None:
                    raise Blocked("There is no dispatched order awaiting verification.")
                result,detail=await recover(row,uid,int(hint) if hint else None)
                if not result:
                    raise Blocked(f"{detail} Do not retry the order.")
                msg=("Broker cancelled the order. Zero filled; no position opened. The original order will not be retried."
                     if result=="cancelled_zero" else "Broker confirmed a working protected limit order."
                     if result=="working" else open_text if result=="filled" else closed_text)
                return render(f'<h1>{title} order reconciled</h1><p>{msg}</p><a href="{orders_path}">Back to review</a>')
            except Blocked as exc:
                return render('<h1>Broker result not verified</h1><p>'+html.escape(str(exc))+'</p>'
                              +f'<a href="{orders_path}">Back to demo orders</a>',409)
            except Exception:
                return render('<h1>Broker result not verified</h1><p>Broker history is unavailable. Do not retry.</p>'
                              +f'<a href="{orders_path}">Back to demo orders</a>',409)

    @app.post(orders_path+"/send",include_in_schema=False)
    async def send(req:Request):
        uid,session=owner(req,True)
        try:
            form=await fields(req)
            if set(form)!={"intent"} or not ID.fullmatch(form["intent"]):
                raise Blocked("A valid reviewed order is required.")
            key=form["intent"]
        except Blocked as exc:
            state.audit("invalid","send_blocked")
            return error(str(exc))
        async with serial:
            try:
                state.audit(key,"send_requested")
                if automatic_confirmation:
                    current=state.get(key,account,session)
                    if current is not None and current["state"]!="review":
                        state.audit(key,"duplicate_suppressed","Returning the original ticket status.")
                        return go(key)
                if not send_available(session):
                    state.audit(key,"send_blocked","Hosted dispatch is paused.")
                    return error("Live dispatch is paused. No order was sent." if live else "Hosted demo dispatch is paused. No order was sent.")
                if not (row:=state.claim(key,account,session)):
                    return go(key)
                rate()
                encrypted,token=access(uid)
                intent=stored_intent(json.loads(row["body"]),cfg.risk_ceiling)
                if chart_approval:
                    chart_smoke(cfg,intent,send_available(session))
                if isinstance(intent,ChartIntent) and not cfg.chart_limit:
                    raise Blocked("Chart order sending is disabled.")
                plan=json.loads(row["plan"])
                def fence():
                    if live and owner(req,True)!=(uid,session):
                        raise Blocked("Live workspace session changed.")
                    if not send_available(session):
                        raise Blocked("Live dispatch is paused." if live else "Hosted demo dispatch is paused.")
                    if time.time()-row["created"]>90:
                        raise Blocked("Review expired before dispatch.")
                    state.fence(key,account,uid,encrypted,once_until=hosted_once_until or cfg.btc_demo_once_until,
                                authorization=cfg.btc_once_authorization,
                                hosted_approval=getattr(cfg,"hosted_smoke_approval",""),
                                live_session=session if live else None,chart_approval=chart_approval,
                                verify_predecessor_close=verify_predecessor_close)
                status=await broker.dispatch(token,intent,plan,key,fence,
                                             lambda broker_id: state.remember_broker_order(key,account,broker_id))
                state.finish(key,status)
            except PriceRefreshRequired as exc:
                current=state.get(key,account,session)
                if current and current["state"]=="checking":
                    state.finish(key,"blocked")
                    state.audit(key,"send_blocked","reviewed_price_moved_before_dispatch")
                    if (chart_approval or cfg.production_demo_market) and isinstance(intent,MarketChartIntent) and send_available(session):
                        fresh_key=secrets.token_hex(16)
                        state.review(account,session,fresh_key,intent,exc.plan)
                        state.audit(fresh_key,"refreshed_review","Fresh broker quote; explicit confirmation still required.")
                        return go(fresh_key,refreshed=True)
                return error(str(exc))
            except Blocked as exc:
                current=state.get(key,account,session)
                if current and current["state"] in ("checking","dispatching"):
                    state.finish(key,"blocked")
                state.audit(key,"send_blocked",str(exc))
                if not current or current["state"]!="dispatching":
                    return error(str(exc))
            except asyncio.CancelledError:
                state.finish(key,"verify_required")
                raise
            except Exception:
                current=state.get(key,account,session)
                if current and current["state"] in ("checking","dispatching"):
                    state.finish(key,"verify_required")
                else:
                    return error("The order status could not be confirmed. Check cTrader before retrying.")
            pending=state.pending_dispatch(account) if automatic_confirmation else None
            if pending is not None and pending["id"]==key and key not in automatic_pending:
                automatic_pending.add(key)
                return go(key,background=BackgroundTask(automatic_recover,key,uid))
            return go(key)
