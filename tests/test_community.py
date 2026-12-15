"""
Comprehensive end-to-end tests for PROTrader Chart-Native Community & Integrated Feature Feedback.
"""
from __future__ import annotations

import base64
import json
import os
import struct
import time
import zlib

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from community_api import create_routers
from community_store import CommunityStore, LocalDiskSnapshotStorage


def _make_png_bytes(width: int = 8, height: int = 8) -> bytes:
    """Create a minimal valid 8x8 RGBA PNG binary for snapshot tests."""
    raw = b"".join(b"\x00" + b"\x10\x80\xff\xff" * width for _ in range(height))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


PNG_B64 = "data:image/png;base64," + base64.b64encode(_make_png_bytes()).decode("ascii")

USERS = {
    "teacher": {"id": 1, "name": "Joel Instructor", "email": "joel@protraderacademy.company", "role": "teacher", "status": "accepted", "verified": 1},
    "alice": {"id": 2, "name": "Alice Trader", "email": "alice@example.com", "role": "student", "status": "accepted", "verified": 1},
    "bob": {"id": 3, "name": "Bob FX", "email": "bob@example.com", "role": "student", "status": "accepted", "verified": 1},
    "chidi": {"id": 4, "name": "Chidi Gold", "email": "chidi@example.com", "role": "student", "status": "accepted", "verified": 1},
}


@pytest.fixture()
def ctx(tmp_path):
    store = CommunityStore(
        db_path=str(tmp_path / "community.db"),
        storage=LocalDiskSnapshotStorage(str(tmp_path / "snapshots")),
    )

    def resolve_user(request: Request):
        key = request.headers.get("x-test-user", "").strip()
        return USERS.get(key)

    app = FastAPI()
    api_r, share_r = create_routers(store, resolve_user)
    app.include_router(api_r)
    app.include_router(share_r)
    client = TestClient(app)
    return client, store


def _h(user: str | None = None, ua: str = "TestBrowser/1.0") -> dict[str, str]:
    headers = {"sec-fetch-site": "same-origin", "user-agent": ua}
    if user:
        headers["x-test-user"] = user
    return headers


def _accept_rules(client: TestClient, *users: str) -> None:
    for u in users:
        r = client.post("/api/community/rules/accept", headers=_h(u))
        assert r.status_code == 200, r.text


