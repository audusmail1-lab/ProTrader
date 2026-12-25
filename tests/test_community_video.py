"""
End-to-end tests for PROTrader Community Video Ideas:
  - Pure-stdlib Cloudflare R2 SigV4 presigned PUT/GET URL generation
  - Local disk upload fallback, magic-byte validation, byte-cap 413 enforcement
  - Full HTTP Range (206 Partial Content) streaming on /v/{id}.{ext}
  - Community post attachment, feed/detail hydration, and /i/{id} <video> rendering
"""
from __future__ import annotations

import datetime
import struct
import zlib

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from community_api import create_routers
from community_store import (
    CommunityStore,
    LocalDiskSnapshotStorage,
    LocalDiskVideoStorage,
    R2VideoStorage,
    _presign_r2_url,
    detect_video_format,
)

# Minimal valid WebM EBML header + filler bytes
WEBM_HEADER = b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81\x01" + b"\x00" * 128
# Minimal valid MP4 ftyp box
MP4_HEADER = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2" + b"\x00" * 128

USERS = {
    "teacher": {"id": 1, "name": "Joel Instructor", "email": "joel@protraderacademy.company", "role": "teacher", "status": "accepted", "verified": 1},
    "alice": {"id": 2, "name": "Alice Trader", "email": "alice@example.com", "role": "student", "status": "accepted", "verified": 1},
}


@pytest.fixture()
def vctx(tmp_path):
    vid_store = LocalDiskVideoStorage(str(tmp_path / "videos"))
    vid_store.max_bytes = 4096  # Small cap to test 413 enforcement cleanly
    store = CommunityStore(
        db_path=str(tmp_path / "community.db"),
        storage=LocalDiskSnapshotStorage(str(tmp_path / "snaps")),
        video_storage=vid_store,
    )
    app = FastAPI()

    def user_from_request(request: Request):
        tok = request.headers.get("X-Test-User")
        return USERS.get(tok) if tok else None

    api_router, share_router = create_routers(store, user_from_request)
    app.include_router(api_router)
    app.include_router(share_router)
    return TestClient(app), store


def _accept_rules(client: TestClient, user: str = "alice"):
    r = client.post("/api/community/rules/accept", headers={"X-Test-User": user})
    assert r.status_code == 200, r.text


def test_detect_video_format():
    assert detect_video_format(WEBM_HEADER) == ("video/webm", ".webm")
    assert detect_video_format(MP4_HEADER) == ("video/mp4", ".mp4")
    assert detect_video_format(b"not a video file at all") is None
    assert detect_video_format(b"short") is None


def test_r2_sigv4_presign_put_and_get():
    now_dt = datetime.datetime(2026, 12, 25, 16, 0, 0, tzinfo=datetime.timezone.utc)
    put_url, put_hdrs = _presign_r2_url(
        method="PUT",
        account_id="411c2f19fbbba0fb44f83e6208b545ac",
        bucket="protrader-videos",
        access_key="AKTEST123",
        secret_key="SECRET456",
        key="2026/12/abc123456789.webm",
        expires=900,
        content_type="video/webm",
        now_dt=now_dt,
    )
    assert put_url.startswith("https://411c2f19fbbba0fb44f83e6208b545ac.r2.cloudflarestorage.com/protrader-videos/2026/12/abc123456789.webm?")
    assert "X-Amz-Algorithm=AWS4-HMAC-SHA256" in put_url
    assert "X-Amz-SignedHeaders=content-type%3Bhost" in put_url
    assert "X-Amz-Signature=" in put_url
    assert put_hdrs == {"Content-Type": "video/webm"}

    r2 = R2VideoStorage(
        account_id="411c2f19fbbba0fb44f83e6208b545ac",
        bucket="protrader-videos",
        access_key_id="AKTEST123",
        secret_access_key="SECRET456",
        public_url="https://media.protraderacademy.company",
    )
    assert r2.playback_url("2026/12/abc123456789.webm") == "https://media.protraderacademy.company/2026/12/abc123456789.webm"


