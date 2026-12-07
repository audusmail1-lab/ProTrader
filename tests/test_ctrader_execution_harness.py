"""Offline cTrader wire + persistence regression tests; no network or real account."""
import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from decimal import Decimal as D
import tempfile
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet

from ctrader_demo_orders import OrderStore
from ctrader_demo_risk import Blocked, Intent
from ctrader_demo_wire import DemoBroker, Wire, history_outcome, verified_fill
from ctrader_link import Config, Store
from ctrader_proto import OpenApiCommonMessages_pb2 as c, OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m

ACCOUNT = 101
SYMBOL = 101
KEY = "a" * 32
REQ = p.ProtoOANewOrderReq(
    ctidTraderAccountId=ACCOUNT, symbolId=SYMBOL, orderType=m.MARKET_RANGE,
    tradeSide=m.BUY, volume=1, relativeStopLoss=10_000_000, relativeTakeProfit=15_000_000,
    clientOrderId=KEY, label=KEY,
)


def execution(kind, *, volume=1, executed=None, client=KEY):
    trade = m.ProtoOATradeData(symbolId=SYMBOL, volume=volume, tradeSide=m.BUY)
    order = m.ProtoOAOrder(orderId=9, tradeData=trade, orderType=m.MARKET_RANGE,
                          orderStatus=m.ORDER_STATUS_FILLED if kind == m.ORDER_FILLED else m.ORDER_STATUS_ACCEPTED,
                          clientOrderId=client)
    if executed is not None:
        order.executedVolume = executed
    event = p.ProtoOAExecutionEvent(ctidTraderAccountId=ACCOUNT, executionType=kind, order=order)
    if kind in (m.ORDER_FILLED, m.ORDER_PARTIAL_FILL):
        event.deal.CopyFrom(m.ProtoOADeal(dealId=11, orderId=9, positionId=12, volume=volume,
            filledVolume=volume, symbolId=SYMBOL, createTimestamp=1, executionTimestamp=2,
            tradeSide=m.BUY, dealStatus=m.FILLED))
        event.position.CopyFrom(m.ProtoOAPosition(positionId=12,tradeData=trade,
            positionStatus=m.POSITION_STATUS_OPEN,swap=0,price=46600,stopLoss=46500,takeProfit=46750))
    return event


class ScriptedWire(Wire):
    def __init__(self, events):
        super().__init__(None,None,ACCOUNT)
        self.events_iter = iter(events)
        self.writes = []

    async def send(self, data, request_id=None, before_write=None):
        if before_write:
            before_write()
        self.writes.append(data.clientOrderId)
        self.request_id=request_id

    async def frame(self):
        event = next(self.events_iter, None)
        if event is None:
            raise asyncio.IncompleteReadError(b"",4)
        if isinstance(event, Exception):
            raise event
        params={}
        if isinstance(event,tuple):
            event,echo=event
            params["clientMsgId"]=self.request_id if echo else "other-message"
        return c.ProtoMessage(payloadType=event.payloadType,payload=event.SerializeToString(),**params)