def _upload_snap(client: TestClient, user: str, *, symbol: str = "XAU/USD", tf: str = "15m", drawings: int = 2, inds=None, vis: str = "public") -> dict:
    r = client.post(
        "/api/community/snapshots",
        headers=_h(user),
        json={
            "image_base64": PNG_B64,
            "symbol": symbol,
            "timeframe": tf,
            "theme": "light",
            "width": 1280,
            "height": 720,
            "stripped_account_info": True,
            "stripped_order_labels": True,
            "drawings_count": drawings,
            "indicators": inds if inds is not None else ["EMA", "BB"],
            "chart_timestamp": int(time.time()) - 60,
            "chart_price": 3700.25,
            "visibility": vis,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_guest_read_only_and_house_rules_gate(ctx):
    client, _ = ctx
    assert client.get("/api/community/health").json()["ok"] is True
    assert client.get("/api/community/me").json()["signed_in"] is False

    # Guest blocked from posting
    r = client.post("/api/community/posts", headers=_h(None), json={"post_type": "mind", "symbol": "XAU/USD", "body": "Watching London open"})
    assert r.status_code == 401

    # Verified student must accept House Rules before first post (428)
    r = client.post("/api/community/posts", headers=_h("alice"), json={"post_type": "mind", "symbol": "XAU/USD", "body": "Watching London open"})
    assert r.status_code == 428
    assert r.json()["detail"]["code"] == "house_rules_required"

    # Accept rules -> posting succeeds
    _accept_rules(client, "alice")
    r2 = client.post("/api/community/posts", headers=_h("alice"), json={"post_type": "mind", "symbol": "XAU/USD", "body": "Watching London open sweep on 15M"})
    assert r2.status_code == 201
    assert r2.json()["post"]["moderation_state"] == "published"


def test_snapshot_validation_og_share_and_privacy(ctx):
    client, _ = ctx
    # Reject non-image SVG/XSS upload
    bad = base64.b64encode(b"<svg><script>alert(1)</script></svg>").decode("ascii")
    r = client.post(
        "/api/community/snapshots",
        headers=_h("alice"),
        json={"image_base64": bad, "symbol": "EUR/USD", "timeframe": "1h"},
    )
    assert r.status_code == 400

    # Valid public snapshot -> OG share page & raw image accessible to guest
    snap = _upload_snap(client, "alice")
    page = client.get(snap["url"])
    assert page.status_code == 200
    assert "og:image" in page.text
    assert "summary_large_image" in page.text
    assert "Account &amp; order labels stripped" in page.text
    assert "Educational market analysis only" in page.text

    img = client.get(snap["image_url"])
    assert img.status_code == 200
    assert img.headers["content-type"] == "image/png"
    assert img.content.startswith(b"\x89PNG")

    # Private snapshot hidden from other users
    priv = _upload_snap(client, "alice", vis="private")
    assert client.get(priv["url"]).status_code == 404
    assert client.get(priv["url"], headers=_h("alice")).status_code == 200

    # Delete wipes from disk and returns 404
    assert client.delete(f"/api/community/snapshots/{snap['id']}", headers=_h("alice")).status_code == 200
    assert client.get(snap["image_url"]).status_code == 404

    # Full-workspace snapshot stores complete workspace_state (panes + markups) and exposes restore CTA
    ws_payload = {
        "version": 1,
        "layout": "4",
        "symbol": "frxXAUUSD",
        "sym_label": "XAU/USD",
        "timeframe": "15m",
        "panes": [
            {"idx": 0, "sym": "frxXAUUSD", "tf": "15m", "primary": True},
            {"idx": 1, "sym": "frxXAUUSD", "tf": "1h", "primary": False},
            {"idx": 2, "sym": "frxXAUUSD", "tf": "4h", "primary": False},
            {"idx": 3, "sym": "frxXAUUSD", "tf": "1d", "primary": False},
        ],
        "drawings_by_sym": {"frxXAUUSD": [{"id": "d1", "kind": "trendline"}, {"id": "d2", "kind": "rectangle"}]},
        "patterns": [{"id": "dbot:1:2", "name": "Double Bottom", "target": 3740.0, "stop": 3692.0, "rr": 2.1}],
        "markups_count": 3,
    }
    r_ws = client.post(
        "/api/community/snapshots",
        headers=_h("alice"),
        json={
            "image_base64": PNG_B64,
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "drawings_count": 3,
            "workspace_state": ws_payload,
        },
    )
    assert r_ws.status_code == 201, r_ws.text
    ws_snap = r_ws.json()
    assert ws_snap["has_workspace_state"] is True
    assert ws_snap["panes_count"] == 4
    assert ws_snap["markups_count"] == 3
    detail = client.get(f"/api/community/snapshots/{ws_snap['id']}").json()
    assert detail["workspace_state"]["layout"] == "4"
    assert len(detail["workspace_state"]["drawings_by_sym"]["frxXAUUSD"]) == 2
    share_ws = client.get(ws_snap["url"]).text
    assert "Full Workspace · 4 charts · 3 markups" in share_ws
    assert f"/app?snapshot={ws_snap['id']}" in share_ws


def test_idea_auto_checks_markers_updates_private_link_and_edit_lock(ctx):
    client, store = ctx
    _accept_rules(client, "alice", "bob")
    snap = _upload_snap(client, "alice", drawings=3)

    # Bob follows XAU/USD so he gets notified on Alice's published idea
    assert client.post("/api/community/follow", headers=_h("bob"), json={"target_type": "symbol", "target_key": "XAU/USD"}).status_code == 200

    # 1. ALL CAPS blocked
    r_caps = client.post(
        "/api/community/posts",
        headers=_h("alice"),
        json={
            "post_type": "idea",
            "title": "MASSIVE GOLD BREAKOUT RIGHT NOW BUY IMMEDIATELY",
            "body": "PRICE IS GOING TO THE MOON RIGHT NOW DO NOT MISS THIS HUGE BREAKOUT ON GOLD FIFTEEN MINUTE CHART",
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "direction": "long",
            "snapshot_id": snap["id"],
            "disclaimer_accepted": True,
        },
    )
    assert r_caps.status_code == 422

    # 2. Obfuscated Telegram / WhatsApp / promo link blocked
    r_link = client.post(
        "/api/community/posts",
        headers=_h("alice"),
        json={
            "post_type": "idea",
            "title": "XAU/USD London structure setup",
            "body": "Clean sweep of Asian lows with bullish displacement. Join my channel at t dot me/goldvip or call +2348012345678 for alerts.",
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "direction": "long",
            "snapshot_id": snap["id"],
            "disclaimer_accepted": True,
        },
    )
    assert r_link.status_code == 422

    # 3. Zero drawings & zero indicators short idea blocked
    naked_snap = _upload_snap(client, "alice", drawings=0, inds=[])
    r_naked = client.post(
        "/api/community/posts",
        headers=_h("alice"),
        json={
            "post_type": "idea",
            "title": "Gold looks bullish today",
            "body": "I think gold might go up after the New York open session today.",
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "direction": "long",
            "snapshot_id": naked_snap["id"],
            "disclaimer_accepted": True,
        },
    )
    assert r_naked.status_code == 422

    # 4. Valid high-craft idea publishes, creates public OG page, chart marker, and follower notification
    r_ok = client.post(
        "/api/community/posts",
        headers=_h("alice"),
        json={
            "post_type": "idea",
            "title": "XAU/USD 15M Asian Low Sweep & Reclaim <script>x</script>",
            "body": "Price swept the Asian session low at 3692 with bullish engulfing displacement back above EMA20. Invalidation sits cleanly below 3688.",
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "direction": "long",
            "category": "smc_liquidity",
            "snapshot_id": snap["id"],
            "disclaimer_accepted": True,
        },
    )
    assert r_ok.status_code == 201
    post = r_ok.json()["post"]
    assert post["moderation_state"] == "published"

    # Public share page escapes HTML/XSS and includes OG tags
    share = client.get(post["url"])
    assert share.status_code == 200
    assert "&lt;script&gt;x&lt;/script&gt;" in share.text
    assert "<script>x</script>" not in share.text

    # Chart markers endpoint returns the published idea
    markers = client.get("/api/community/chart-markers?symbol=XAU/USD&tf=15m").json()["markers"]
    assert len(markers) == 1 and markers[0]["id"] == post["id"]

    # Bob received follower notification
    bob_notifs = client.get("/api/community/notifications", headers=_h("bob")).json()
    assert bob_notifs["unread"] >= 1

    # Idea timeline update appends cleanly & notifies Bob
    upd_snap = _upload_snap(client, "alice")
    r_upd = client.post(
        f"/api/community/posts/{post['id']}/updates",
        headers=_h("alice"),
        json={"update_type": "target_hit", "body": "Price tagged the 3718 London high liquidity pool as mapped.", "snapshot_id": upd_snap["id"]},
    )
    assert r_upd.status_code == 201
    assert len(r_upd.json()["updates"]) == 1

    # 15-minute Idea edit lock: age post by 20m -> PATCH body rejected
    with store._db() as db:
        db.execute("UPDATE posts SET created_at = created_at - 1200 WHERE id=?", (post["id"],))
    r_late = client.patch(f"/api/community/posts/{post['id']}", headers=_h("alice"), json={"body": "Actually I meant short the whole time."})
    assert r_late.status_code == 400
    assert "15 minutes" in r_late.json()["detail"]

    # Private idea invisible to Bob without unlisted token, visible with token
    priv_snap = _upload_snap(client, "alice", vis="private")
    r_priv = client.post(
        "/api/community/posts",
        headers=_h("alice"),
        json={
            "post_type": "idea",
            "title": "Private journal study on EUR/USD",
            "body": "Testing London killzone pullback into daily order block with invalidation below prior swing low.",
            "symbol": "EUR/USD",
            "timeframe": "1h",
            "direction": "long",
            "snapshot_id": priv_snap["id"],
            "visibility": "private",
            "disclaimer_accepted": True,
        },
    )
    assert r_priv.status_code == 201
    p_priv = r_priv.json()["post"]
    assert client.get(f"/api/community/posts/{p_priv['id']}", headers=_h("bob")).status_code == 404
    token = p_priv["unlisted_url"].split("?t=", 1)[1]
    assert client.get(f"/api/community/posts/{p_priv['id']}?t={token}", headers=_h("bob")).status_code == 200
    priv_html = client.get(p_priv["unlisted_url"]).text
    assert "noindex,nofollow" in priv_html


def test_nigerian_sec_compliance_hold_and_admin_review(ctx):
    client, _ = ctx
    _accept_rules(client, "alice", "teacher")
    snap = _upload_snap(client, "alice")

    # Post promising returns -> auto-held in NG SEC Compliance Review Queue
    r = client.post(
        "/api/community/posts",
        headers=_h("alice"),
        json={
            "post_type": "idea",
            "title": "Gold setup with guaranteed profit every week",
            "body": "Follow this exact strategy to earn 30% weekly ROI and double your account with zero risk on XAU/USD.",
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "direction": "long",
            "snapshot_id": snap["id"],
            "disclaimer_accepted": True,
        },
    )
    assert r.status_code == 201
    held = r.json()["post"]
    assert held["moderation_state"] == "sec_hold"

    # Hidden from public & Popular feed
    assert client.get(f"/api/community/posts/{held['id']}").status_code == 404
    pop_ids = [x["id"] for x in client.get("/api/community/feed?tab=popular").json()["items"]]
    assert held["id"] not in pop_ids

    # Visible in Admin SEC Compliance queue
    q = client.get("/api/community/mod/queue", headers=_h("teacher")).json()
    assert any(item["post_id"] == held["id"] and item["jurisdiction"] == "NG_SEC" for item in q["sec_holds"])

    # Admin rejects non-compliant post -> hidden + audit logged + rep penalty
    dec = client.post(
        f"/api/community/mod/sec/{held['id']}/decide",
        headers=_h("teacher"),
        json={"decision": "rejected_noncompliant", "notes": "Violates NG SEC prohibition on guaranteed ROI claims."},
    )
    assert dec.status_code == 200
    assert dec.json()["decision"] == "rejected_noncompliant"


def test_integrated_feature_lifecycle_duplicate_merge_promote_and_ship(ctx):
    client, _ = ctx
    _accept_rules(client, "teacher", "alice", "bob", "chidi")
    snap = _upload_snap(client, "alice")

    # 1. Alice submits Feature 1 with auto-captured context snapshot
    r1 = client.post(
        "/api/community/posts",
        headers=_h("alice"),
        json={
            "post_type": "feature",
            "title": "Add keyboard shortcut to hide all chart drawings",
            "body": "When checking naked price action on 15M charts, I want a single keyboard shortcut like Alt+H to hide and restore all drawings.",
            "symbol": "XAU/USD",
            "timeframe": "15m",
            "snapshot_id": snap["id"],
            "context_snapshot": {"page": "chart_workspace", "tool": "trendline", "layout": "2h"},
        },
    )
    assert r1.status_code == 201
    f1 = r1.json()["post"]
    assert f1["post_type"] == "feature"
    assert f1["votes_count"] == 1  # author auto-upvote
    assert f1["feature"]["status"] == "new"
    assert f1["feature"]["context_snapshot"]["tool"] == "trendline"

    # 2. Live duplicate search finds Feature 1 ("Upvote instead")
    sim = client.get("/api/community/features/similar?q=keyboard+shortcut+hide+drawings").json()["items"]
    assert len(sim) >= 1 and sim[0]["id"] == f1["id"]

    # Bob votes on Feature 1 (total = 2: Alice + Bob)
    v_bob = client.post(f"/api/community/posts/{f1['id']}/vote", headers=_h("bob", ua="BobBrowser/1")).json()
    assert v_bob["voted"] is True and v_bob["votes_count"] == 2

    # 3. Chidi creates duplicate Feature 2 (auto-upvoted by Chidi); Bob ALSO votes on Feature 2 (overlap!)
    r2 = client.post(
        "/api/community/posts",
        headers=_h("chidi"),
        json={
            "post_type": "feature",
            "title": "Hotkey to hide drawings temporarily on chart",
            "body": "Please add a quick hotkey to toggle drawing visibility while inspecting candlesticks.",
        },
    )
    f2 = r2.json()["post"]
    assert client.post(f"/api/community/posts/{f2['id']}/vote", headers=_h("bob", ua="BobBrowser/1")).json()["votes_count"] == 2

    # 4. Admin merges Feature 2 -> Feature 1: Bob's overlapping vote is deduplicated, Chidi's unique vote moves -> exact total = 3!
    merged = client.post(
        f"/api/community/features/{f2['id']}/merge",
        headers=_h("teacher"),
        json={"target_id": f1["id"], "note": "Exact duplicate"},
    ).json()
    assert merged["votes_moved"] == 1
    assert merged["votes_deduped"] == 1
    assert merged["target_votes_count"] == 3

    # 5. Declining ('not_planned') without reason fails 400
    r_bad_decline = client.post(f"/api/community/features/{f1['id']}/status", headers=_h("teacher"), json={"status": "not_planned", "note": ""})
    assert r_bad_decline.status_code == 400

    # 6. Product Team official comment pins response and satisfies 7-day SLA
    c_off = client.post(
        f"/api/community/posts/{f1['id']}/comments",
        headers=_h("teacher"),
        json={"body": "Great idea — we are adding Alt+H in this week's release.", "is_official_reply": True},
    )
    assert c_off.status_code == 201
    f1_detail = client.get(f"/api/community/posts/{f1['id']}").json()
    assert f1_detail["feature"]["official_response"] is not None
    assert f1_detail["feature"]["first_builder_reply_at"] is not None

    # 7. Ship feature -> Changelog + "You asked, we built" card in Builders' Corner + "Shaped the product" badge & +50 rep for Alice + voter notifications!
    shipped = client.post(
        f"/api/community/features/{f1['id']}/ship",
        headers=_h("teacher"),
        json={"version_tag": "v106", "summary_md": "Press Alt+H anytime on the chart to toggle all drawings hidden or visible."},
    ).json()
    assert shipped["author_awarded_badge"] is True
    assert shipped["notified_count"] >= 3  # Alice, Bob, Chidi

    alice_prof = client.get("/api/community/profiles/alice_trader").json()
    assert alice_prof["shaped_product"] is True
    assert alice_prof["reputation_score"] >= 50

    builders_feed = client.get("/api/community/feed?tab=builders").json()["items"]
    assert any("You asked, we built" in item["title"] for item in builders_feed)

    # 8. Promote a student comment to a new Feature Request crediting the student
    c_bob = client.post(
        f"/api/community/posts/{f1['id']}/comments",
        headers=_h("bob"),
        json={"body": "Can we also add a double-click reset on the RSI sub-panel?"},
    ).json()
    prom = client.post(
        "/api/community/promote-to-feature",
        headers=_h("teacher"),
        json={"source_type": "comment", "source_id": c_bob["id"], "title": "Double-click to reset RSI sub-panel scale"},
    )
    assert prom.status_code == 201
    assert prom.json()["author"]["user_id"] == USERS["bob"]["id"]
    assert prom.json()["promoted_from_type"] == "comment"

    # 9. Staff Builders' Dashboard, Exports & Metrics
    dash = client.get("/api/community/builders/dashboard?sort=weighted", headers=_h("teacher")).json()
    assert dash["summary"]["total"] >= 2
    csv_resp = client.get("/api/community/builders/export?fmt=csv", headers=_h("teacher"))
    assert csv_resp.status_code == 200 and "weighted_score" in csv_resp.text
    gh_resp = client.get("/api/community/builders/export?fmt=github", headers=_h("teacher"))
    assert gh_resp.status_code == 200 and "community-feature" in gh_resp.text
    met = client.get("/api/community/builders/metrics?days=30", headers=_h("teacher")).json()
    assert met["sla_7d_compliance_pct"] == 100.0


def test_moderation_roles_appeals_blocks_anti_gaming_and_kill_switch(ctx, monkeypatch):
    client, store = ctx
    _accept_rules(client, "teacher", "alice", "bob", "chidi")

    # Promote Bob to trusted student Moderator
    r_role = client.post("/api/community/mod/roles", headers=_h("teacher"), json={"user_id": 3, "community_role": "moderator"})
    assert r_role.status_code == 200 and r_role.json()["is_moderator"] is True

    # Moderator cannot suspend > 7 days (Admin only)
    r_long = client.post(
        "/api/community/mod/actions",
        headers=_h("bob"),
        json={"target_type": "user", "target_id": "4", "action": "suspend_social", "reason": "Spamming", "suspend_days": 30},
    )
    assert r_long.status_code == 403

    # Moderator can suspend <= 7 days -> Chidi blocked from posting -> files appeal -> Admin approves
    act = client.post(
        "/api/community/mod/actions",
        headers=_h("bob"),
        json={"target_type": "user", "target_id": "4", "action": "suspend_social", "reason": "Repeated spam", "suspend_days": 3},
    ).json()
    r_susp = client.post("/api/community/posts", headers=_h("chidi"), json={"post_type": "mind", "symbol": "XAU/USD", "body": "Hello again"})
    assert r_susp.status_code == 403

    assert client.post("/api/community/appeals", headers=_h("chidi"), json={"action_id": act["id"], "appeal_text": "My account was accidentally flagged; I understand the rules now."}).status_code == 201
    assert client.post(f"/api/community/mod/appeals/{act['id']}/decide", headers=_h("teacher"), json={"approved": True, "notes": "Lifted after review."}).status_code == 200
    assert client.post("/api/community/posts", headers=_h("chidi"), json={"post_type": "mind", "symbol": "XAU/USD", "body": "Back with respectful market analysis!"}).status_code == 201

    # Two-way block: Alice posts Mind, blocks Chidi (regular user) -> Chidi cannot see (404) or reply (403);
    # Blocking Bob (Moderator) still allows Bob to inspect for moderation (200) while blocking casual replies (403).
    m = client.post("/api/community/posts", headers=_h("alice"), json={"post_type": "mind", "symbol": "EUR/USD", "body": "Watching 1.0850 support closely."}).json()["post"]
    assert client.post("/api/community/block/4", headers=_h("alice")).json()["blocked"] is True
    assert client.post(f"/api/community/posts/{m['id']}/comments", headers=_h("chidi"), json={"body": "Disagree!"}).status_code == 403
    assert client.get(f"/api/community/posts/{m['id']}", headers=_h("chidi")).status_code == 404
    assert client.post("/api/community/block/3", headers=_h("alice")).json()["blocked"] is True
    assert client.post(f"/api/community/posts/{m['id']}/comments", headers=_h("bob"), json={"body": "Casual reply"}).status_code == 403
    assert client.get(f"/api/community/posts/{m['id']}", headers=_h("bob")).status_code == 200

    # Anti-gaming: multi-account same fingerprint voting on same feature
    feat = client.post("/api/community/posts", headers=_h("alice"), json={"post_type": "feature", "title": "Add custom Fib presets", "body": "Let traders save custom Fibonacci retracement level sets."}).json()["post"]
    # Both Bob and Chidi vote from identical UA/IP -> triggers multi_account signal
    client.post(f"/api/community/posts/{feat['id']}/vote", headers=_h("bob", ua="SameDevice/9.9"))
    client.post(f"/api/community/posts/{feat['id']}/vote", headers=_h("chidi", ua="SameDevice/9.9"))
    q = client.get("/api/community/mod/queue", headers=_h("teacher")).json()
    assert any(s["signal_type"] == "multi_account" for s in q["anti_gaming"])

    # Soft-deleting Alice preserves her 3-vote feature request under "Former Academy Member"
    store.soft_delete_user(2)
    preserved = client.get(f"/api/community/posts/{feat['id']}").json()
    assert preserved["author"]["display_name"] == "Former Academy Member"

    # Hard kill switch isolates Community cleanly (503) without crashing app
    monkeypatch.setenv("COMMUNITY_ENABLED", "0")
    assert client.get("/api/community/feed").status_code == 503