def test_local_upload_validation_range_and_post_hydration(vctx):
    client, _ = vctx
    cfg = client.get("/api/community/videos/config").json()
    assert cfg["max_duration_sec"] == 300
    assert cfg["storage_backend"] == "local"
    assert cfg["r2_configured"] is False

    _accept_rules(client, "alice")

    # 1. Invalid magic bytes -> 400
    bad_init = client.post(
        "/api/community/videos/upload-init",
        headers={"X-Test-User": "alice"},
        json={"mime_type": "video/webm", "duration_sec": 45, "layout_mode": "corner", "privacy_shield": True},
    )
    assert bad_init.status_code == 201
    bad_vid = bad_init.json()["video"]["id"]
    bad_up = client.put(
        f"/api/community/videos/{bad_vid}/upload",
        headers={"X-Test-User": "alice", "Content-Type": "video/webm"},
        content=b"this is definitely not a valid video container",
    )
    assert bad_up.status_code == 400

    # 2. Exceeds byte cap -> 413
    big_init = client.post(
        "/api/community/videos/upload-init",
        headers={"X-Test-User": "alice"},
        json={"mime_type": "video/webm", "duration_sec": 30},
    )
    big_vid = big_init.json()["video"]["id"]
    big_up = client.put(
        f"/api/community/videos/{big_vid}/upload",
        headers={"X-Test-User": "alice", "Content-Type": "video/webm"},
        content=WEBM_HEADER + b"x" * 5000,
    )
    assert big_up.status_code == 413

    # 3. Valid WebM upload -> 200 ready
    init_r = client.post(
        "/api/community/videos/upload-init",
        headers={"X-Test-User": "alice"},
        json={
            "mime_type": "video/webm",
            "duration_sec": 120.5,
            "trim_start_sec": 5.0,
            "trim_end_sec": 110.0,
            "layout_mode": "side",
            "privacy_shield": True,
            "symbol": "XAU/USD",
            "timeframe": "1h",
        },
    )
    assert init_r.status_code == 201, init_r.text
    vid_id = init_r.json()["video"]["id"]
    assert init_r.json()["upload_mode"] == "local"

    up_r = client.put(
        f"/api/community/videos/{vid_id}/upload",
        headers={"X-Test-User": "alice", "Content-Type": "video/webm"},
        content=WEBM_HEADER,
    )
    assert up_r.status_code == 200, up_r.text
    vid = up_r.json()["video"]
    assert vid["status"] == "ready"
    assert vid["mime_type"] == "video/webm"
    assert vid["byte_size"] == len(WEBM_HEADER)

    # 4. Stream full 200 & HTTP Range 206 Partial Content
    full = client.get(vid["video_url"])
    assert full.status_code == 200
    assert full.headers.get("accept-ranges") == "bytes"
    assert full.content == WEBM_HEADER

    part = client.get(vid["video_url"], headers={"Range": "bytes=0-15"})
    assert part.status_code == 206
    assert part.headers["content-range"] == f"bytes 0-15/{len(WEBM_HEADER)}"
    assert part.content == WEBM_HEADER[:16]

    # 4b. HEAD probe returns 200 (never 405)
    head_r = client.head(vid["video_url"])
    assert head_r.status_code == 200
    assert head_r.headers.get("accept-ranges") == "bytes"

    # 5. Attach video_id to Idea post (without separate snapshot_id)
    post_r = client.post(
        "/api/community/posts",
        headers={"X-Test-User": "alice"},
        json={
            "post_type": "idea",
            "title": "XAU/USD 1H Breakdown around POC 3623.75",
            "body": "Walking through the 1H structure, untouched Naked POC, and invalidation level step by step.",
            "symbol": "XAU/USD",
            "timeframe": "1h",
            "direction": "long",
            "video_id": vid_id,
            "disclaimer_accepted": True,
        },
    )
    assert post_r.status_code == 201, post_r.text
    post = post_r.json()["post"]
    assert post["video_id"] == vid_id
    assert post["video"]["video_url"] == vid["video_url"]
    assert post["video"]["layout_mode"] == "side"
    assert post["video"]["privacy_shield"] is True

    # 6. Public share page renders <video> player with trim fragment ONLY when genuinely trimmed
    html_r = client.get(f"/i/{post['id']}")
    assert html_r.status_code == 200
    assert '<video id="ptShareVideo" controls playsinline' in html_r.text
    assert f"{vid['video_url']}#t=5.0,110.0" in html_r.text

    # 7. Untrimmed video must NOT emit #t= (prevents Chrome fMP4 linear range-scan stall)
    u_init = client.post(
        "/api/community/videos/upload-init",
        headers={"X-Test-User": "alice"},
        json={"mime_type": "video/mp4", "duration_sec": 60.0, "trim_start_sec": 0.0, "trim_end_sec": 60.0},
    )
    u_vid_id = u_init.json()["video"]["id"]
    client.put(f"/api/community/videos/{u_vid_id}/upload", headers={"X-Test-User": "alice", "Content-Type": "video/mp4"}, content=MP4_HEADER)
    u_post = client.post(
        "/api/community/posts",
        headers={"X-Test-User": "alice"},
        json={
            "post_type": "idea",
            "title": "EUR/USD 15M Untrimmed Video Walkthrough",
            "body": "Testing clean untrimmed playback URL without media fragment hash.",
            "symbol": "EUR/USD",
            "timeframe": "15m",
            "direction": "short",
            "video_id": u_vid_id,
            "disclaimer_accepted": True,
        },
    )
    assert u_post.status_code == 201, u_post.text
    u_html = client.get(f"/i/{u_post.json()['post']['id']}")
    assert u_html.status_code == 200
    assert f"/v/{u_vid_id}.mp4" in u_html.text
    assert "#t=" not in u_html.text


def test_r2_stream_url_uses_public_domain(tmp_path):
    r2 = R2VideoStorage(
        account_id="411c2f19fbbba0fb44f83e6208b545ac",
        bucket="protrader-videos",
        access_key_id="AKTEST123",
        secret_access_key="SECRET456",
        public_url="https://pub-test.r2.dev",
    )
    store = CommunityStore(
        db_path=str(tmp_path / "r2.db"),
        storage=LocalDiskSnapshotStorage(str(tmp_path / "snaps")),
        video_storage=r2,
    )
    store.ensure_profile(USERS["alice"])
    vid, _ = store.create_pending_video(author_id=2, mime_type="video/mp4", duration_sec=45.0, trim_start_sec=0.0, trim_end_sec=45.0)
    ready = store.complete_video(vid["id"], 2, byte_size=1024)
    assert ready["video_url"] == f"/v/{vid['id']}.mp4"
    assert ready["stream_url"].startswith("https://pub-test.r2.dev/")
    assert ready["stream_url"].endswith(f"/{vid['id']}.mp4")