class WireHarness(unittest.IsolatedAsyncioTestCase):
    async def test_ack_and_unrelated_execution_do_not_count_as_fill(self):
        wire=ScriptedWire([execution(m.ORDER_ACCEPTED),execution(m.ORDER_FILLED,client="b"*32),
                           execution(m.ORDER_FILLED,executed=1)])
        self.assertEqual(await wire.submit(REQ),"filled")
        self.assertEqual(wire.writes,[KEY])

    async def test_saves_broker_id_on_ack_with_only_matching_request_envelope(self):
        unrelated=execution(m.ORDER_ACCEPTED,client="")
        unrelated.order.orderId=999
        ack=execution(m.ORDER_ACCEPTED,client="")
        conflicting=execution(m.ORDER_ACCEPTED,client="b"*32)
        conflicting.order.orderId=998
        wire=ScriptedWire([(unrelated,False),(conflicting,True),(ack,True),TimeoutError()])
        received=[]
        with self.assertRaises(TimeoutError):
            await wire.submit(REQ,remember_order=lambda order: received.append(order) or True)
        self.assertEqual(received,[9])
        self.assertEqual(wire.writes,[KEY])

    async def test_contradictory_broker_id_remains_unverified(self):
        altered=execution(m.ORDER_FILLED,executed=1)
        altered.order.orderId=10
        altered.deal.orderId=10
        wire=ScriptedWire([execution(m.ORDER_ACCEPTED),altered])
        self.assertEqual(await wire.submit(REQ,remember_order=lambda _id: True),"verify_required")

    async def test_rejection_cancel_and_partial_are_distinguished(self):
        scenarios=[
            ([execution(m.ORDER_REJECTED)],"rejected"),
            ([execution(m.ORDER_ACCEPTED),execution(m.ORDER_CANCELLED,executed=0)],"rejected"),
            ([execution(m.ORDER_REJECTED,executed=1)],"verify_required"),
            ([execution(m.ORDER_ACCEPTED),execution(m.ORDER_CANCELLED)],"verify_required"),
            ([execution(m.ORDER_PARTIAL_FILL)],"verify_required"),
        ]
        for frames,expected in scenarios:
            with self.subTest(expected=expected,kind=frames[-1].executionType):
                wire=ScriptedWire(frames)
                self.assertEqual(await wire.submit(REQ),expected)
                self.assertEqual(wire.writes,[KEY])

    async def test_missing_wrong_or_nonfinite_protection_never_counts_as_fill(self):
        for change in ("missing_stop","missing_target","wide_stop","wrong_side","nonfinite","closed"):
            with self.subTest(change=change):
                event=execution(m.ORDER_FILLED,executed=1)
                if change=="missing_stop": event.position.ClearField("stopLoss")
                elif change=="missing_target": event.position.ClearField("takeProfit")
                elif change=="wide_stop": event.position.stopLoss=46499.999
                elif change=="wrong_side": event.position.takeProfit=46450
                elif change=="nonfinite": event.position.stopLoss=float("nan")
                else: event.position.positionStatus=m.POSITION_STATUS_CLOSED
                self.assertEqual(await ScriptedWire([event]).submit(REQ),"verify_required")

    async def test_underfilled_or_inconsistent_volume_never_counts_as_full_fill(self):
        bigger=p.ProtoOANewOrderReq(); bigger.CopyFrom(REQ); bigger.volume=2
        for event in (execution(m.ORDER_FILLED,volume=1,executed=1),
                      execution(m.ORDER_FILLED,volume=2,executed=1)):
            self.assertEqual(verified_fill(event,bigger),"verify_required")


class HistoryHarness(unittest.IsolatedAsyncioTestCase):
    def evidence(self):
        filled=execution(m.ORDER_FILLED,executed=1)
        orders=p.ProtoOAOrderListRes(ctidTraderAccountId=ACCOUNT,hasMore=False,order=[filled.order])
        deals=p.ProtoOADealListRes(ctidTraderAccountId=ACCOUNT,hasMore=False,deal=[filled.deal])
        exposure=p.ProtoOAReconcileRes(ctidTraderAccountId=ACCOUNT,position=[filled.position])
        return orders,deals,exposure

    def test_open_fill_requires_exact_order_deal_position_and_protection(self):
        for damage in (None,"foreign_account","truncated","unmatched_order","ambiguous_order",
                       "missing_stop","missing_target","partial","flat","out_of_window","conflicting_label"):
            with self.subTest(damage=damage):
                orders,deals,exposure=self.evidence()
                if damage=="foreign_account": deals.ctidTraderAccountId+=1
                if damage=="truncated": deals.hasMore=True
                if damage=="unmatched_order": orders.order[0].clientOrderId="b"*32
                if damage=="conflicting_label": orders.order[0].tradeData.label="b"*32
                if damage=="ambiguous_order": orders.order.add().CopyFrom(orders.order[0])
                if damage=="missing_stop": exposure.position[0].ClearField("stopLoss")
                if damage=="missing_target": exposure.position[0].ClearField("takeProfit")
                if damage=="partial": deals.deal[0].filledVolume=0
                if damage=="flat": exposure.ClearField("position")
                if damage=="out_of_window": deals.deal[0].executionTimestamp=20
                self.assertEqual(history_outcome(orders,deals,exposure,REQ,1,10),
                                 "filled" if damage is None else None)

    def test_cancelled_ioc_only_reconciles_with_affirmative_zero_fill_evidence(self):
        for variant in (None,"explicit_zero","no_deal","partial","executed","expired","live_position",
                        "pending","foreign_label","scope","old_deal","other_deal","wrong_type"):
            with self.subTest(variant=variant):
                orders,deals,exposure=self.evidence()
                order=orders.order[0]; deal=deals.deal[0]
                order.orderStatus=m.ORDER_STATUS_CANCELLED
                order.positionId=deal.positionId
                order.ClearField("executedVolume")
                deal.dealStatus=m.INTERNALLY_REJECTED
                deal.filledVolume=0
                if variant!="live_position": exposure.ClearField("position")
                if variant=="explicit_zero": order.executedVolume=0
                if variant=="no_deal": deals.ClearField("deal")
                if variant=="partial": deal.filledVolume=1
                if variant=="executed": order.executedVolume=1
                if variant=="expired": order.orderStatus=m.ORDER_STATUS_EXPIRED
                if variant=="pending": exposure.order.add().CopyFrom(order)
                if variant=="foreign_label": deal.label="b"*32
                if variant=="scope": orders.ctidTraderAccountId+=1
                if variant=="old_deal": deal.executionTimestamp=0
                if variant=="other_deal":
                    another=deals.deal.add()
                    another.CopyFrom(deal)
                    another.orderId+=1
                if variant=="wrong_type": order.orderType=m.LIMIT
                self.assertEqual(history_outcome(orders,deals,exposure,REQ,1,10),
                                 "cancelled_zero" if variant in (None,"explicit_zero") else None)

    def test_capped_demo_fill_requires_a_broker_execution_price_within_cap(self):
        for price in (None,46599.99,46600,46600.001):
            with self.subTest(price=price):
                orders,deals,exposure=self.evidence()
                if price is not None:
                    deals.deal[0].executionPrice=price
                self.assertEqual(history_outcome(orders,deals,exposure,REQ,1,10,max_entry="46600"),
                                 "filled" if price is not None and price<=46600 else None)

    def test_label_on_open_position_can_recover_omitted_order_id_field(self):
        orders,deals,exposure=self.evidence()
        orders.order[0].ClearField("clientOrderId")
        exposure.position[0].tradeData.label=KEY
        self.assertEqual(history_outcome(orders,deals,exposure,REQ,1,10),"filled")
        orders.order[0].clientOrderId="b"*32
        self.assertIsNone(history_outcome(orders,deals,exposure,REQ,1,10))

    def test_float_serialization_noise_is_less_than_one_protocol_tick(self):
        orders,deals,exposure=self.evidence()
        exposure.position[0].stopLoss=46499.99999999998
        self.assertEqual(history_outcome(orders,deals,exposure,REQ,1,10),"filled")
        exposure.position[0].stopLoss=46499.99999
        self.assertIsNone(history_outcome(orders,deals,exposure,REQ,1,10))

    def test_closed_fill_requires_full_linked_exit_not_a_flat_account(self):
        orders,deals,exposure=self.evidence()
        exposure.ClearField("position")
        self.assertIsNone(history_outcome(orders,deals,exposure,REQ,1,10))
        closing=deals.deal.add()
        closing.CopyFrom(deals.deal[0])
        closing.dealId,closing.orderId,closing.tradeSide,closing.executionTimestamp=13,10,m.SELL,3
        closing.closePositionDetail.CopyFrom(m.ProtoOAClosePositionDetail(
            entryPrice=46600,grossProfit=-100,swap=0,commission=0,balance=999900,closedVolume=1))
        self.assertEqual(history_outcome(orders,deals,exposure,REQ,1,10),"filled_closed")
        closing.closePositionDetail.closedVolume=0
        self.assertIsNone(history_outcome(orders,deals,exposure,REQ,1,10))

    async def test_durable_broker_id_uses_direct_lookup_without_client_reference(self):
        orders,deals,exposure=self.evidence()
        order=orders.order[0]
        order.ClearField("clientOrderId")
        deals.deal[0].executionTimestamp=7002
        wire=SimpleNamespace(account=ACCOUNT)
        replies=[
            p.ProtoOASymbolsListRes(ctidTraderAccountId=ACCOUNT,
                symbol=[m.ProtoOALightSymbol(symbolId=SYMBOL,symbolName="BTCUSD")]),
            deals,exposure,p.ProtoOAOrderDetailsRes(ctidTraderAccountId=ACCOUNT,order=order,deal=[deals.deal[0]]),
        ]
        async def request(req,res):
            reply=replies.pop(0)
            self.assertIsInstance(reply,res)
            if isinstance(req,p.ProtoOAOrderDetailsReq):
                self.assertEqual(req.orderId,order.orderId)
            return reply
        wire.request=request
        @asynccontextmanager
        async def session(_token):
            yield wire
        broker=DemoBroker(SimpleNamespace(pilot_symbol="BTCUSD"),None)
        broker.session=session
        with patch("ctrader_demo_wire.deadline_ms",return_value=9000):
            result=await broker.reconcile("fixture",Intent("buy",D(100),D(150),D(".5")),
                {"volume":1,"relative_stop":10000000,"relative_target":15000000},KEY,7,trusted_id=9)
        self.assertEqual(result,"filled")
        self.assertFalse(replies)

    async def test_history_recovery_fetches_details_without_trusting_timing_alone(self):
        for exact_id in (True,False):
            with self.subTest(exact_id=exact_id):
                orders,deals,exposure=self.evidence()
                order=m.ProtoOAOrder()
                order.CopyFrom(orders.order[0])
                if not exact_id:
                    order.ClearField("clientOrderId")
                orders.ClearField("order")
                deals.deal[0].executionTimestamp=7002
                replies=[
                    p.ProtoOASymbolsListRes(ctidTraderAccountId=ACCOUNT,
                        symbol=[m.ProtoOALightSymbol(symbolId=SYMBOL,symbolName="BTCUSD")]),
                    orders,deals,exposure,
                    p.ProtoOAOrderDetailsRes(ctidTraderAccountId=ACCOUNT,order=order,deal=[deals.deal[0]]),
                ]
                wire=SimpleNamespace(account=ACCOUNT)
                async def request(req,res):
                    reply=replies.pop(0)
                    self.assertIsInstance(reply,res)
                    if isinstance(req,p.ProtoOAOrderDetailsReq):
                        self.assertEqual(req.orderId,order.orderId)
                    return reply
                wire.request=request
                @asynccontextmanager
                async def session(_token):
                    yield wire
                broker=DemoBroker(SimpleNamespace(pilot_symbol="BTCUSD"),None)
                broker.session=session
                with patch("ctrader_demo_wire.deadline_ms",return_value=9000):
                    result=await broker.reconcile("fixture",Intent("buy",D(100),D(150),D(".5")),
                        {"volume":1,"relative_stop":10000000,"relative_target":15000000},KEY,7)
                self.assertEqual(result,"filled" if exact_id else None)
                self.assertFalse(replies)

    async def test_recovery_sends_only_four_read_requests(self):
        orders,deals,exposure=self.evidence()
        dealt_at=7002
        deals.deal[0].executionTimestamp=dealt_at
        wire=SimpleNamespace(account=ACCOUNT)
        replies=[
            p.ProtoOASymbolsListRes(ctidTraderAccountId=ACCOUNT,
                symbol=[m.ProtoOALightSymbol(symbolId=SYMBOL,symbolName="BTCUSD")]),
            orders,deals,exposure,
        ]
        seen=[]
        async def request(req,res):
            seen.append(type(req))
            reply=replies.pop(0)
            self.assertIsInstance(reply,res)
            return reply
        wire.request=request
        @asynccontextmanager
        async def session(_token):
            yield wire
        broker=DemoBroker(SimpleNamespace(pilot_symbol="BTCUSD"),None)
        broker.session=session
        with patch("ctrader_demo_wire.deadline_ms",return_value=9000):
            result=await broker.reconcile("fixture",Intent("buy",D(100),D(150),D(".5")),
                {"volume":1,"relative_stop":10000000,"relative_target":15000000},KEY,7)
        self.assertEqual(result,"filled")
        self.assertEqual(seen,[p.ProtoOASymbolsListReq,p.ProtoOAOrderListReq,p.ProtoOADealListReq,p.ProtoOAReconcileReq])


class PersistenceHarness(unittest.IsolatedAsyncioTestCase):
    async def test_post_write_timeout_blocks_replay_after_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            cfg=Config("https://localhost:8443",directory+"/test.sqlite",Fernet.generate_key(),True)
            link=Store(cfg)
            self.assertIsNone(link.start("owner","session","state","attempt"))
            self.assertTrue(link.claim("owner","session","state","attempt"))
            self.assertTrue(link.finish("owner","state",{"access":"offline-fixture","expires_at":2**35},
                                        [{"id":str(ACCOUNT),"name":"Demo","display":"0101"}]))
            encrypted,_=link.selection_grant("owner",str(ACCOUNT))
            self.assertTrue(link.select("owner",str(ACCOUNT),encrypted))
            state=OrderStore(link)
            intent=Intent("buy",D(100),D(150),D(".5"))
            plan={"risk_usd":"2.20"}
            state.review(str(ACCOUNT),"session",KEY,intent,plan)
            self.assertIsNotNone(state.claim(KEY,str(ACCOUNT),"session"))
            wire=ScriptedWire([execution(m.ORDER_ACCEPTED), TimeoutError()])
            with self.assertRaises(TimeoutError):
                await wire.submit(REQ,lambda: state.fence(KEY,str(ACCOUNT),"owner",encrypted),
                                  lambda broker_id: state.remember_broker_order(KEY,str(ACCOUNT),broker_id))
            self.assertEqual(wire.writes,[KEY])
            # Simulate interruption before an exception handler can persist final status.
            reopened=OrderStore(Store(cfg))
            self.assertEqual(reopened.pending_dispatch(str(ACCOUNT))["broker_order_id"],9)
            self.assertFalse(reopened.remember_broker_order(KEY,str(ACCOUNT),10))
            self.assertIsNone(reopened.claim(KEY,str(ACCOUNT),"session"))
            # The broker filled and closed the position while the client was away.
            # Its open snapshot is indistinguishable from an order that never ran.
            filled=execution(m.ORDER_FILLED,executed=1)
            flat=p.ProtoOAReconcileRes(ctidTraderAccountId=ACCOUNT)
            orders=p.ProtoOAOrderListRes(ctidTraderAccountId=ACCOUNT,hasMore=False,order=[filled.order])
            closing=m.ProtoOADeal()
            closing.CopyFrom(filled.deal)
            closing.dealId,closing.orderId,closing.tradeSide,closing.executionTimestamp=13,10,m.SELL,3
            closing.closePositionDetail.CopyFrom(m.ProtoOAClosePositionDetail(
                entryPrice=46600,grossProfit=-100,swap=0,commission=0,balance=999900,closedVolume=1,
                moneyDigits=2))
            deals=p.ProtoOADealListRes(ctidTraderAccountId=ACCOUNT,hasMore=False,deal=[filled.deal,closing])
            self.assertTrue(all(record.IsInitialized() for record in (flat,orders,deals)))
            self.assertFalse(flat.position or flat.order)
            historical_order=next(o for o in orders.order if o.clientOrderId==KEY)
            opening=next(d for d in deals.deal if d.orderId==historical_order.orderId)
            self.assertTrue(any(d.positionId==opening.positionId and d.HasField("closePositionDetail")
                                for d in deals.deal))
            # No automatic clear: the pilot must keep the durable guard until
            # order/deal history reconciliation is implemented and verified.
            self.assertTrue(reopened.has_unresolved(str(ACCOUNT)))
            with self.assertRaisesRegex(Blocked,"not been reconciled"):
                reopened.review(str(ACCOUNT),"session","b"*32,intent,plan)
            self.assertEqual(reopened.finish(KEY,"verify_required"),"verify_required")
            self.assertIsNone(reopened.claim(KEY,str(ACCOUNT),"session"))
            with self.assertRaisesRegex(Blocked,"not been reconciled"):
                reopened.review(str(ACCOUNT),"session","c"*32,intent,plan)
            with link.db() as db:
                events=[row["action"] for row in db.execute("SELECT action FROM demo_order_audit ORDER BY seq")]
            self.assertEqual(events,["review","checked","dispatching","broker_id_saved","duplicate_suppressed",
                                     "verify_required","duplicate_suppressed"])


if __name__ == "__main__":
    unittest.main()
