"""
PROTrader Community — Isolated Storage Layer (SQLite WAL + FTS5 & SnapshotStorage).

Design invariants:
  1. Completely separate SQLite database (/var/data/community.db) and snapshot
     directory (/var/data/snapshots) so trading DBs (accounts.db, sentinel.db,
     aria_ai.db) are never locked or touched by social traffic.
  2. Unified `posts` table (`post_type IN ('idea','mind','feature','builder_update','poll')`)
     extended 1:1 by `feature_meta` for integrated Feature Feedback.
  3. SnapshotStorage interface allows swapping Render /var/data disk to
     Cloudflare R2 / S3 with zero API or schema changes.
"""
from __future__ import annotations

import csv
import datetime
import hashlib
import hmac
import io
import json
import logging
import os
import re
import secrets
import shutil
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Optional
from urllib.parse import quote

from community_rules import (
    DIRECTIONS,
    FEATURE_STATUSES,
    HOUSE_RULES_VERSION,
    IDEA_CATEGORIES,
    MOD_ACTIONS,
    POST_TYPES,
    RATE_LIMITS,
    REP_POINTS,
    REPORT_REASONS,
    UPDATE_TYPES,
    VISIBILITIES,
    compute_hot_score,
    strip_links_for_bio,
)

log = logging.getLogger("community.store")

HERE = os.path.dirname(os.path.abspath(__file__))
MIN_DISK_FREE_MB = 200
MAX_SNAPSHOT_BYTES = 1_600_000  # ~1.5 MB
MAX_VIDEO_DURATION_SEC = 300    # 5:00 cap for Layer 1 Video Ideas
MAX_VIDEO_BYTES_R2 = 120 * 1024 * 1024
MAX_VIDEO_BYTES_LOCAL = 60 * 1024 * 1024
IDEA_EDIT_WINDOW_S = 15 * 60    # 15 minutes before thesis locks (use Idea Updates after)
SLA_WINDOW_S = 7 * 86400        # 7-day response SLA for feature requests

_HANDLE_CLEAN_RE = re.compile(r"[^a-z0-9_]+")
_HANDLE_VALID_RE = re.compile(r"^[a-z0-9_]{3,24}$")
_SAFE_KEY_RE = re.compile(r"^[0-9]{4}/[0-9]{2}/[A-Za-z0-9_-]{8,24}\.(?:webp|png|jpg)$")
_SAFE_VIDEO_KEY_RE = re.compile(r"^[0-9]{4}/[0-9]{2}/[A-Za-z0-9_-]{8,24}\.(?:webm|mp4)$")
_FTS_TOKEN_RE = re.compile(r"[A-Za-z0-9_]{2,}")

# Image magic bytes
_IMAGE_MAGIC: dict[str, tuple[str, str]] = {
    "png": ("image/png", ".png"),
    "webp": ("image/webp", ".webp"),
    "jpg": ("image/jpeg", ".jpg"),
}


def detect_video_format(data: bytes) -> Optional[tuple[str, str]]:
    """Verify actual container magic bytes for WebM (EBML) or MP4/MOV (ftyp)."""
    if len(data) < 12:
        return None
    if data.startswith(b"\x1a\x45\xdf\xa3"):
        return ("video/webm", ".webm")
    if data[4:8] == b"ftyp":
        return ("video/mp4", ".mp4")
    return None


def _default_video_dir() -> str:
    env = os.getenv("COMMUNITY_VIDEO_DIR", "").strip()
    if env:
        return env
    if os.path.isdir("/var/data") and os.access("/var/data", os.W_OK):
        return "/var/data/community_videos"
    return os.path.join(HERE, "community_videos")


def _sigv4_sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _presign_r2_url(
    *,
    method: str,
    account_id: str,
    bucket: str,
    access_key: str,
    secret_key: str,
    key: str,
    expires: int = 900,
    content_type: Optional[str] = None,
    now_dt: Optional[datetime.datetime] = None,
) -> tuple[str, dict[str, str]]:
    """Pure-stdlib AWS SigV4 presigned URL generator for Cloudflare R2 S3 API."""
    host = f"{account_id}.r2.cloudflarestorage.com"
    region = "auto"
    service = "s3"
    dt = (now_dt or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
    amz_date = dt.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = dt.strftime("%Y%m%d")
    credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"
    clean_key = key.lstrip("/")
    canonical_uri = "/" + quote(bucket, safe="-_.~") + "/" + quote(clean_key, safe="/-_.~")

    headers_to_sign: dict[str, str] = {"host": host}
    req_headers: dict[str, str] = {}
    if content_type and method.upper() == "PUT":
        headers_to_sign["content-type"] = content_type
        req_headers["Content-Type"] = content_type
    sorted_hdr_keys = sorted(headers_to_sign.keys())
    canonical_headers = "".join(f"{k}:{headers_to_sign[k]}\n" for k in sorted_hdr_keys)
    signed_headers = ";".join(sorted_hdr_keys)

    q_params = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": f"{access_key}/{credential_scope}",
        "X-Amz-Date": amz_date,
        "X-Amz-Expires": str(max(60, min(604800, int(expires)))),
        "X-Amz-SignedHeaders": signed_headers,
    }
    canonical_qs = "&".join(
        f"{quote(k, safe='-_.~')}={quote(q_params[k], safe='-_.~')}"
        for k in sorted(q_params.keys())
    )
    canonical_req = "\n".join([
        method.upper(),
        canonical_uri,
        canonical_qs,
        canonical_headers,
        signed_headers,
        "UNSIGNED-PAYLOAD",
    ])
    string_to_sign = "\n".join([
        "AWS4-HMAC-SHA256",
        amz_date,
        credential_scope,
        hashlib.sha256(canonical_req.encode("utf-8")).hexdigest(),
    ])
    k_date = _sigv4_sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _sigv4_sign(k_date, region)
    k_service = _sigv4_sign(k_region, service)
    k_signing = _sigv4_sign(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    url = f"https://{host}{canonical_uri}?{canonical_qs}&X-Amz-Signature={signature}"
    return url, req_headers


class VideoStorage:
    backend: str = "local"
    max_bytes: int = MAX_VIDEO_BYTES_LOCAL
    direct_upload: bool = False

    def free_mb(self) -> float:
        raise NotImplementedError

    def local_path(self, key: str) -> Optional[str]:
        return None

    def presign_put(self, key: str, content_type: str, expires: int = 900) -> tuple[str, dict[str, str]]:
        raise NotImplementedError

    def playback_url(self, key: str, expires: int = 3600) -> Optional[str]:
        return None

    def delete(self, key: str) -> None:
        pass


class LocalDiskVideoStorage(VideoStorage):
    backend = "local"
    max_bytes = MAX_VIDEO_BYTES_LOCAL
    direct_upload = False

    def __init__(self, base_dir: str):
        self.base_dir = os.path.abspath(base_dir)
        os.makedirs(self.base_dir, exist_ok=True)

    def _safe_path(self, key: str) -> str:
        if not _SAFE_VIDEO_KEY_RE.fullmatch(key):
            raise ValueError("Invalid video storage key")
        full = os.path.abspath(os.path.join(self.base_dir, key))
        if not full.startswith(self.base_dir + os.sep):
            raise ValueError("Video path traversal rejected")
        return full

    def free_mb(self) -> float:
        os.makedirs(self.base_dir, exist_ok=True)
        usage = shutil.disk_usage(self.base_dir)
        return round(usage.free / (1024 * 1024), 1)

    def local_path(self, key: str) -> Optional[str]:
        try:
            p = self._safe_path(key)
        except ValueError:
            return None
        return p if os.path.isfile(p) else None

    def prepare_target_path(self, key: str) -> str:
        p = self._safe_path(key)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        return p

    def delete(self, key: str) -> None:
        try:
            p = self._safe_path(key)
            if os.path.exists(p):
                os.remove(p)
        except (ValueError, OSError):
            pass


class R2VideoStorage(VideoStorage):
    backend = "r2"
    max_bytes = MAX_VIDEO_BYTES_R2
    direct_upload = True

    def __init__(
        self,
        *,
        account_id: str,
        bucket: str,
        access_key_id: str,
        secret_access_key: str,
        public_url: str = "",
    ):
        self.account_id = account_id.strip()
        self.bucket = bucket.strip()
        self.access_key_id = access_key_id.strip()
        self.secret_access_key = secret_access_key.strip()
        self.public_url = public_url.strip().rstrip("/")

    def free_mb(self) -> float:
        return 999999.0

    def presign_put(self, key: str, content_type: str, expires: int = 900) -> tuple[str, dict[str, str]]:
        if not _SAFE_VIDEO_KEY_RE.fullmatch(key):
            raise ValueError("Invalid video storage key")
        return _presign_r2_url(
            method="PUT",
            account_id=self.account_id,
            bucket=self.bucket,
            access_key=self.access_key_id,
            secret_key=self.secret_access_key,
            key=key,
            expires=expires,
            content_type=content_type,
        )

    def playback_url(self, key: str, expires: int = 3600) -> Optional[str]:
        if not _SAFE_VIDEO_KEY_RE.fullmatch(key):
            return None
        if self.public_url:
            return f"{self.public_url}/{quote(key.lstrip('/'), safe='/-_.~')}"
        url, _ = _presign_r2_url(
            method="GET",
            account_id=self.account_id,
            bucket=self.bucket,
            access_key=self.access_key_id,
            secret_key=self.secret_access_key,
            key=key,
            expires=expires,
        )
        return url


def _default_video_storage() -> VideoStorage:
    acc = os.getenv("R2_ACCOUNT_ID", "").strip()
    bkt = os.getenv("R2_BUCKET", "").strip()
    ak = os.getenv("R2_ACCESS_KEY_ID", "").strip()
    sk = os.getenv("R2_SECRET_ACCESS_KEY", "").strip()
    pub = os.getenv("R2_PUBLIC_URL", "").strip()
    if acc and bkt and ak and sk:
        return R2VideoStorage(
            account_id=acc,
            bucket=bkt,
            access_key_id=ak,
            secret_access_key=sk,
            public_url=pub,
        )
    return LocalDiskVideoStorage(_default_video_dir())


def detect_image_format(data: bytes) -> Optional[tuple[str, str]]:
    """Verify real image binary headers (reject HTML/SVG/scripts)."""
    if len(data) < 12:
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return _IMAGE_MAGIC["png"]
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return _IMAGE_MAGIC["webp"]
    if data[:3] == b"\xff\xd8\xff":
        return _IMAGE_MAGIC["jpg"]
    return None


def _default_db_path() -> str:
    env = os.getenv("COMMUNITY_DB", "").strip()
    if env:
        return env
    if os.path.ismount("/var/data") and os.access("/var/data", os.W_OK):
        return "/var/data/community.db"
    return os.path.join(HERE, "community.db")


def _default_snapshot_dir() -> str:
    env = os.getenv("COMMUNITY_SNAPSHOT_DIR", "").strip()
    if env:
        return env
    if os.path.ismount("/var/data") and os.access("/var/data", os.W_OK):
        return "/var/data/snapshots"
    return os.path.join(HERE, "community_snapshots")


def _new_id(length: int = 10) -> str:
    alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    return "".join(secrets.choice(alphabet) for _ in range(length))


class SnapshotStorage:
    """Storage interface for chart snapshots (LocalDisk now, Cloudflare R2/S3 later)."""

    def put(self, key: str, data: bytes, mime_type: str) -> None:
        raise NotImplementedError

    def get(self, key: str) -> Optional[bytes]:
        raise NotImplementedError

    def delete(self, key: str) -> None:
        raise NotImplementedError

    def free_mb(self) -> float:
        return 99999.0


class LocalDiskSnapshotStorage(SnapshotStorage):
    """Atomic local disk storage on Render /var/data/snapshots."""

    def __init__(self, base_dir: str):
        self.base_dir = os.path.abspath(base_dir)
        os.makedirs(self.base_dir, exist_ok=True)

    def _safe_path(self, key: str) -> str:
        if not _SAFE_KEY_RE.fullmatch(key):
            raise ValueError("Invalid snapshot storage key")
        full = os.path.abspath(os.path.join(self.base_dir, key))
        if not full.startswith(self.base_dir + os.sep):
            raise ValueError("Path traversal blocked")
        return full

    def free_mb(self) -> float:
        try:
            usage = shutil.disk_usage(self.base_dir)
            return round(usage.free / (1024 * 1024), 1)
        except OSError:
            return 0.0

    def put(self, key: str, data: bytes, mime_type: str) -> None:
        if self.free_mb() < MIN_DISK_FREE_MB:
            raise OSError("Insufficient disk space for snapshot upload")
        path = self._safe_path(key)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.{secrets.token_hex(4)}.tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)

    def get(self, key: str) -> Optional[bytes]:
        try:
            path = self._safe_path(key)
        except ValueError:
            return None
        try:
            with open(path, "rb") as f:
                return f.read()
        except FileNotFoundError:
            return None

    def delete(self, key: str) -> None:
        try:
            path = self._safe_path(key)
            if os.path.exists(path):
                os.remove(path)
        except (ValueError, OSError):
            pass


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS community_profiles (
    user_id                 INTEGER PRIMARY KEY,
    handle                  TEXT NOT NULL UNIQUE,
    display_name            TEXT NOT NULL,
    avatar_url              TEXT NOT NULL DEFAULT '',
    bio                     TEXT NOT NULL DEFAULT '',
    community_role          TEXT NOT NULL DEFAULT 'user'
                            CHECK (community_role IN ('user', 'moderator', 'admin')),
    is_verified             INTEGER NOT NULL DEFAULT 0,
    is_product_team         INTEGER NOT NULL DEFAULT 0,
    shaped_product_count    INTEGER NOT NULL DEFAULT 0,
    reputation_score        INTEGER NOT NULL DEFAULT 0,
    tier_weight             REAL NOT NULL DEFAULT 1.0,
    volume_bucket           INTEGER NOT NULL DEFAULT 0,
    social_status           TEXT NOT NULL DEFAULT 'active'
                            CHECK (social_status IN ('active', 'muted', 'suspended', 'deleted')),
    suspended_until         INTEGER,
    house_rules_version     TEXT NOT NULL DEFAULT '',
    house_rules_accepted_at INTEGER,
    handle_changed_at       INTEGER,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS house_rules_acceptances (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES community_profiles(user_id),
    rules_version   TEXT NOT NULL,
    accepted_at     INTEGER NOT NULL,
    ip_hint         TEXT NOT NULL DEFAULT '',
    user_agent      TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS snapshots (
    id                      TEXT PRIMARY KEY,
    author_id               INTEGER NOT NULL REFERENCES community_profiles(user_id),
    symbol                  TEXT NOT NULL,
    timeframe               TEXT NOT NULL,
    theme                   TEXT NOT NULL DEFAULT 'dark',
    storage_key             TEXT NOT NULL,
    mime_type               TEXT NOT NULL DEFAULT 'image/webp',
    width                   INTEGER NOT NULL DEFAULT 0,
    height                  INTEGER NOT NULL DEFAULT 0,
    byte_size               INTEGER NOT NULL DEFAULT 0,
    sha256                  TEXT NOT NULL,
    stripped_account_info   INTEGER NOT NULL DEFAULT 1,
    stripped_order_labels   INTEGER NOT NULL DEFAULT 1,
    drawings_count          INTEGER NOT NULL DEFAULT 0,
    indicators_json         TEXT NOT NULL DEFAULT '[]',
    chart_timestamp         INTEGER NOT NULL DEFAULT 0,
    chart_price             REAL,
    workspace_state_json    TEXT NOT NULL DEFAULT '{}',
    visibility              TEXT NOT NULL DEFAULT 'public'
                            CHECK (visibility IN ('public', 'unlisted', 'private', 'deleted')),
    views_count             INTEGER NOT NULL DEFAULT 0,
    created_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_author ON snapshots(author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS videos (
    id                  TEXT PRIMARY KEY,
    author_id           INTEGER NOT NULL REFERENCES community_profiles(user_id),
    storage_backend     TEXT NOT NULL DEFAULT 'local'
                        CHECK (storage_backend IN ('local', 'r2')),
    storage_key         TEXT NOT NULL,
    mime_type           TEXT NOT NULL DEFAULT 'video/webm',
    ext                 TEXT NOT NULL DEFAULT 'webm',
    duration_sec        REAL NOT NULL DEFAULT 0.0,
    trim_start_sec      REAL NOT NULL DEFAULT 0.0,
    trim_end_sec        REAL NOT NULL DEFAULT 0.0,
    width               INTEGER NOT NULL DEFAULT 0,
    height              INTEGER NOT NULL DEFAULT 0,
    byte_size           INTEGER NOT NULL DEFAULT 0,
    layout_mode         TEXT NOT NULL DEFAULT 'corner'
                        CHECK (layout_mode IN ('corner', 'side', 'vertical')),
    privacy_shield      INTEGER NOT NULL DEFAULT 1,
    symbol              TEXT NOT NULL DEFAULT '',
    timeframe           TEXT NOT NULL DEFAULT '',
    poster_snapshot_id  TEXT REFERENCES snapshots(id),
    status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'ready', 'deleted')),
    visibility          TEXT NOT NULL DEFAULT 'public'
                        CHECK (visibility IN ('public', 'unlisted', 'private', 'deleted')),
    views_count         INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_videos_author ON videos(author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS posts (
    id                      TEXT PRIMARY KEY,
    post_type               TEXT NOT NULL
                            CHECK (post_type IN ('idea', 'mind', 'feature', 'builder_update', 'poll')),
    author_id               INTEGER NOT NULL REFERENCES community_profiles(user_id),
    symbol                  TEXT NOT NULL DEFAULT '',
    timeframe               TEXT NOT NULL DEFAULT '',
    direction               TEXT NOT NULL DEFAULT 'neutral'
                            CHECK (direction IN ('long', 'short', 'neutral')),
    category                TEXT NOT NULL DEFAULT 'general',
    title                   TEXT NOT NULL DEFAULT '',
    body                    TEXT NOT NULL,
    snapshot_id             TEXT REFERENCES snapshots(id),
    visibility              TEXT NOT NULL DEFAULT 'public'
                            CHECK (visibility IN ('public', 'private', 'unlisted')),
    unlisted_token          TEXT,
    moderation_state        TEXT NOT NULL DEFAULT 'published'
                            CHECK (moderation_state IN (
                                'published', 'unsuggested', 'sec_hold', 'hidden', 'removed', 'merged'
                            )),
    is_editors_pick         INTEGER NOT NULL DEFAULT 0,
    disclaimer_accepted     INTEGER NOT NULL DEFAULT 1,
    chart_anchor_time       INTEGER,
    chart_anchor_price      REAL,
    votes_count             INTEGER NOT NULL DEFAULT 0,
    comments_count          INTEGER NOT NULL DEFAULT 0,
    updates_count           INTEGER NOT NULL DEFAULT 0,
    views_count             INTEGER NOT NULL DEFAULT 0,
    hot_score               REAL NOT NULL DEFAULT 0.0,
    promoted_from_type      TEXT,
    promoted_from_id        TEXT,
    promoted_by_user_id     INTEGER REFERENCES community_profiles(user_id),
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_feed ON posts(post_type, moderation_state, visibility, hot_score DESC);
CREATE INDEX IF NOT EXISTS idx_posts_symbol ON posts(symbol, post_type, moderation_state, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_markers ON posts(symbol, timeframe, post_type, moderation_state, chart_anchor_time DESC);

CREATE TABLE IF NOT EXISTS changelogs (
    id                  TEXT PRIMARY KEY,
    version_tag         TEXT NOT NULL,
    title               TEXT NOT NULL,
    summary_md          TEXT NOT NULL,
    builder_post_id     TEXT REFERENCES posts(id),
    author_id           INTEGER NOT NULL REFERENCES community_profiles(user_id),
    published_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
    id                  TEXT PRIMARY KEY,
    post_id             TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    parent_comment_id   TEXT REFERENCES comments(id),
    author_id           INTEGER NOT NULL REFERENCES community_profiles(user_id),
    body                TEXT NOT NULL,
    is_official_reply   INTEGER NOT NULL DEFAULT 0,
    moderation_state    TEXT NOT NULL DEFAULT 'published'
                        CHECK (moderation_state IN ('published', 'hidden', 'removed')),
    likes_count         INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, moderation_state, created_at ASC);

CREATE TABLE IF NOT EXISTS feature_meta (
    post_id                      TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    status                       TEXT NOT NULL DEFAULT 'new'
                                 CHECK (status IN (
                                     'new', 'under_review', 'planned', 'in_progress', 'shipped', 'not_planned'
                                 )),
    context_snapshot_json        TEXT NOT NULL DEFAULT '{}',
    merged_into_post_id          TEXT REFERENCES posts(id),
    linked_changelog_id          TEXT REFERENCES changelogs(id),
    official_response_comment_id TEXT REFERENCES comments(id),
    decline_reason               TEXT NOT NULL DEFAULT '',
    weighted_vote_score          REAL NOT NULL DEFAULT 0.0,
    sla_due_at                   INTEGER NOT NULL,
    first_builder_reply_at       INTEGER,
    external_issue_ref           TEXT NOT NULL DEFAULT '',
    shipped_at                   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_feature_status_votes ON feature_meta(status, weighted_vote_score DESC);
CREATE INDEX IF NOT EXISTS idx_feature_sla ON feature_meta(first_builder_reply_at, sla_due_at);

CREATE TABLE IF NOT EXISTS status_history (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id         TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    from_status     TEXT NOT NULL,
    to_status       TEXT NOT NULL,
    changed_by      INTEGER NOT NULL REFERENCES community_profiles(user_id),
    note            TEXT NOT NULL DEFAULT '',
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_status_history_post ON status_history(post_id, created_at ASC);

CREATE TABLE IF NOT EXISTS post_updates (
    id              TEXT PRIMARY KEY,
    post_id         TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    author_id       INTEGER NOT NULL REFERENCES community_profiles(user_id),
    update_type     TEXT NOT NULL
                    CHECK (update_type IN ('active', 'target_hit', 'stopped_out', 'news_impact')),
    body            TEXT NOT NULL,
    snapshot_id     TEXT REFERENCES snapshots(id),
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_post_updates_post ON post_updates(post_id, created_at ASC);

CREATE TABLE IF NOT EXISTS votes (
    target_type         TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
    target_id           TEXT NOT NULL,
    user_id             INTEGER NOT NULL REFERENCES community_profiles(user_id),
    vote_kind           TEXT NOT NULL CHECK (vote_kind IN ('like', 'upvote')),
    weight_at_vote      REAL NOT NULL DEFAULT 1.0,
    fingerprint_hash    TEXT NOT NULL DEFAULT '',
    merged_from_post_id TEXT,
    created_at          INTEGER NOT NULL,
    PRIMARY KEY (target_type, target_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_votes_target ON votes(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_votes_user ON votes(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS follows (
    follower_id     INTEGER NOT NULL REFERENCES community_profiles(user_id),
    target_type     TEXT NOT NULL CHECK (target_type IN ('user', 'symbol', 'post')),
    target_key      TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    PRIMARY KEY (follower_id, target_type, target_key)
);
CREATE INDEX IF NOT EXISTS idx_follows_target ON follows(target_type, target_key);

CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id      INTEGER NOT NULL REFERENCES community_profiles(user_id),
    blocked_id      INTEGER NOT NULL REFERENCES community_profiles(user_id),
    created_at      INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS reputation_events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES community_profiles(user_id),
    delta           INTEGER NOT NULL,
    reason          TEXT NOT NULL,
    ref_type        TEXT NOT NULL DEFAULT '',
    ref_id          TEXT NOT NULL DEFAULT '',
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rep_user ON reputation_events(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS anti_gaming_signals (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL REFERENCES community_profiles(user_id),
    signal_type      TEXT NOT NULL
                     CHECK (signal_type IN ('like_ring', 'follow_ring', 'multi_account', 'rate_burst', 'vote_brigade')),
    peer_user_id     INTEGER,
    fingerprint_hash TEXT NOT NULL DEFAULT '',
    score            REAL NOT NULL DEFAULT 0.0,
    details_json     TEXT NOT NULL DEFAULT '{}',
    resolved         INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id     INTEGER NOT NULL REFERENCES community_profiles(user_id),
    target_type     TEXT NOT NULL CHECK (target_type IN ('post', 'comment', 'user', 'snapshot')),
    target_id       TEXT NOT NULL,
    reason_code     TEXT NOT NULL
                    CHECK (reason_code IN (
                        'scam_or_signal_selling', 'promised_returns_sec', 'self_promo_link',
                        'spam_or_low_effort', 'harassment', 'plagiarism', 'manipulation', 'other'
                    )),
    notes           TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open', 'actioned', 'dismissed')),
    assigned_to     INTEGER REFERENCES community_profiles(user_id),
    created_at      INTEGER NOT NULL,
    resolved_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reports_queue ON reports(status, created_at ASC);

CREATE TABLE IF NOT EXISTS moderation_actions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id        INTEGER NOT NULL REFERENCES community_profiles(user_id),
    target_user_id  INTEGER NOT NULL REFERENCES community_profiles(user_id),
    target_type     TEXT NOT NULL CHECK (target_type IN ('post', 'comment', 'user', 'snapshot')),
    target_id       TEXT NOT NULL,
    action          TEXT NOT NULL
                    CHECK (action IN (
                        'hide', 'unhide', 'unsuggest', 'restore', 'warn',
                        'suspend_social', 'unsuspend', 'editors_pick', 'unpick_editors',
                        'appeal_approved', 'appeal_denied'
                    )),
    reason          TEXT NOT NULL,
    expires_at      INTEGER,
    appeal_text     TEXT NOT NULL DEFAULT '',
    appeal_status   TEXT NOT NULL DEFAULT 'none'
                    CHECK (appeal_status IN ('none', 'pending', 'approved', 'denied')),
    created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS compliance_reviews (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id             TEXT NOT NULL UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
    jurisdiction        TEXT NOT NULL DEFAULT 'NG_SEC',
    trigger_source      TEXT NOT NULL CHECK (trigger_source IN ('auto_rules', 'ai_classifier', 'user_report', 'staff')),
    matched_rules_json  TEXT NOT NULL DEFAULT '[]',
    risk_score          REAL NOT NULL DEFAULT 0.0,
    decision            TEXT NOT NULL DEFAULT 'pending'
                        CHECK (decision IN ('pending', 'approved_educational', 'edit_required', 'rejected_noncompliant')),
    reviewer_id         INTEGER REFERENCES community_profiles(user_id),
    decision_notes      TEXT NOT NULL DEFAULT '',
    created_at          INTEGER NOT NULL,
    reviewed_at         INTEGER
);

CREATE TABLE IF NOT EXISTS community_notifications (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES community_profiles(user_id),
    event_type      TEXT NOT NULL,
    actor_id        INTEGER REFERENCES community_profiles(user_id),
    post_id         TEXT REFERENCES posts(id),
    title           TEXT NOT NULL,
    body            TEXT NOT NULL,
    url_path        TEXT NOT NULL,
    is_read         INTEGER NOT NULL DEFAULT 0,
    push_sent_at    INTEGER,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_inbox ON community_notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limit_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    action      TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rl_lookup ON rate_limit_events(user_id, action, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
    post_id UNINDEXED,
    post_type UNINDEXED,
    symbol,
    title,
    body,
    tokenize = 'porter unicode61'
);
"""


class CommunityStore:
    """Isolated Community repository with atomic SQLite WAL + FTS5 transactions."""

    def __init__(
        self,
        db_path: Optional[str] = None,
        storage: Optional[SnapshotStorage] = None,
        video_storage: Optional[VideoStorage] = None,
        notify_hook: Any = None,
    ):
        self.db_path = db_path or _default_db_path()
        self.storage = storage or LocalDiskSnapshotStorage(_default_snapshot_dir())
        self.video_storage = video_storage or _default_video_storage()
        self.notify_hook = notify_hook
        self._lock = threading.RLock()
        self._init_db()

    @contextmanager
    def _db(self):
        os.makedirs(os.path.dirname(os.path.abspath(self.db_path)), exist_ok=True)
        con = sqlite3.connect(self.db_path, timeout=20)
        con.row_factory = sqlite3.Row
        try:
            con.execute("PRAGMA journal_mode=WAL;")
            con.execute("PRAGMA synchronous=NORMAL;")
            con.execute("PRAGMA busy_timeout=5000;")
            con.execute("PRAGMA foreign_keys=ON;")
            with con:
                yield con
        finally:
            con.close()

    def _init_db(self) -> None:
        with self._lock, self._db() as db:
            db.executescript(SCHEMA_SQL)
            cols = {r[1] for r in db.execute("PRAGMA table_info(snapshots)")}
            if "workspace_state_json" not in cols:
                db.execute("ALTER TABLE snapshots ADD COLUMN workspace_state_json TEXT NOT NULL DEFAULT '{}'")
            pcols = {r[1] for r in db.execute("PRAGMA table_info(posts)")}
            if "video_id" not in pcols:
                db.execute("ALTER TABLE posts ADD COLUMN video_id TEXT REFERENCES videos(id)")

    def health_check(self) -> dict[str, Any]:
        try:
            with self._db() as db:
                row = db.execute("SELECT COUNT(*) AS n FROM posts").fetchone()
                post_count = int(row["n"]) if row else 0
            free_mb = self.storage.free_mb()
            read_only = os.getenv("COMMUNITY_READ_ONLY", "0").strip() == "1" or free_mb < MIN_DISK_FREE_MB
            return {
                "ok": True,
                "db_ok": True,
                "disk_free_mb": free_mb,
                "read_only": read_only,
                "posts_count": post_count,
            }
        except Exception as exc:
            log.warning("community health check failed: %s", exc)
            return {"ok": False, "db_ok": False, "read_only": True, "error": "unavailable"}

    # ── Profiles & House Rules ────────────────────────────────────────────────

    def _make_handle(self, db: sqlite3.Connection, name: str, email: str, user_id: int) -> str:
        seed = (name or "").strip().lower()
        if not seed and email:
            seed = email.split("@", 1)[0].lower()
        base = _HANDLE_CLEAN_RE.sub("_", seed).strip("_")[:18]
        if len(base) < 3:
            base = f"trader_{user_id}"
        candidate = base
        suffix = 1
        while db.execute("SELECT 1 FROM community_profiles WHERE handle=?", (candidate,)).fetchone():
            candidate = f"{base[:18]}_{suffix}"
            suffix += 1
        return candidate

    def ensure_profile(self, account_user: dict[str, Any]) -> dict[str, Any]:
        """Idempotently mirror an accounts.py user into community_profiles (read-only on accounts.db)."""
        uid = int(account_user["id"])
        is_teacher = account_user.get("role") == "teacher"
        is_verified = 1 if (is_teacher or account_user.get("verified")) else 0
        display_name = (account_user.get("name") or "").strip() or f"Trader #{uid}"
        now = int(time.time())
        with self._lock, self._db() as db:
            row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (uid,)).fetchone()
            if row is None:
                handle = self._make_handle(db, display_name, account_user.get("email", ""), uid)
                role = "admin" if is_teacher else "user"
                pt = 1 if is_teacher else 0
                weight = 2.0 if is_teacher else 1.0
                db.execute(
                    """INSERT INTO community_profiles(
                        user_id, handle, display_name, community_role, is_verified,
                        is_product_team, tier_weight, created_at, updated_at
                    ) VALUES(?,?,?,?,?,?,?,?,?)""",
                    (uid, handle, display_name, role, is_verified, pt, weight, now, now),
                )
                row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (uid,)).fetchone()
            else:
                # Auto-lift expired social suspensions and keep teacher/verified synced
                updates: dict[str, Any] = {}
                if row["social_status"] == "suspended" and row["suspended_until"] and row["suspended_until"] <= now:
                    updates["social_status"] = "active"
                    updates["suspended_until"] = None
                if is_teacher and (row["community_role"] != "admin" or not row["is_product_team"]):
                    updates["community_role"] = "admin"
                    updates["is_product_team"] = 1
                if is_verified and not row["is_verified"]:
                    updates["is_verified"] = 1
                if updates:
                    updates["updated_at"] = now
                    sets = ", ".join(f"{k}=?" for k in updates)
                    db.execute(
                        f"UPDATE community_profiles SET {sets} WHERE user_id=?",
                        (*updates.values(), uid),
                    )
                    row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (uid,)).fetchone()
            return self._profile_dict(db, row)

    def _profile_dict(self, db: sqlite3.Connection, row: sqlite3.Row, *, include_counts: bool = False) -> dict[str, Any]:
        d = {
            "user_id": row["user_id"],
            "handle": row["handle"],
            "display_name": row["display_name"],
            "avatar_url": row["avatar_url"],
            "bio": row["bio"],
            "community_role": row["community_role"],
            "is_verified": bool(row["is_verified"]),
            "is_product_team": bool(row["is_product_team"]),
            "is_moderator": row["community_role"] in ("moderator", "admin"),
            "is_admin": row["community_role"] == "admin",
            "shaped_product": int(row["shaped_product_count"]) > 0,
            "shaped_product_count": int(row["shaped_product_count"]),
            "reputation_score": int(row["reputation_score"]),
            "social_status": row["social_status"],
            "suspended_until": row["suspended_until"],
            "house_rules_accepted": row["house_rules_version"] == HOUSE_RULES_VERSION,
            "house_rules_version": row["house_rules_version"],
            "created_at": row["created_at"],
        }
        if include_counts:
            uid = row["user_id"]
            d["followers_count"] = db.execute(
                "SELECT COUNT(*) FROM follows WHERE target_type='user' AND target_key=?", (str(uid),)
            ).fetchone()[0]
            d["following_count"] = db.execute(
                "SELECT COUNT(*) FROM follows WHERE follower_id=? AND target_type='user'", (uid,)
            ).fetchone()[0]
            d["ideas_count"] = db.execute(
                "SELECT COUNT(*) FROM posts WHERE author_id=? AND post_type='idea' AND visibility='public' AND moderation_state IN ('published','unsuggested')",
                (uid,),
            ).fetchone()[0]
            d["features_count"] = db.execute(
                "SELECT COUNT(*) FROM posts WHERE author_id=? AND post_type='feature' AND moderation_state IN ('published','merged')",
                (uid,),
            ).fetchone()[0]
        return d

    def get_profile_by_handle(self, handle: str, viewer_id: Optional[int] = None) -> Optional[dict[str, Any]]:
        clean = (handle or "").strip().lstrip("@").lower()
        with self._db() as db:
            row = db.execute("SELECT * FROM community_profiles WHERE handle=?", (clean,)).fetchone()
            if not row:
                return None
            prof = self._profile_dict(db, row, include_counts=True)
            if viewer_id:
                prof["is_following"] = bool(
                    db.execute(
                        "SELECT 1 FROM follows WHERE follower_id=? AND target_type='user' AND target_key=?",
                        (viewer_id, str(row["user_id"])),
                    ).fetchone()
                )
                prof["is_blocked"] = bool(
                    db.execute(
                        "SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=?",
                        (viewer_id, row["user_id"]),
                    ).fetchone()
                )
            else:
                prof["is_following"] = False
                prof["is_blocked"] = False
            return prof

    def update_profile(
        self,
        user_id: int,
        *,
        handle: Optional[str] = None,
        display_name: Optional[str] = None,
        bio: Optional[str] = None,
        avatar_url: Optional[str] = None,
    ) -> dict[str, Any]:
        now = int(time.time())
        with self._lock, self._db() as db:
            row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (user_id,)).fetchone()
            if not row:
                raise LookupError("Profile not found")
            updates: dict[str, Any] = {}
            if handle is not None:
                clean_h = handle.strip().lstrip("@").lower()
                if clean_h != row["handle"]:
                    if not _HANDLE_VALID_RE.fullmatch(clean_h):
                        raise ValueError("Handle must be 3–24 lowercase letters, numbers, or underscores.")
                    if row["handle_changed_at"] and (now - int(row["handle_changed_at"])) < 30 * 86400:
                        raise ValueError("Handle can only be changed once every 30 days.")
                    if db.execute("SELECT 1 FROM community_profiles WHERE handle=? AND user_id!=?", (clean_h, user_id)).fetchone():
                        raise ValueError("That handle is already taken.")
                    updates["handle"] = clean_h
                    updates["handle_changed_at"] = now
            if display_name is not None:
                dn = display_name.strip()[:60]
                if len(dn) < 2:
                    raise ValueError("Display name must be at least 2 characters.")
                updates["display_name"] = dn
            if bio is not None:
                updates["bio"] = strip_links_for_bio(bio)
            if avatar_url is not None:
                # Only allow safe relative /static/ or preset identifiers (no external tracking URLs)
                av = avatar_url.strip()[:200]
                if av and not (av.startswith("/static/") or av.startswith("preset:")):
                    raise ValueError("Avatar must use an app preset.")
                updates["avatar_url"] = av
            if updates:
                updates["updated_at"] = now
                sets = ", ".join(f"{k}=?" for k in updates)
                db.execute(f"UPDATE community_profiles SET {sets} WHERE user_id=?", (*updates.values(), user_id))
            row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (user_id,)).fetchone()
            return self._profile_dict(db, row, include_counts=True)

    def set_user_role(self, target_user_id: int, role: str, *, is_product_team: Optional[bool] = None) -> dict[str, Any]:
        if role not in ("user", "moderator", "admin"):
            raise ValueError("Invalid role")
        now = int(time.time())
        with self._lock, self._db() as db:
            row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (target_user_id,)).fetchone()
            if not row:
                raise LookupError("User profile not found")
            pt = row["is_product_team"] if is_product_team is None else (1 if is_product_team else 0)
            if role == "admin":
                pt = 1
            db.execute(
                "UPDATE community_profiles SET community_role=?, is_product_team=?, updated_at=? WHERE user_id=?",
                (role, pt, now, target_user_id),
            )
            row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (target_user_id,)).fetchone()
            return self._profile_dict(db, row)

    def accept_house_rules(self, user_id: int, ip_hint: str = "", user_agent: str = "") -> dict[str, Any]:
        now = int(time.time())
        with self._lock, self._db() as db:
            db.execute(
                "UPDATE community_profiles SET house_rules_version=?, house_rules_accepted_at=?, updated_at=? WHERE user_id=?",
                (HOUSE_RULES_VERSION, now, now, user_id),
            )
            db.execute(
                "INSERT INTO house_rules_acceptances(user_id, rules_version, accepted_at, ip_hint, user_agent) VALUES(?,?,?,?,?)",
                (user_id, HOUSE_RULES_VERSION, now, ip_hint[:64], user_agent[:200]),
            )
            row = db.execute("SELECT * FROM community_profiles WHERE user_id=?", (user_id,)).fetchone()
            return self._profile_dict(db, row)

    def soft_delete_user(self, user_id: int) -> None:
        """Anonymize deleted user while preserving popular feature requests & merged votes."""
        now = int(time.time())
        with self._lock, self._db() as db:
            db.execute(
                """UPDATE community_profiles
                   SET display_name='Former Academy Member', bio='', avatar_url='',
                       social_status='deleted', updated_at=?
                   WHERE user_id=?""",
                (now, user_id),
            )
            # Hide personal minds and private ideas; keep public feature requests with >= 3 votes intact
            db.execute(
                """UPDATE posts SET moderation_state='removed', updated_at=?
                   WHERE author_id=? AND (
                       visibility='private'
                       OR post_type='mind'
                       OR (post_type='feature' AND votes_count < 3)
                   )""",
                (now, user_id),
            )

    # ── Rate Limiting & Anti-Gaming ───────────────────────────────────────────

    def check_and_record_rate_limit(self, user_id: int, action: str) -> tuple[bool, int]:
        """Return (allowed, retry_after_seconds)."""
        limit_cfg = RATE_LIMITS.get(action)
        if not limit_cfg:
            return True, 0
        max_n, window_s = limit_cfg
        now = int(time.time())
        cutoff = now - window_s
        with self._lock, self._db() as db:
            db.execute("DELETE FROM rate_limit_events WHERE created_at < ?", (now - 90000,))
            rows = db.execute(
                "SELECT created_at FROM rate_limit_events WHERE user_id=? AND action=? AND created_at>=? ORDER BY created_at ASC",
                (user_id, action, cutoff),
            ).fetchall()
            if len(rows) >= max_n:
                oldest = int(rows[0]["created_at"])
                retry_after = max(5, (oldest + window_s) - now)
                # Log rate burst signal
                db.execute(
                    "INSERT INTO anti_gaming_signals(user_id, signal_type, score, details_json, created_at) VALUES(?,?,?,?,?)",
                    (user_id, "rate_burst", 1.0, json.dumps({"action": action, "count": len(rows)}), now),
                )
                return False, retry_after
            db.execute(
                "INSERT INTO rate_limit_events(user_id, action, created_at) VALUES(?,?,?)",
                (user_id, action, now),
            )
            return True, 0

    def _award_rep(self, db: sqlite3.Connection, user_id: int, delta: int, reason: str, ref_type: str = "", ref_id: str = "") -> None:
        if delta == 0:
            return
        now = int(time.time())
        db.execute(
            "INSERT INTO reputation_events(user_id, delta, reason, ref_type, ref_id, created_at) VALUES(?,?,?,?,?,?)",
            (user_id, delta, reason, ref_type, ref_id, now),
        )
        db.execute(
            "UPDATE community_profiles SET reputation_score = MAX(0, reputation_score + ?), updated_at=? WHERE user_id=?",
            (delta, now, user_id),
        )

    def _emit_notification(
        self,
        db: sqlite3.Connection,
        *,
        user_id: int,
        event_type: str,
        title: str,
        body: str,
        url_path: str,
        actor_id: Optional[int] = None,
        post_id: Optional[str] = None,
    ) -> None:
        if actor_id is not None and int(actor_id) == int(user_id):
            return
        now = int(time.time())
        db.execute(
            """INSERT INTO community_notifications(
                user_id, event_type, actor_id, post_id, title, body, url_path, created_at
            ) VALUES(?,?,?,?,?,?,?,?)""",
            (user_id, event_type, actor_id, post_id, title[:140], body[:280], url_path[:200], now),
        )
        if callable(self.notify_hook):
            try:
                self.notify_hook({
                    "user_id": user_id,
                    "event_type": event_type,
                    "title": title[:140],
                    "body": body[:280],
                    "url": url_path[:200],
                })
            except Exception:
                pass  # Never break a Community transaction if push delivery fails

    # ── Snapshots ─────────────────────────────────────────────────────────────

    def create_snapshot(
        self,
        *,
        author_id: int,
        image_bytes: bytes,
        symbol: str,
        timeframe: str,
        theme: str = "dark",
        width: int = 0,
        height: int = 0,
        stripped_account_info: bool = True,
        stripped_order_labels: bool = True,
        drawings_count: int = 0,
        indicators: Optional[list[str]] = None,
        chart_timestamp: int = 0,
        chart_price: Optional[float] = None,
        workspace_state: Optional[dict[str, Any]] = None,
        visibility: str = "public",
    ) -> dict[str, Any]:
        if len(image_bytes) > MAX_SNAPSHOT_BYTES:
            raise ValueError("Snapshot image exceeds 1.5 MB limit.")
        fmt = detect_image_format(image_bytes)
        if not fmt:
            raise ValueError("Snapshot must be a valid PNG, WebP, or JPEG image.")
        mime_type, ext = fmt
        if visibility not in VISIBILITIES:
            visibility = "public"
        ws_json = json.dumps(workspace_state or {}, separators=(",", ":"))
        if len(ws_json.encode("utf-8")) > 250_000:
            raise ValueError("Workspace state payload exceeds 250 KB limit.")
        now = int(time.time())
        snap_id = _new_id(10)
        ym = time.strftime("%Y/%m", time.gmtime(now))
        storage_key = f"{ym}/{snap_id}{ext}"
        sha = hashlib.sha256(image_bytes).hexdigest()

        self.storage.put(storage_key, image_bytes, mime_type)
        ind_list = [str(x)[:32] for x in (indicators or [])[:12]]
        with self._lock, self._db() as db:
            db.execute(
                """INSERT INTO snapshots(
                    id, author_id, symbol, timeframe, theme, storage_key, mime_type,
                    width, height, byte_size, sha256, stripped_account_info,
                    stripped_order_labels, drawings_count, indicators_json,
                    chart_timestamp, chart_price, workspace_state_json, visibility, created_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    snap_id, author_id, symbol.strip()[:32], timeframe.strip()[:12],
                    theme if theme in ("dark", "light", "forest") else "dark",
                    storage_key, mime_type, int(width), int(height), len(image_bytes),
                    sha, 1 if stripped_account_info else 0, 1 if stripped_order_labels else 0,
                    max(0, int(drawings_count)), json.dumps(ind_list),
                    int(chart_timestamp or now), chart_price, ws_json, visibility, now,
                ),
            )
            row = db.execute("SELECT * FROM snapshots WHERE id=?", (snap_id,)).fetchone()
            return self._snapshot_dict(row)

    def _snapshot_dict(self, row: sqlite3.Row, *, include_workspace_state: bool = False) -> dict[str, Any]:
        ext = ".webp" if row["mime_type"] == "image/webp" else (".jpg" if row["mime_type"] == "image/jpeg" else ".png")
        ws_raw = row["workspace_state_json"] if "workspace_state_json" in row.keys() else "{}"
        try:
            ws = json.loads(ws_raw or "{}")
            if not isinstance(ws, dict):
                ws = {}
        except Exception:
            ws = {}
        panes_count = len(ws.get("panes") or []) or 1
        markups_count = int(ws.get("markups_count", row["drawings_count"]))
        d = {
            "id": row["id"],
            "author_id": row["author_id"],
            "symbol": row["symbol"],
            "timeframe": row["timeframe"],
            "theme": row["theme"],
            "mime_type": row["mime_type"],
            "width": row["width"],
            "height": row["height"],
            "byte_size": row["byte_size"],
            "stripped_account_info": bool(row["stripped_account_info"]),
            "stripped_order_labels": bool(row["stripped_order_labels"]),
            "drawings_count": row["drawings_count"],
            "indicators": json.loads(row["indicators_json"] or "[]"),
            "chart_timestamp": row["chart_timestamp"],
            "chart_price": row["chart_price"],
            "has_workspace_state": bool(ws),
            "panes_count": panes_count,
            "markups_count": markups_count,
            "visibility": row["visibility"],
            "views_count": row["views_count"],
            "created_at": row["created_at"],
            "url": f"/s/{row['id']}",
            "image_url": f"/s/{row['id']}/image{ext}",
        }
        if include_workspace_state:
            d["workspace_state"] = ws
        return d

    def get_snapshot(self, snapshot_id: str, viewer_id: Optional[int] = None, *, count_view: bool = False, include_workspace_state: bool = False) -> Optional[dict[str, Any]]:
        with self._db() as db:
            row = db.execute(
                """SELECT s.*, p.handle AS author_handle, p.display_name AS author_name,
                          p.is_verified AS author_verified, p.is_product_team AS author_pt
                   FROM snapshots s
                   JOIN community_profiles p ON p.user_id = s.author_id
                   WHERE s.id=?""",
                (snapshot_id,),
            ).fetchone()
            if not row or row["visibility"] == "deleted":
                return None
            if row["visibility"] == "private" and viewer_id != row["author_id"]:
                return None
            if count_view:
                db.execute("UPDATE snapshots SET views_count = views_count + 1 WHERE id=?", (snapshot_id,))
            d = self._snapshot_dict(row, include_workspace_state=include_workspace_state)
            d["storage_key"] = row["storage_key"]
            d["author"] = {
                "user_id": row["author_id"],
                "handle": row["author_handle"],
                "display_name": row["author_name"],
                "is_verified": bool(row["author_verified"]),
                "is_product_team": bool(row["author_pt"]),
            }
            return d

    def get_snapshot_bytes(self, snapshot_id: str, viewer_id: Optional[int] = None) -> Optional[tuple[bytes, str]]:
        snap = self.get_snapshot(snapshot_id, viewer_id=viewer_id)
        if not snap:
            return None
        raw = self.storage.get(snap["storage_key"])
        if raw is None:
            return None
        return raw, snap["mime_type"]

    def delete_snapshot(self, snapshot_id: str, actor_id: int, *, is_mod: bool = False) -> bool:
        with self._lock, self._db() as db:
            row = db.execute("SELECT author_id, storage_key FROM snapshots WHERE id=?", (snapshot_id,)).fetchone()
            if not row:
                return False
            if not is_mod and row["author_id"] != actor_id:
                raise PermissionError("Not allowed to delete this snapshot")
            db.execute("UPDATE snapshots SET visibility='deleted' WHERE id=?", (snapshot_id,))
            self.storage.delete(row["storage_key"])
            return True

    # ── FTS5 Sync Helper ──────────────────────────────────────────────────────

    def _sync_fts(self, db: sqlite3.Connection, post_id: str, post_type: str, symbol: str, title: str, body: str, visible: bool) -> None:
        db.execute("DELETE FROM posts_fts WHERE post_id=?", (post_id,))
        if visible:
            db.execute(
                "INSERT INTO posts_fts(post_id, post_type, symbol, title, body) VALUES(?,?,?,?,?)",
                (post_id, post_type, symbol, title, body),
            )

    # ── Videos (Video Ideas — Cloudflare R2 direct upload or local disk) ────

    def video_config(self) -> dict[str, Any]:
        return {
            "max_duration_sec": MAX_VIDEO_DURATION_SEC,
            "max_bytes": self.video_storage.max_bytes,
            "storage_backend": self.video_storage.backend,
            "direct_upload": bool(self.video_storage.direct_upload),
            "r2_configured": self.video_storage.backend == "r2",
            "allowed_mime_types": ["video/webm", "video/mp4"],
        }

    def _video_dict(self, db: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
        poster_url = None
        if row["poster_snapshot_id"]:
            srow = db.execute(
                "SELECT id, mime_type FROM snapshots WHERE id=? AND visibility!='deleted'",
                (row["poster_snapshot_id"],),
            ).fetchone()
            if srow:
                ext = ".png" if srow["mime_type"] == "image/png" else (".jpg" if srow["mime_type"] == "image/jpeg" else ".webp")
                poster_url = f"/s/{srow['id']}/image{ext}"
        ext = (row["ext"] or "webm").lstrip(".")
        fallback_url = f"/v/{row['id']}.{ext}"
        stream_url = fallback_url
        if (
            row["storage_backend"] == "r2"
            and self.video_storage.backend == "r2"
            and getattr(self.video_storage, "public_url", "")
        ):
            direct = self.video_storage.playback_url(row["storage_key"])
            if direct:
                stream_url = direct
        return {
            "id": row["id"],
            "author_id": row["author_id"],
            "storage_backend": row["storage_backend"],
            "mime_type": row["mime_type"],
            "ext": ext,
            "duration_sec": round(float(row["duration_sec"] or 0.0), 2),
            "trim_start_sec": round(float(row["trim_start_sec"] or 0.0), 2),
            "trim_end_sec": round(float(row["trim_end_sec"] or 0.0), 2),
            "width": int(row["width"] or 0),
            "height": int(row["height"] or 0),
            "byte_size": int(row["byte_size"] or 0),
            "layout_mode": row["layout_mode"] or "corner",
            "privacy_shield": bool(row["privacy_shield"]),
            "symbol": row["symbol"] or "",
            "timeframe": row["timeframe"] or "",
            "poster_snapshot_id": row["poster_snapshot_id"],
            "poster_url": poster_url,
            "status": row["status"],
            "visibility": row["visibility"],
            "views_count": int(row["views_count"] or 0),
            "created_at": row["created_at"],
            "video_url": fallback_url,
            "stream_url": stream_url,
        }

    def create_pending_video(
        self,
        *,
        author_id: int,
        mime_type: str,
        duration_sec: float = 0.0,
        trim_start_sec: float = 0.0,
        trim_end_sec: float = 0.0,
        width: int = 1920,
        height: int = 1080,
        byte_size: int = 0,
        layout_mode: str = "corner",
        privacy_shield: bool = True,
        symbol: str = "",
        timeframe: str = "",
        poster_snapshot_id: Optional[str] = None,
        visibility: str = "public",
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        mt_raw = (mime_type or "video/webm").split(";", 1)[0].strip().lower()
        if mt_raw not in ("video/webm", "video/mp4"):
            raise ValueError("Unsupported video format. Use WebM or MP4.")
        if duration_sec < 0 or duration_sec > MAX_VIDEO_DURATION_SEC + 5:
            raise ValueError(f"Video exceeds the {MAX_VIDEO_DURATION_SEC}-second (5:00) limit.")
        if byte_size and byte_size > self.video_storage.max_bytes:
            raise ValueError(f"Video exceeds the {self.video_storage.max_bytes // (1024 * 1024)} MB upload limit.")
        ext = "mp4" if mt_raw == "video/mp4" else "webm"
        lm = layout_mode if layout_mode in ("corner", "side", "vertical") else "corner"
        vis = visibility if visibility in ("public", "unlisted", "private") else "public"

        now = int(time.time())
        vid_id = _new_id(12)
        ym = time.strftime("%Y/%m", time.gmtime(now))
        storage_key = f"{ym}/{vid_id}.{ext}"

        ts = max(0.0, float(trim_start_sec or 0.0))
        te = max(0.0, float(trim_end_sec or 0.0))
        if duration_sec > 0 and te <= ts:
            te = min(float(MAX_VIDEO_DURATION_SEC), float(duration_sec))

        with self._lock, self._db() as db:
            if poster_snapshot_id:
                sr = db.execute(
                    "SELECT author_id FROM snapshots WHERE id=? AND visibility!='deleted'",
                    (poster_snapshot_id,),
                ).fetchone()
                if not sr or sr["author_id"] != author_id:
                    poster_snapshot_id = None
            db.execute(
                """INSERT INTO videos(
                    id, author_id, storage_backend, storage_key, mime_type, ext,
                    duration_sec, trim_start_sec, trim_end_sec, width, height, byte_size,
                    layout_mode, privacy_shield, symbol, timeframe, poster_snapshot_id,
                    status, visibility, created_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)""",
                (
                    vid_id, author_id, self.video_storage.backend, storage_key, mt_raw, ext,
                    float(duration_sec or 0.0), ts, te, max(0, int(width or 0)), max(0, int(height or 0)),
                    max(0, int(byte_size or 0)), lm, 1 if privacy_shield else 0,
                    symbol.strip()[:32], timeframe.strip()[:12], poster_snapshot_id, vis, now,
                ),
            )
            row = db.execute("SELECT * FROM videos WHERE id=?", (vid_id,)).fetchone()
            vid_dict = self._video_dict(db, row)

        if self.video_storage.direct_upload:
            put_url, put_headers = self.video_storage.presign_put(storage_key, mt_raw, expires=900)
            upload_info = {
                "upload_mode": "r2_presigned",
                "upload_url": put_url,
                "upload_method": "PUT",
                "upload_headers": put_headers,
                "storage_key": storage_key,
            }
        else:
            upload_info = {
                "upload_mode": "local",
                "upload_url": f"/api/community/videos/{vid_id}/upload",
                "upload_method": "PUT",
                "upload_headers": {"Content-Type": mt_raw},
                "storage_key": storage_key,
            }
        return vid_dict, upload_info

    def get_pending_video_for_upload(self, video_id: str, author_id: int) -> Optional[dict[str, Any]]:
        with self._db() as db:
            row = db.execute("SELECT * FROM videos WHERE id=? AND visibility!='deleted'", (video_id,)).fetchone()
            if not row:
                return None
            if row["author_id"] != author_id:
                raise PermissionError("Cannot upload to another user's video slot.")
            if row["status"] != "pending":
                raise ValueError("Video slot is already finalized.")
            return {
                "id": row["id"],
                "storage_backend": row["storage_backend"],
                "storage_key": row["storage_key"],
                "mime_type": row["mime_type"],
                "ext": row["ext"],
            }

    def complete_video(
        self,
        video_id: str,
        author_id: int,
        *,
        byte_size: Optional[int] = None,
        duration_sec: Optional[float] = None,
        trim_start_sec: Optional[float] = None,
        trim_end_sec: Optional[float] = None,
        poster_snapshot_id: Optional[str] = None,
        width: Optional[int] = None,
        height: Optional[int] = None,
        mime_type: Optional[str] = None,
        ext: Optional[str] = None,
        storage_key: Optional[str] = None,
    ) -> dict[str, Any]:
        with self._lock, self._db() as db:
            row = db.execute("SELECT * FROM videos WHERE id=? AND visibility!='deleted'", (video_id,)).fetchone()
            if not row:
                raise ValueError("Video not found.")
            if row["author_id"] != author_id:
                raise PermissionError("Only the owner can finalize this video.")
            sets: list[str] = ["status='ready'"]
            vals: list[Any] = []
            if byte_size is not None and byte_size >= 0:
                sets.append("byte_size=?"); vals.append(int(byte_size))
            if duration_sec is not None and 0 <= duration_sec <= MAX_VIDEO_DURATION_SEC + 5:
                sets.append("duration_sec=?"); vals.append(float(duration_sec))
            if trim_start_sec is not None and trim_start_sec >= 0:
                sets.append("trim_start_sec=?"); vals.append(float(trim_start_sec))
            if trim_end_sec is not None and trim_end_sec >= 0:
                sets.append("trim_end_sec=?"); vals.append(float(trim_end_sec))
            if width is not None and width > 0:
                sets.append("width=?"); vals.append(int(width))
            if height is not None and height > 0:
                sets.append("height=?"); vals.append(int(height))
            if mime_type:
                sets.append("mime_type=?"); vals.append(mime_type)
            if ext:
                sets.append("ext=?"); vals.append(ext.lstrip("."))
            if storage_key:
                sets.append("storage_key=?"); vals.append(storage_key)
            if poster_snapshot_id:
                sr = db.execute(
                    "SELECT author_id FROM snapshots WHERE id=? AND visibility!='deleted'",
                    (poster_snapshot_id,),
                ).fetchone()
                if sr and sr["author_id"] == author_id:
                    sets.append("poster_snapshot_id=?"); vals.append(poster_snapshot_id)
            vals.append(video_id)
            db.execute(f"UPDATE videos SET {', '.join(sets)} WHERE id=?", vals)
            updated = db.execute("SELECT * FROM videos WHERE id=?", (video_id,)).fetchone()
            return self._video_dict(db, updated)

    def get_video(self, video_id: str, viewer_id: Optional[int] = None, *, count_view: bool = False) -> Optional[dict[str, Any]]:
        with self._db() as db:
            row = db.execute("SELECT * FROM videos WHERE id=?", (video_id,)).fetchone()
            if not row or row["status"] != "ready" or row["visibility"] == "deleted":
                return None
            if row["visibility"] == "private" and viewer_id != row["author_id"]:
                return None
            if count_view:
                db.execute("UPDATE videos SET views_count = views_count + 1 WHERE id=?", (video_id,))
            d = self._video_dict(db, row)
            d["storage_key"] = row["storage_key"]
            return d

    def get_video_playback(self, video_id: str, viewer_id: Optional[int] = None) -> Optional[tuple[str, ...]]:
        vid = self.get_video(video_id, viewer_id=viewer_id, count_view=False)
        if not vid:
            return None
        key = vid["storage_key"]
        if vid["storage_backend"] == "r2":
            if self.video_storage.backend == "r2":
                url = self.video_storage.playback_url(key, expires=3600)
                if url:
                    return ("redirect", url)
            return None
        p = self.video_storage.local_path(key)
        if not p:
            return None
        return ("file", p, vid["mime_type"])

    def delete_video(self, video_id: str, actor_id: int, *, is_mod: bool = False) -> bool:
        with self._lock, self._db() as db:
            row = db.execute("SELECT author_id, storage_key, storage_backend FROM videos WHERE id=?", (video_id,)).fetchone()
            if not row:
                return False
            if row["author_id"] != actor_id and not is_mod:
                raise PermissionError("Only the owner or a moderator can delete this video.")
            db.execute("UPDATE videos SET visibility='deleted', status='deleted' WHERE id=?", (video_id,))
            if row["storage_backend"] == "local":
                self.video_storage.delete(row["storage_key"])
            return True

    # ── Posts (Ideas, Minds, Feature Requests, Builder Updates) ───────────────

    def create_post(
        self,
        *,
        author_id: int,
        post_type: str,
        title: str,
        body: str,
        symbol: str = "",
        timeframe: str = "",
        direction: str = "neutral",
        category: str = "general",
        snapshot_id: Optional[str] = None,
        video_id: Optional[str] = None,
        visibility: str = "public",
        moderation_state: str = "published",
        disclaimer_accepted: bool = True,
        chart_anchor_time: Optional[int] = None,
        chart_anchor_price: Optional[float] = None,
        context_snapshot: Optional[dict[str, Any]] = None,
        sec_triggers: Optional[list[dict[str, Any]]] = None,
        promoted_from_type: Optional[str] = None,
        promoted_from_id: Optional[str] = None,
        promoted_by_user_id: Optional[int] = None,
    ) -> dict[str, Any]:
        if post_type not in POST_TYPES:
            raise ValueError("Invalid post_type")
        if direction not in DIRECTIONS:
            direction = "neutral"
        if visibility not in VISIBILITIES:
            visibility = "public"
        if category not in IDEA_CATEGORIES:
            category = "general"
        now = int(time.time())
        post_id = _new_id(10)
        unlisted_token = secrets.token_urlsafe(18) if visibility in ("private", "unlisted") else None
        hot = compute_hot_score(0, 0, now)

        with self._lock, self._db() as db:
            # Verify snapshot ownership if attached
            if snapshot_id:
                srow = db.execute("SELECT author_id, chart_timestamp, chart_price FROM snapshots WHERE id=? AND visibility!='deleted'", (snapshot_id,)).fetchone()
                if not srow:
                    raise ValueError("Attached snapshot not found.")
                if srow["author_id"] != author_id and not promoted_by_user_id:
                    raise PermissionError("Cannot attach another user's snapshot.")
                if chart_anchor_time is None:
                    chart_anchor_time = srow["chart_timestamp"] or now
                if chart_anchor_price is None:
                    chart_anchor_price = srow["chart_price"]
                # Keep snapshot privacy aligned with private post
                if visibility == "private":
                    db.execute("UPDATE snapshots SET visibility='private' WHERE id=?", (snapshot_id,))

            if video_id:
                vrow = db.execute(
                    "SELECT author_id, status FROM videos WHERE id=? AND visibility!='deleted'",
                    (video_id,),
                ).fetchone()
                if not vrow or vrow["status"] != "ready":
                    raise ValueError("Attached video not found or not finished uploading.")
                if vrow["author_id"] != author_id and not promoted_by_user_id:
                    raise PermissionError("Cannot attach another user's video.")
                if visibility == "private":
                    db.execute("UPDATE videos SET visibility='private' WHERE id=?", (video_id,))

            db.execute(
                """INSERT INTO posts(
                    id, post_type, author_id, symbol, timeframe, direction, category,
                    title, body, snapshot_id, video_id, visibility, unlisted_token, moderation_state,
                    disclaimer_accepted, chart_anchor_time, chart_anchor_price,
                    hot_score, promoted_from_type, promoted_from_id, promoted_by_user_id,
                    created_at, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    post_id, post_type, author_id, symbol.strip()[:32], timeframe.strip()[:12],
                    direction, category, title.strip()[:140], body.strip(), snapshot_id, video_id,
                    visibility, unlisted_token, moderation_state,
                    1 if disclaimer_accepted else 0,
                    chart_anchor_time or now, chart_anchor_price,
                    hot, promoted_from_type, promoted_from_id, promoted_by_user_id,
                    now, now,
                ),
            )

            # Integrated Feature Request extension
            if post_type == "feature":
                prof = db.execute("SELECT tier_weight, volume_bucket FROM community_profiles WHERE user_id=?", (author_id,)).fetchone()
                w = float(prof["tier_weight"]) * (1.0 + 0.25 * int(prof["volume_bucket"])) if prof else 1.0
                db.execute(
                    """INSERT INTO feature_meta(
                        post_id, status, context_snapshot_json, weighted_vote_score, sla_due_at
                    ) VALUES(?,?,?,?,?)""",
                    (post_id, "new", json.dumps(context_snapshot or {}), w, now + SLA_WINDOW_S),
                )
                db.execute(
                    "INSERT INTO status_history(post_id, from_status, to_status, changed_by, note, created_at) VALUES(?,?,?,?,?,?)",
                    (post_id, "", "new", promoted_by_user_id or author_id, "Feature request created", now),
                )
                # Auto-upvote by author (counts as their 1 upvote)
                db.execute(
                    "INSERT INTO votes(target_type, target_id, user_id, vote_kind, weight_at_vote, created_at) VALUES('post',?,?,?,?,?)",
                    (post_id, author_id, "upvote", w, now),
                )
                db.execute("UPDATE posts SET votes_count=1, hot_score=? WHERE id=?", (compute_hot_score(1, 0, now), post_id))

            # Nigerian SEC compliance hold queue entry
            if moderation_state == "sec_hold":
                db.execute(
                    """INSERT INTO compliance_reviews(
                        post_id, jurisdiction, trigger_source, matched_rules_json, risk_score, decision, created_at
                    ) VALUES(?,?,?,?,?,?,?)""",
                    (post_id, "NG_SEC", "auto_rules", json.dumps(sec_triggers or []), 0.85, "pending", now),
                )

            # Index public published/unsuggested posts in FTS5
            fts_visible = visibility == "public" and moderation_state in ("published", "unsuggested")
            self._sync_fts(db, post_id, post_type, symbol, title, body, fts_visible)

            # Award idea publication rep (daily cap +15 = 3 ideas/day)
            if post_type == "idea" and visibility == "public" and moderation_state == "published":
                today_rep = db.execute(
                    "SELECT COALESCE(SUM(delta),0) FROM reputation_events WHERE user_id=? AND reason='idea_published' AND created_at>=?",
                    (author_id, now - 86400),
                ).fetchone()[0]
                if today_rep < 15:
                    self._award_rep(db, author_id, REP_POINTS["idea_published"], "idea_published", "post", post_id)

            # Fan out notifications to author followers + symbol followers for public published ideas
            if visibility == "public" and moderation_state == "published" and post_type in ("idea", "builder_update"):
                author_row = db.execute("SELECT handle, display_name FROM community_profiles WHERE user_id=?", (author_id,)).fetchone()
                a_label = f"@{author_row['handle']}" if author_row else "A trader"
                recipients: set[int] = set()
                for r in db.execute(
                    "SELECT follower_id FROM follows WHERE target_type='user' AND target_key=?", (str(author_id),)
                ).fetchall():
                    recipients.add(int(r["follower_id"]))
                if symbol:
                    for r in db.execute(
                        "SELECT follower_id FROM follows WHERE target_type='symbol' AND target_key=?", (symbol,)
                    ).fetchall():
                        recipients.add(int(r["follower_id"]))
                # Filter out anyone who blocked author
                blocked_by = {
                    int(r["blocker_id"])
                    for r in db.execute("SELECT blocker_id FROM user_blocks WHERE blocked_id=?", (author_id,)).fetchall()
                }
                for rid in recipients - blocked_by - {author_id}:
                    self._emit_notification(
                        db,
                        user_id=rid,
                        actor_id=author_id,
                        post_id=post_id,
                        event_type="new_idea" if post_type == "idea" else "builder_update",
                        title=f"{a_label} posted on {symbol or 'PROTrader'}",
                        body=title or body[:120],
                        url_path=f"/i/{post_id}",
                    )

            return self._load_post_full(db, post_id, viewer_id=author_id)  # type: ignore

    def _hydrate_post_row(self, db: sqlite3.Connection, row: sqlite3.Row, viewer_id: Optional[int] = None) -> dict[str, Any]:
        d: dict[str, Any] = {
            "id": row["id"],
            "post_type": row["post_type"],
            "symbol": row["symbol"],
            "timeframe": row["timeframe"],
            "direction": row["direction"],
            "category": row["category"],
            "title": row["title"],
            "body": row["body"],
            "snapshot_id": row["snapshot_id"],
            "video_id": row["video_id"] if "video_id" in row.keys() else None,
            "visibility": row["visibility"],
            "moderation_state": row["moderation_state"],
            "is_editors_pick": bool(row["is_editors_pick"]),
            "disclaimer_accepted": bool(row["disclaimer_accepted"]),
            "chart_anchor_time": row["chart_anchor_time"],
            "chart_anchor_price": row["chart_anchor_price"],
            "votes_count": row["votes_count"],
            "comments_count": row["comments_count"],
            "updates_count": row["updates_count"],
            "views_count": row["views_count"],
            "hot_score": row["hot_score"],
            "promoted_from_type": row["promoted_from_type"],
            "promoted_from_id": row["promoted_from_id"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "url": f"/i/{row['id']}",
            "author": {
                "user_id": row["author_id"],
                "handle": row["author_handle"],
                "display_name": row["author_name"],
                "avatar_url": row["author_avatar"],
                "is_verified": bool(row["author_verified"]),
                "is_product_team": bool(row["author_pt"]),
                "is_moderator": row["author_role"] in ("moderator", "admin"),
                "shaped_product": int(row["author_shaped"]) > 0,
                "reputation_score": int(row["author_rep"]),
            },
        }
        if viewer_id and viewer_id == row["author_id"] and row["unlisted_token"]:
            d["unlisted_url"] = f"/i/{row['id']}?t={row['unlisted_token']}"
        if row["snapshot_id"]:
            srow = db.execute("SELECT * FROM snapshots WHERE id=? AND visibility!='deleted'", (row["snapshot_id"],)).fetchone()
            if srow:
                d["snapshot"] = self._snapshot_dict(srow)
        vid_id = row["video_id"] if "video_id" in row.keys() else None
        if vid_id:
            vrow = db.execute("SELECT * FROM videos WHERE id=? AND status='ready' AND visibility!='deleted'", (vid_id,)).fetchone()
            if vrow:
                d["video"] = self._video_dict(db, vrow)
        if viewer_id:
            d["viewer_voted"] = bool(
                db.execute(
                    "SELECT 1 FROM votes WHERE target_type='post' AND target_id=? AND user_id=?",
                    (row["id"], viewer_id),
                ).fetchone()
            )
            d["viewer_following_author"] = bool(
                db.execute(
                    "SELECT 1 FROM follows WHERE follower_id=? AND target_type='user' AND target_key=?",
                    (viewer_id, str(row["author_id"])),
                ).fetchone()
            )
            d["viewer_following_symbol"] = bool(
                row["symbol"] and db.execute(
                    "SELECT 1 FROM follows WHERE follower_id=? AND target_type='symbol' AND target_key=?",
                    (viewer_id, row["symbol"]),
                ).fetchone()
            )
        else:
            d["viewer_voted"] = False
            d["viewer_following_author"] = False
            d["viewer_following_symbol"] = False

        if row["post_type"] == "feature":
            fm = db.execute("SELECT * FROM feature_meta WHERE post_id=?", (row["id"],)).fetchone()
            if fm:
                official = None
                if fm["official_response_comment_id"]:
                    crow = db.execute(
                        """SELECT c.*, p.handle AS author_handle, p.display_name AS author_name, p.is_product_team AS author_pt
                           FROM comments c JOIN community_profiles p ON p.user_id=c.author_id
                           WHERE c.id=? AND c.moderation_state='published'""",
                        (fm["official_response_comment_id"],),
                    ).fetchone()
                    if crow:
                        official = {
                            "id": crow["id"],
                            "body": crow["body"],
                            "author_handle": crow["author_handle"],
                            "author_name": crow["author_name"],
                            "is_product_team": bool(crow["author_pt"]),
                            "created_at": crow["created_at"],
                        }
                d["feature"] = {
                    "status": fm["status"],
                    "context_snapshot": json.loads(fm["context_snapshot_json"] or "{}"),
                    "merged_into_post_id": fm["merged_into_post_id"],
                    "linked_changelog_id": fm["linked_changelog_id"],
                    "decline_reason": fm["decline_reason"],
                    "weighted_vote_score": round(float(fm["weighted_vote_score"]), 2),
                    "sla_due_at": fm["sla_due_at"],
                    "first_builder_reply_at": fm["first_builder_reply_at"],
                    "sla_breached": fm["first_builder_reply_at"] is None and int(time.time()) > int(fm["sla_due_at"]),
                    "external_issue_ref": fm["external_issue_ref"],
                    "shipped_at": fm["shipped_at"],
                    "official_response": official,
                }
        return d

    def _load_post_full(self, db: sqlite3.Connection, post_id: str, viewer_id: Optional[int] = None) -> Optional[dict[str, Any]]:
        row = db.execute(
            """SELECT po.*,
                      pr.handle AS author_handle, pr.display_name AS author_name,
                      pr.avatar_url AS author_avatar, pr.is_verified AS author_verified,
                      pr.is_product_team AS author_pt, pr.community_role AS author_role,
                      pr.shaped_product_count AS author_shaped, pr.reputation_score AS author_rep
               FROM posts po
               JOIN community_profiles pr ON pr.user_id = po.author_id
               WHERE po.id=?""",
            (post_id,),
        ).fetchone()
        if not row:
            return None
        d = self._hydrate_post_row(db, row, viewer_id=viewer_id)

        # Timeline updates
        updates = db.execute(
            "SELECT * FROM post_updates WHERE post_id=? ORDER BY created_at ASC", (post_id,)
        ).fetchall()
        d["updates"] = []
        for u in updates:
            ud = {
                "id": u["id"],
                "update_type": u["update_type"],
                "body": u["body"],
                "snapshot_id": u["snapshot_id"],
                "created_at": u["created_at"],
            }
            if u["snapshot_id"]:
                sr = db.execute("SELECT * FROM snapshots WHERE id=? AND visibility!='deleted'", (u["snapshot_id"],)).fetchone()
                if sr:
                    ud["snapshot"] = self._snapshot_dict(sr)
            d["updates"].append(ud)

        # Feature status history
        if row["post_type"] == "feature":
            sh = db.execute(
                """SELECT h.*, p.handle AS actor_handle, p.display_name AS actor_name, p.is_product_team AS actor_pt
                   FROM status_history h JOIN community_profiles p ON p.user_id = h.changed_by
                   WHERE h.post_id=? ORDER BY h.created_at ASC""",
                (post_id,),
            ).fetchall()
            d["status_history"] = [
                {
                    "id": r["id"],
                    "from_status": r["from_status"],
                    "to_status": r["to_status"],
                    "note": r["note"],
                    "actor_handle": r["actor_handle"],
                    "actor_name": r["actor_name"],
                    "is_product_team": bool(r["actor_pt"]),
                    "created_at": r["created_at"],
                }
                for r in sh
            ]

        # Comments (respecting blocks, except Product Team official replies remain visible)
        blocked_ids: set[int] = set()
        if viewer_id:
            for br in db.execute(
                "SELECT blocked_id AS uid FROM user_blocks WHERE blocker_id=? UNION SELECT blocker_id AS uid FROM user_blocks WHERE blocked_id=?",
                (viewer_id, viewer_id),
            ).fetchall():
                blocked_ids.add(int(br["uid"]))
        crows = db.execute(
            """SELECT c.*, p.handle AS author_handle, p.display_name AS author_name,
                      p.is_verified AS author_verified, p.is_product_team AS author_pt,
                      p.community_role AS author_role, p.shaped_product_count AS author_shaped
               FROM comments c JOIN community_profiles p ON p.user_id = c.author_id
               WHERE c.post_id=? AND c.moderation_state='published'
               ORDER BY c.is_official_reply DESC, c.created_at ASC""",
            (post_id,),
        ).fetchall()
        d["comments"] = []
        for c in crows:
            if int(c["author_id"]) in blocked_ids and not c["is_official_reply"]:
                continue
            d["comments"].append({
                "id": c["id"],
                "post_id": c["post_id"],
                "parent_comment_id": c["parent_comment_id"],
                "body": c["body"],
                "is_official_reply": bool(c["is_official_reply"]),
                "likes_count": c["likes_count"],
                "created_at": c["created_at"],
                "author": {
                    "user_id": c["author_id"],
                    "handle": c["author_handle"],
                    "display_name": c["author_name"],
                    "is_verified": bool(c["author_verified"]),
                    "is_product_team": bool(c["author_pt"]),
                    "is_moderator": c["author_role"] in ("moderator", "admin"),
                    "shaped_product": int(c["author_shaped"]) > 0,
                },
            })

        # SEC review note for author / staff
        if row["moderation_state"] == "sec_hold":
            cr = db.execute("SELECT * FROM compliance_reviews WHERE post_id=?", (post_id,)).fetchone()
            if cr:
                d["compliance_review"] = {
                    "jurisdiction": cr["jurisdiction"],
                    "decision": cr["decision"],
                    "matched_rules": json.loads(cr["matched_rules_json"] or "[]"),
                    "decision_notes": cr["decision_notes"],
                }
        return d

    def get_post(
        self,
        post_id: str,
        viewer_id: Optional[int] = None,
        *,
        viewer_is_mod: bool = False,
        unlisted_token: Optional[str] = None,
        count_view: bool = False,
    ) -> Optional[dict[str, Any]]:
        with self._db() as db:
            row = db.execute("SELECT author_id, visibility, unlisted_token, moderation_state FROM posts WHERE id=?", (post_id,)).fetchone()
            if not row:
                return None
            is_author = viewer_id is not None and int(viewer_id) == int(row["author_id"])
            if row["moderation_state"] in ("removed", "hidden") and not (viewer_is_mod or is_author):
                return None
            if row["moderation_state"] == "sec_hold" and not (viewer_is_mod or is_author):
                return None
            if row["visibility"] == "private":
                token_ok = bool(unlisted_token and row["unlisted_token"] and secrets.compare_digest(unlisted_token, row["unlisted_token"]))
                if not (is_author or viewer_is_mod or token_ok):
                    return None
            if viewer_id and not is_author and not viewer_is_mod:
                blocked = db.execute(
                    "SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
                    (viewer_id, row["author_id"], row["author_id"], viewer_id),
                ).fetchone()
                if blocked:
                    return None
            if count_view:
                db.execute("UPDATE posts SET views_count = views_count + 1 WHERE id=?", (post_id,))
            return self._load_post_full(db, post_id, viewer_id=viewer_id)

    def update_post(
        self,
        post_id: str,
        author_id: int,
        *,
        title: Optional[str] = None,
        body: Optional[str] = None,
        visibility: Optional[str] = None,
        new_moderation_state: Optional[str] = None,
    ) -> dict[str, Any]:
        now = int(time.time())
        with self._lock, self._db() as db:
            row = db.execute("SELECT * FROM posts WHERE id=?", (post_id,)).fetchone()
            if not row:
                raise LookupError("Post not found")
            if int(row["author_id"]) != int(author_id):
                raise PermissionError("Only the author can edit this post")
            # Lock Idea thesis after 15 minutes (unless editing to fix a sec_hold!)
            if row["post_type"] == "idea" and row["moderation_state"] != "sec_hold":
                if (title is not None or body is not None) and (now - int(row["created_at"])) > IDEA_EDIT_WINDOW_S:
                    raise ValueError("Ideas lock 15 minutes after publishing to preserve track-record integrity. Post an Idea Update instead.")
            nt = row["title"] if title is None else title.strip()[:140]
            nb = row["body"] if body is None else body.strip()
            nv = row["visibility"] if visibility not in VISIBILITIES else visibility
            nm = new_moderation_state or row["moderation_state"]
            utok = row["unlisted_token"]
            if nv in ("private", "unlisted") and not utok:
                utok = secrets.token_urlsafe(18)
            db.execute(
                "UPDATE posts SET title=?, body=?, visibility=?, unlisted_token=?, moderation_state=?, updated_at=? WHERE id=?",
                (nt, nb, nv, utok, nm, now, post_id),
            )
            fts_vis = nv == "public" and nm in ("published", "unsuggested")
            self._sync_fts(db, post_id, row["post_type"], row["symbol"], nt, nb, fts_vis)
            return self._load_post_full(db, post_id, viewer_id=author_id)  # type: ignore

    def delete_post(self, post_id: str, actor_id: int, *, is_mod: bool = False) -> bool:
        now = int(time.time())
        with self._lock, self._db() as db:
            row = db.execute("SELECT author_id, post_type FROM posts WHERE id=?", (post_id,)).fetchone()
            if not row:
                return False
            if not is_mod and int(row["author_id"]) != int(actor_id):
                raise PermissionError("Not allowed to delete this post")
            db.execute("UPDATE posts SET moderation_state='removed', updated_at=? WHERE id=?", (now, post_id))
            db.execute("DELETE FROM posts_fts WHERE post_id=?", (post_id,))
            return True

    def add_post_update(
        self,
        *,
        post_id: str,
        author_id: int,
        update_type: str,
        body: str,
        snapshot_id: Optional[str] = None,
    ) -> dict[str, Any]:
        if update_type not in UPDATE_TYPES:
            raise ValueError("Invalid update_type")
        now = int(time.time())
        uid = _new_id(10)
        with self._lock, self._db() as db:
            post = db.execute("SELECT * FROM posts WHERE id=?", (post_id,)).fetchone()
            if not post or post["moderation_state"] in ("removed", "hidden"):
                raise LookupError("Post not found")
            if int(post["author_id"]) != int(author_id):
                raise PermissionError("Only the idea author can post timeline updates")
            if post["post_type"] != "idea":
                raise ValueError("Timeline updates are only supported on Ideas")
            if snapshot_id:
                sr = db.execute("SELECT author_id FROM snapshots WHERE id=? AND visibility!='deleted'", (snapshot_id,)).fetchone()
                if not sr or int(sr["author_id"]) != int(author_id):
                    raise ValueError("Invalid snapshot attachment")
            db.execute(
                "INSERT INTO post_updates(id, post_id, author_id, update_type, body, snapshot_id, created_at) VALUES(?,?,?,?,?,?,?)",
                (uid, post_id, author_id, update_type, body.strip()[:2000], snapshot_id, now),
            )
            db.execute("UPDATE posts SET updates_count = updates_count + 1, updated_at=? WHERE id=?", (now, post_id))
            # Notify author followers + users who liked/commented on this idea
            label = update_type.replace("_", " ").title()
            recipients: set[int] = set()
            for r in db.execute("SELECT follower_id FROM follows WHERE target_type='user' AND target_key=?", (str(author_id),)).fetchall():
                recipients.add(int(r["follower_id"]))
            for r in db.execute("SELECT user_id FROM votes WHERE target_type='post' AND target_id=?", (post_id,)).fetchall():
                recipients.add(int(r["user_id"]))
            for rid in recipients - {author_id}:
                self._emit_notification(
                    db,
                    user_id=rid,
                    actor_id=author_id,
                    post_id=post_id,
                    event_type="idea_update",
                    title=f"Idea update ({label}): {post['title'][:70]}",
                    body=body.strip()[:160],
                    url_path=f"/i/{post_id}",
                )
            return self._load_post_full(db, post_id, viewer_id=author_id)  # type: ignore

    # ── Feeds, Chart Markers & Live Duplicate Feature Search ──────────────────

    def query_feed(
        self,
        *,
        tab: str = "popular",
        symbol: str = "",
        status: str = "",
        sort: str = "top",
        q: str = "",
        viewer_id: Optional[int] = None,
        limit: int = 20,
        offset: int = 0,
    ) -> dict[str, Any]:
        limit = max(1, min(50, int(limit)))
        offset = max(0, int(offset))
        with self._db() as db:
            where = ["po.visibility = 'public'"]
            params: list[Any] = []
            joins = ["JOIN community_profiles pr ON pr.user_id = po.author_id"]

            if tab == "popular":
                where.append("po.moderation_state = 'published'")
                where.append("po.post_type IN ('idea', 'builder_update')")
            elif tab == "following":
                if not viewer_id:
                    return {"items": [], "total": 0, "has_more": False}
                where.append("po.moderation_state = 'published'")
                where.append(
                    """(
                        EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=? AND f.target_type='user' AND f.target_key=CAST(po.author_id AS TEXT))
                        OR (po.symbol != '' AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=? AND f.target_type='symbol' AND f.target_key=po.symbol))
                    )"""
                )
                params.extend([viewer_id, viewer_id])
            elif tab == "editors":
                where.append("po.moderation_state = 'published'")
                where.append("po.is_editors_pick = 1")
            elif tab == "symbol":
                where.append("po.moderation_state IN ('published', 'unsuggested')")
                where.append("po.post_type IN ('idea', 'mind')")
                if symbol:
                    where.append("UPPER(po.symbol) = UPPER(?)")
                    params.append(symbol.strip())
            elif tab == "minds":
                where.append("po.moderation_state = 'published'")
                where.append("po.post_type = 'mind'")
                if symbol:
                    where.append("UPPER(po.symbol) = UPPER(?)")
                    params.append(symbol.strip())
            elif tab == "features":
                joins.append("JOIN feature_meta fm ON fm.post_id = po.id")
                where.append("po.post_type = 'feature'")
                where.append("po.moderation_state = 'published'")
                if status and status in FEATURE_STATUSES:
                    where.append("fm.status = ?")
                    params.append(status)
            elif tab == "builders":
                where.append("po.moderation_state = 'published'")
                where.append("po.post_type IN ('builder_update', 'poll')")
            elif tab == "mine":
                if not viewer_id:
                    return {"items": [], "total": 0, "has_more": False}
                where = ["po.author_id = ?", "po.moderation_state != 'removed'"]
                params = [viewer_id]
            else:
                where.append("po.moderation_state = 'published'")

            if symbol and tab not in ("symbol", "minds", "mine"):
                where.append("UPPER(po.symbol) = UPPER(?)")
                params.append(symbol.strip())

            # Two-way block filtering
            if viewer_id and tab != "mine":
                where.append(
                    """NOT EXISTS (
                        SELECT 1 FROM user_blocks ub
                        WHERE (ub.blocker_id=? AND ub.blocked_id=po.author_id)
                           OR (ub.blocker_id=po.author_id AND ub.blocked_id=?)
                    )"""
                )
                params.extend([viewer_id, viewer_id])

            # Optional FTS5 search
            tokens = _FTS_TOKEN_RE.findall(q or "")[:6]
            if tokens:
                match_expr = " OR ".join(f"{tok}*" for tok in tokens)
                where.append("po.id IN (SELECT post_id FROM posts_fts WHERE posts_fts MATCH ?)")
                params.append(match_expr)

            # Ordering
            if tab == "features":
                if sort == "new":
                    order_by = "po.created_at DESC"
                elif sort == "trending":
                    order_by = "po.hot_score DESC, po.created_at DESC"
                else:
                    order_by = "po.votes_count DESC, po.created_at DESC"
            elif tab in ("following", "minds", "builders", "mine") or sort == "new":
                order_by = "po.created_at DESC"
            else:
                order_by = "po.hot_score DESC, po.created_at DESC"

            join_sql = " ".join(joins)
            where_sql = " AND ".join(where)
            total = db.execute(f"SELECT COUNT(*) FROM posts po {join_sql} WHERE {where_sql}", params).fetchone()[0]
            rows = db.execute(
                f"""SELECT po.*,
                           pr.handle AS author_handle, pr.display_name AS author_name,
                           pr.avatar_url AS author_avatar, pr.is_verified AS author_verified,
                           pr.is_product_team AS author_pt, pr.community_role AS author_role,
                           pr.shaped_product_count AS author_shaped, pr.reputation_score AS author_rep
                    FROM posts po {join_sql}
                    WHERE {where_sql}
                    ORDER BY {order_by}
                    LIMIT ? OFFSET ?""",
                (*params, limit, offset),
            ).fetchall()
            items = [self._hydrate_post_row(db, r, viewer_id=viewer_id) for r in rows]
            return {"items": items, "total": int(total), "has_more": (offset + len(items)) < int(total)}

    def query_chart_markers(
        self,
        *,
        symbol: str,
        timeframe: str = "",
        since_ts: int = 0,
        until_ts: int = 0,
        viewer_id: Optional[int] = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]:
        if not symbol:
            return []
        with self._db() as db:
            where = [
                "po.post_type = 'idea'",
                "po.visibility = 'public'",
                "po.moderation_state = 'published'",
                "UPPER(po.symbol) = UPPER(?)",
                "po.chart_anchor_time IS NOT NULL",
            ]
            params: list[Any] = [symbol.strip()]
            if timeframe:
                where.append("LOWER(po.timeframe) = LOWER(?)")
                params.append(timeframe.strip())
            if since_ts > 0:
                where.append("po.chart_anchor_time >= ?")
                params.append(int(since_ts))
            if until_ts > 0:
                where.append("po.chart_anchor_time <= ?")
                params.append(int(until_ts))
            if viewer_id:
                where.append(
                    """NOT EXISTS (
                        SELECT 1 FROM user_blocks ub
                        WHERE (ub.blocker_id=? AND ub.blocked_id=po.author_id)
                           OR (ub.blocker_id=po.author_id AND ub.blocked_id=?)
                    )"""
                )
                params.extend([viewer_id, viewer_id])
            rows = db.execute(
                f"""SELECT po.id, po.title, po.direction, po.votes_count, po.comments_count,
                           po.chart_anchor_time, po.chart_anchor_price, po.timeframe,
                           pr.handle AS author_handle, pr.display_name AS author_name, pr.is_verified AS author_verified
                    FROM posts po JOIN community_profiles pr ON pr.user_id = po.author_id
                    WHERE {' AND '.join(where)}
                    ORDER BY po.chart_anchor_time DESC
                    LIMIT ?""",
                (*params, max(1, min(50, int(limit)))),
            ).fetchall()
            return [
                {
                    "id": r["id"],
                    "title": r["title"],
                    "direction": r["direction"],
                    "likes": r["votes_count"],
                    "comments": r["comments_count"],
                    "time": r["chart_anchor_time"],
                    "price": r["chart_anchor_price"],
                    "timeframe": r["timeframe"],
                    "author_handle": r["author_handle"],
                    "author_name": r["author_name"],
                    "author_verified": bool(r["author_verified"]),
                }
                for r in rows
            ]

    def search_similar_features(self, query_text: str, limit: int = 5) -> list[dict[str, Any]]:
        """Instant FTS5 BM25 duplicate lookup for 'Upvote instead' while typing a feature suggestion."""
        tokens = [t.lower() for t in _FTS_TOKEN_RE.findall(query_text or "") if len(t) >= 3][:8]
        if not tokens:
            return []
        match_expr = " OR ".join(f"{t}*" for t in tokens)
        with self._db() as db:
            rows = db.execute(
                """SELECT po.id, po.title, po.votes_count, po.comments_count, po.created_at,
                          fm.status, pr.handle AS author_handle
                   FROM posts_fts fts
                   JOIN posts po ON po.id = fts.post_id
                   JOIN feature_meta fm ON fm.post_id = po.id
                   JOIN community_profiles pr ON pr.user_id = po.author_id
                   WHERE posts_fts MATCH ?
                     AND po.post_type = 'feature'
                     AND po.moderation_state = 'published'
                     AND fm.status IN ('new', 'under_review', 'planned', 'in_progress', 'shipped')
                   ORDER BY bm25(posts_fts) ASC, po.votes_count DESC
                   LIMIT ?""",
                (match_expr, max(1, min(10, int(limit)))),
            ).fetchall()
            return [
                {
                    "id": r["id"],
                    "title": r["title"],
                    "status": r["status"],
                    "votes_count": r["votes_count"],
                    "comments_count": r["comments_count"],
                    "author_handle": r["author_handle"],
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    # ── Engagement: Votes, Comments, Follows, Blocks ──────────────────────────

    def toggle_vote(
        self,
        *,
        target_type: str,
        target_id: str,
        user_id: int,
        fingerprint_hash: str = "",
    ) -> dict[str, Any]:
        if target_type not in ("post", "comment"):
            raise ValueError("Invalid target_type")
        now = int(time.time())
        with self._lock, self._db() as db:
            if target_type == "post":
                post = db.execute("SELECT * FROM posts WHERE id=?", (target_id,)).fetchone()
                if not post or post["moderation_state"] in ("removed", "hidden"):
                    raise LookupError("Post not found")
                # If voting on a merged feature, transparently redirect vote to canonical target!
                if post["post_type"] == "feature" and post["moderation_state"] == "merged":
                    fm = db.execute("SELECT merged_into_post_id FROM feature_meta WHERE post_id=?", (target_id,)).fetchone()
                    if fm and fm["merged_into_post_id"]:
                        target_id = fm["merged_into_post_id"]
                        post = db.execute("SELECT * FROM posts WHERE id=?", (target_id,)).fetchone()
                vote_kind = "upvote" if post["post_type"] == "feature" else "like"
                target_author_id = int(post["author_id"])
            else:
                cmt = db.execute("SELECT * FROM comments WHERE id=? AND moderation_state='published'", (target_id,)).fetchone()
                if not cmt:
                    raise LookupError("Comment not found")
                vote_kind = "like"
                target_author_id = int(cmt["author_id"])
                post = None

            existing = db.execute(
                "SELECT * FROM votes WHERE target_type=? AND target_id=? AND user_id=?",
                (target_type, target_id, user_id),
            ).fetchone()

            if existing:
                db.execute(
                    "DELETE FROM votes WHERE target_type=? AND target_id=? AND user_id=?",
                    (target_type, target_id, user_id),
                )
                voted = False
            else:
                # Compute voter weight + anti-gaming checks
                voter = db.execute("SELECT tier_weight, volume_bucket, created_at FROM community_profiles WHERE user_id=?", (user_id,)).fetchone()
                weight = float(voter["tier_weight"]) * (1.0 + 0.25 * int(voter["volume_bucket"])) if voter else 1.0
                ring_detected = False

                # Multi-account fingerprint check on same target
                if fingerprint_hash:
                    dup_fp = db.execute(
                        "SELECT user_id FROM votes WHERE target_type=? AND target_id=? AND fingerprint_hash=? AND user_id!=? AND created_at>=?",
                        (target_type, target_id, fingerprint_hash, user_id, now - 86400),
                    ).fetchone()
                    if dup_fp:
                        ring_detected = True
                        weight = 0.0
                        db.execute(
                            "INSERT INTO anti_gaming_signals(user_id, signal_type, peer_user_id, fingerprint_hash, score, details_json, created_at) VALUES(?,?,?,?,?,?,?)",
                            (user_id, "multi_account", int(dup_fp["user_id"]), fingerprint_hash, 0.9, json.dumps({"target_id": target_id}), now),
                        )

                # Reciprocal like-for-like ring check (>= 8 mutual likes in 24h)
                if not ring_detected and target_author_id != user_id and target_type == "post":
                    a_to_b = db.execute(
                        """SELECT COUNT(*) FROM votes v JOIN posts p ON p.id=v.target_id
                           WHERE v.target_type='post' AND v.user_id=? AND p.author_id=? AND v.created_at>=?""",
                        (user_id, target_author_id, now - 86400),
                    ).fetchone()[0]
                    b_to_a = db.execute(
                        """SELECT COUNT(*) FROM votes v JOIN posts p ON p.id=v.target_id
                           WHERE v.target_type='post' AND v.user_id=? AND p.author_id=? AND v.created_at>=?""",
                        (target_author_id, user_id, now - 86400),
                    ).fetchone()[0]
                    if a_to_b >= 4 and b_to_a >= 4:
                        ring_detected = True
                        weight = 0.0
                        db.execute(
                            "INSERT INTO anti_gaming_signals(user_id, signal_type, peer_user_id, score, details_json, created_at) VALUES(?,?,?,?,?,?)",
                            (user_id, "like_ring", target_author_id, 0.8, json.dumps({"a_to_b": a_to_b, "b_to_a": b_to_a}), now),
                        )

                db.execute(
                    """INSERT INTO votes(target_type, target_id, user_id, vote_kind, weight_at_vote, fingerprint_hash, created_at)
                       VALUES(?,?,?,?,?,?,?)""",
                    (target_type, target_id, user_id, vote_kind, weight, fingerprint_hash[:64], now),
                )
                voted = True
                if not ring_detected and target_author_id != user_id and target_type == "post" and post and post["post_type"] == "idea":
                    self._award_rep(db, target_author_id, REP_POINTS["idea_liked"], "idea_liked", "post", target_id)

            # Recompute exact count (never drifts!)
            cnt_row = db.execute(
                "SELECT COUNT(*) AS n, COALESCE(SUM(weight_at_vote), 0) AS w FROM votes WHERE target_type=? AND target_id=?",
                (target_type, target_id),
            ).fetchone()
            new_count = int(cnt_row["n"])
            new_weight = float(cnt_row["w"])
            if target_type == "post" and post is not None:
                hot = compute_hot_score(new_count, int(post["comments_count"]), int(post["created_at"]), editors_pick=bool(post["is_editors_pick"]))
                db.execute("UPDATE posts SET votes_count=?, hot_score=? WHERE id=?", (new_count, hot, target_id))
                if post["post_type"] == "feature":
                    db.execute("UPDATE feature_meta SET weighted_vote_score=? WHERE post_id=?", (new_weight, target_id))
            else:
                db.execute("UPDATE comments SET likes_count=? WHERE id=?", (new_count, target_id))
            return {"target_id": target_id, "voted": voted, "votes_count": new_count}

    def add_comment(
        self,
        *,
        post_id: str,
        author_id: int,
        body: str,
        parent_comment_id: Optional[str] = None,
        is_official_reply: bool = False,
        author_is_product_team: bool = False,
    ) -> dict[str, Any]:
        now = int(time.time())
        cid = _new_id(10)
        official = 1 if (is_official_reply and author_is_product_team) else 0
        with self._lock, self._db() as db:
            post = db.execute("SELECT * FROM posts WHERE id=?", (post_id,)).fetchone()
            if not post or post["moderation_state"] in ("removed", "hidden"):
                raise LookupError("Post not found")
            # Block check (Product Team official replies bypass block)
            if not official and int(post["author_id"]) != int(author_id):
                blk = db.execute(
                    "SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
                    (post["author_id"], author_id, author_id, post["author_id"]),
                ).fetchone()
                if blk:
                    raise PermissionError("You cannot reply to this user's post.")
            parent_author_id: Optional[int] = None
            if parent_comment_id:
                prow = db.execute("SELECT post_id, author_id, parent_comment_id FROM comments WHERE id=? AND moderation_state='published'", (parent_comment_id,)).fetchone()
                if not prow or prow["post_id"] != post_id:
                    raise ValueError("Parent comment not found")
                # Flatten to 1-level nesting
                if prow["parent_comment_id"]:
                    parent_comment_id = prow["parent_comment_id"]
                parent_author_id = int(prow["author_id"])

            db.execute(
                """INSERT INTO comments(
                    id, post_id, parent_comment_id, author_id, body, is_official_reply, created_at, updated_at
                ) VALUES(?,?,?,?,?,?,?,?)""",
                (cid, post_id, parent_comment_id, author_id, body.strip(), official, now, now),
            )
            c_count = db.execute(
                "SELECT COUNT(*) FROM comments WHERE post_id=? AND moderation_state='published'", (post_id,)
            ).fetchone()[0]
            hot = compute_hot_score(int(post["votes_count"]), int(c_count), int(post["created_at"]), editors_pick=bool(post["is_editors_pick"]))
            db.execute("UPDATE posts SET comments_count=?, hot_score=? WHERE id=?", (int(c_count), hot, post_id))

            # If Product Team replies on a Feature Request, stop 7-day SLA clock and pin if official
            if post["post_type"] == "feature" and author_is_product_team:
                fm = db.execute("SELECT first_builder_reply_at FROM feature_meta WHERE post_id=?", (post_id,)).fetchone()
                if fm:
                    if fm["first_builder_reply_at"] is None:
                        db.execute("UPDATE feature_meta SET first_builder_reply_at=? WHERE post_id=?", (now, post_id))
                    if official:
                        db.execute("UPDATE feature_meta SET official_response_comment_id=? WHERE post_id=?", (cid, post_id))

            author_row = db.execute("SELECT handle FROM community_profiles WHERE user_id=?", (author_id,)).fetchone()
            a_handle = f"@{author_row['handle']}" if author_row else "Someone"
            # Notify post author
            if int(post["author_id"]) != int(author_id):
                self._emit_notification(
                    db,
                    user_id=int(post["author_id"]),
                    actor_id=author_id,
                    post_id=post_id,
                    event_type="official_reply" if official else "reply",
                    title=f"{'Product Team replied' if official else a_handle + ' commented'} on your post",
                    body=body.strip()[:160],
                    url_path=f"/i/{post_id}",
                )
            # Notify parent commenter
            if parent_author_id and parent_author_id not in (author_id, int(post["author_id"])):
                self._emit_notification(
                    db,
                    user_id=parent_author_id,
                    actor_id=author_id,
                    post_id=post_id,
                    event_type="reply",
                    title=f"{a_handle} replied to your comment",
                    body=body.strip()[:160],
                    url_path=f"/i/{post_id}",
                )

            crow = db.execute(
                """SELECT c.*, p.handle AS author_handle, p.display_name AS author_name,
                          p.is_verified AS author_verified, p.is_product_team AS author_pt,
                          p.community_role AS author_role, p.shaped_product_count AS author_shaped
                   FROM comments c JOIN community_profiles p ON p.user_id = c.author_id
                   WHERE c.id=?""",
                (cid,),
            ).fetchone()
            return {
                "id": crow["id"],
                "post_id": crow["post_id"],
                "parent_comment_id": crow["parent_comment_id"],
                "body": crow["body"],
                "is_official_reply": bool(crow["is_official_reply"]),
                "likes_count": crow["likes_count"],
                "created_at": crow["created_at"],
                "author": {
                    "user_id": crow["author_id"],
                    "handle": crow["author_handle"],
                    "display_name": crow["author_name"],
                    "is_verified": bool(crow["author_verified"]),
                    "is_product_team": bool(crow["author_pt"]),
                    "is_moderator": crow["author_role"] in ("moderator", "admin"),
                    "shaped_product": int(crow["author_shaped"]) > 0,
                },
            }

    def toggle_follow(self, follower_id: int, target_type: str, target_key: str) -> dict[str, Any]:
        if target_type not in ("user", "symbol", "post"):
            raise ValueError("Invalid target_type")
        key = target_key.strip()
        if target_type == "symbol":
            key = key.upper()[:32]
        elif target_type == "user" and str(follower_id) == key:
            raise ValueError("You cannot follow yourself.")
        now = int(time.time())
        with self._lock, self._db() as db:
            existing = db.execute(
                "SELECT 1 FROM follows WHERE follower_id=? AND target_type=? AND target_key=?",
                (follower_id, target_type, key),
            ).fetchone()
            if existing:
                db.execute(
                    "DELETE FROM follows WHERE follower_id=? AND target_type=? AND target_key=?",
                    (follower_id, target_type, key),
                )
                following = False
            else:
                if target_type == "user":
                    blk = db.execute(
                        "SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
                        (follower_id, int(key), int(key), follower_id),
                    ).fetchone()
                    if blk:
                        raise PermissionError("Unable to follow this account.")
                db.execute(
                    "INSERT INTO follows(follower_id, target_type, target_key, created_at) VALUES(?,?,?,?)",
                    (follower_id, target_type, key, now),
                )
                following = True
                # Follow-for-follow ring check (> 15 follows in 10 minutes)
                recent = db.execute(
                    "SELECT COUNT(*) FROM follows WHERE follower_id=? AND created_at>=?", (follower_id, now - 600)
                ).fetchone()[0]
                if recent >= 15:
                    db.execute(
                        "INSERT INTO anti_gaming_signals(user_id, signal_type, score, details_json, created_at) VALUES(?,?,?,?,?)",
                        (follower_id, "follow_ring", 0.7, json.dumps({"follows_10m": recent}), now),
                    )
                if target_type == "user":
                    f_row = db.execute("SELECT handle FROM community_profiles WHERE user_id=?", (follower_id,)).fetchone()
                    self._emit_notification(
                        db,
                        user_id=int(key),
                        actor_id=follower_id,
                        event_type="follow",
                        title=f"@{f_row['handle'] if f_row else 'A trader'} started following you",
                        body="They will see your new chart ideas and updates in their Following feed.",
                        url_path=f"/app?community_profile={f_row['handle']}" if f_row else "/app",
                    )
            cnt = db.execute(
                "SELECT COUNT(*) FROM follows WHERE target_type=? AND target_key=?", (target_type, key)
            ).fetchone()[0]
            return {"target_type": target_type, "target_key": key, "following": following, "followers_count": int(cnt)}

    def toggle_block(self, blocker_id: int, blocked_id: int) -> dict[str, Any]:
        if blocker_id == blocked_id:
            raise ValueError("Cannot block yourself.")
        now = int(time.time())
        with self._lock, self._db() as db:
            existing = db.execute(
                "SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=?", (blocker_id, blocked_id)
            ).fetchone()
            if existing:
                db.execute("DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?", (blocker_id, blocked_id))
                return {"blocked": False, "user_id": blocked_id}
            db.execute("INSERT INTO user_blocks(blocker_id, blocked_id, created_at) VALUES(?,?,?)", (blocker_id, blocked_id, now))
            # Automatically sever mutual user follows
            db.execute(
                "DELETE FROM follows WHERE target_type='user' AND ((follower_id=? AND target_key=?) OR (follower_id=? AND target_key=?))",
                (blocker_id, str(blocked_id), blocked_id, str(blocker_id)),
            )
            return {"blocked": True, "user_id": blocked_id}

    # ── Reports, Moderation Queue, Appeals & Nigerian SEC Reviews ─────────────

    def create_report(self, *, reporter_id: int, target_type: str, target_id: str, reason_code: str, notes: str = "") -> dict[str, Any]:
        if target_type not in ("post", "comment", "user", "snapshot"):
            raise ValueError("Invalid target_type")
        if reason_code not in REPORT_REASONS:
            raise ValueError("Invalid reason_code")
        now = int(time.time())
        with self._lock, self._db() as db:
            cur = db.execute(
                "INSERT INTO reports(reporter_id, target_type, target_id, reason_code, notes, created_at) VALUES(?,?,?,?,?,?)",
                (reporter_id, target_type, target_id, reason_code, notes.strip()[:500], now),
            )
            rid = int(cur.lastrowid)
            # Auto-escalate post to Nigerian SEC review if >= 2 unique reporters flag promised_returns_sec or scam_or_signal_selling
            if target_type == "post" and reason_code in ("promised_returns_sec", "scam_or_signal_selling"):
                n_rep = db.execute(
                    """SELECT COUNT(DISTINCT reporter_id) FROM reports
                       WHERE target_type='post' AND target_id=? AND status='open'
                         AND reason_code IN ('promised_returns_sec','scam_or_signal_selling')""",
                    (target_id,),
                ).fetchone()[0]
                if n_rep >= 2:
                    db.execute("UPDATE posts SET moderation_state='sec_hold', updated_at=? WHERE id=? AND moderation_state='published'", (now, target_id))
                    db.execute("DELETE FROM posts_fts WHERE post_id=?", (target_id,))
                    db.execute(
                        """INSERT OR IGNORE INTO compliance_reviews(
                            post_id, jurisdiction, trigger_source, matched_rules_json, risk_score, decision, created_at
                        ) VALUES(?,?,?,?,?,?,?)""",
                        (target_id, "NG_SEC", "user_report", json.dumps([{"rule": reason_code, "reports": int(n_rep)}]), 0.8, "pending", now),
                    )
            return {"id": rid, "status": "open"}

    def get_mod_queue(self) -> dict[str, Any]:
        with self._db() as db:
            open_reports = [
                dict(r)
                for r in db.execute(
                    """SELECT r.*, pr.handle AS reporter_handle
                       FROM reports r JOIN community_profiles pr ON pr.user_id = r.reporter_id
                       WHERE r.status='open' ORDER BY r.created_at ASC LIMIT 100"""
                ).fetchall()
            ]
            sec_holds = []
            for r in db.execute(
                """SELECT cr.*, po.title, po.body, po.symbol, po.timeframe, po.post_type, po.snapshot_id,
                          pr.handle AS author_handle, pr.display_name AS author_name, pr.user_id AS author_id
                   FROM compliance_reviews cr
                   JOIN posts po ON po.id = cr.post_id
                   JOIN community_profiles pr ON pr.user_id = po.author_id
                   WHERE cr.decision='pending'
                   ORDER BY cr.created_at ASC LIMIT 100"""
            ).fetchall():
                d = dict(r)
                d["matched_rules"] = json.loads(d.pop("matched_rules_json", "[]") or "[]")
                sec_holds.append(d)
            unsuggested = [
                dict(r)
                for r in db.execute(
                    """SELECT po.id, po.title, po.body, po.symbol, po.timeframe, po.created_at,
                              pr.handle AS author_handle, pr.user_id AS author_id
                       FROM posts po JOIN community_profiles pr ON pr.user_id = po.author_id
                       WHERE po.moderation_state='unsuggested'
                       ORDER BY po.created_at DESC LIMIT 50"""
                ).fetchall()
            ]
            appeals = [
                dict(r)
                for r in db.execute(
                    """SELECT ma.*, pr.handle AS target_handle
                       FROM moderation_actions ma JOIN community_profiles pr ON pr.user_id = ma.target_user_id
                       WHERE ma.appeal_status='pending'
                       ORDER BY ma.created_at ASC LIMIT 50"""
                ).fetchall()
            ]
            anti_gaming = [
                dict(r)
                for r in db.execute(
                    """SELECT ag.*, pr.handle AS user_handle
                       FROM anti_gaming_signals ag JOIN community_profiles pr ON pr.user_id = ag.user_id
                       WHERE ag.resolved=0
                       ORDER BY ag.created_at DESC LIMIT 50"""
                ).fetchall()
            ]
            return {
                "reports": open_reports,
                "sec_holds": sec_holds,
                "unsuggested": unsuggested,
                "appeals": appeals,
                "anti_gaming": anti_gaming,
            }

    def apply_mod_action(
        self,
        *,
        actor_id: int,
        actor_is_admin: bool,
        target_type: str,
        target_id: str,
        action: str,
        reason: str,
        suspend_days: int = 7,
        report_id: Optional[int] = None,
    ) -> dict[str, Any]:
        if action not in MOD_ACTIONS:
            raise ValueError("Invalid moderation action")
        if not reason.strip():
            raise ValueError("A moderation reason is required for the audit log.")
        if action == "suspend_social" and suspend_days > 7 and not actor_is_admin:
            raise PermissionError("Suspensions longer than 7 days require an Admin.")
        now = int(time.time())
        expires_at = (now + suspend_days * 86400) if (action == "suspend_social" and suspend_days > 0) else None

        with self._lock, self._db() as db:
            target_user_id: Optional[int] = None
            if target_type == "post":
                row = db.execute("SELECT author_id, post_type, symbol, title, body, visibility FROM posts WHERE id=?", (target_id,)).fetchone()
                if not row:
                    raise LookupError("Post not found")
                target_user_id = int(row["author_id"])
                if action == "hide":
                    db.execute("UPDATE posts SET moderation_state='hidden', updated_at=? WHERE id=?", (now, target_id))
                    db.execute("DELETE FROM posts_fts WHERE post_id=?", (target_id,))
                elif action == "unsuggest":
                    db.execute("UPDATE posts SET moderation_state='unsuggested', updated_at=? WHERE id=?", (now, target_id))
                elif action in ("unhide", "restore"):
                    db.execute("UPDATE posts SET moderation_state='published', updated_at=? WHERE id=?", (now, target_id))
                    if row["visibility"] == "public":
                        self._sync_fts(db, target_id, row["post_type"], row["symbol"], row["title"], row["body"], True)
                elif action == "editors_pick":
                    db.execute("UPDATE posts SET is_editors_pick=1, moderation_state='published', updated_at=? WHERE id=?", (now, target_id))
                    self._award_rep(db, target_user_id, REP_POINTS["editors_pick"], "editors_pick", "post", target_id)
                elif action == "unpick_editors":
                    db.execute("UPDATE posts SET is_editors_pick=0, updated_at=? WHERE id=?", (now, target_id))
            elif target_type == "comment":
                row = db.execute("SELECT author_id, post_id FROM comments WHERE id=?", (target_id,)).fetchone()
                if not row:
                    raise LookupError("Comment not found")
                target_user_id = int(row["author_id"])
                if action == "hide":
                    db.execute("UPDATE comments SET moderation_state='hidden', updated_at=? WHERE id=?", (now, target_id))
                elif action in ("unhide", "restore"):
                    db.execute("UPDATE comments SET moderation_state='published', updated_at=? WHERE id=?", (now, target_id))
                c_cnt = db.execute("SELECT COUNT(*) FROM comments WHERE post_id=? AND moderation_state='published'", (row["post_id"],)).fetchone()[0]
                db.execute("UPDATE posts SET comments_count=? WHERE id=?", (int(c_cnt), row["post_id"]))
            elif target_type == "user":
                target_user_id = int(target_id)
                if action == "warn":
                    self._award_rep(db, target_user_id, REP_POINTS["mod_warn"], "mod_warn", "user", str(target_user_id))
                elif action == "suspend_social":
                    db.execute(
                        "UPDATE community_profiles SET social_status='suspended', suspended_until=?, updated_at=? WHERE user_id=?",
                        (expires_at, now, target_user_id),
                    )
                    self._award_rep(db, target_user_id, REP_POINTS["anti_gaming_penalty"], "suspend_social", "user", str(target_user_id))
                elif action == "unsuspend":
                    db.execute(
                        "UPDATE community_profiles SET social_status='active', suspended_until=NULL, updated_at=? WHERE user_id=?",
                        (now, target_user_id),
                    )
            elif target_type == "snapshot":
                row = db.execute("SELECT author_id, storage_key FROM snapshots WHERE id=?", (target_id,)).fetchone()
                if not row:
                    raise LookupError("Snapshot not found")
                target_user_id = int(row["author_id"])
                if action == "hide":
                    db.execute("UPDATE snapshots SET visibility='deleted' WHERE id=?", (target_id,))
                    self.storage.delete(row["storage_key"])

            assert target_user_id is not None
            cur = db.execute(
                """INSERT INTO moderation_actions(
                    actor_id, target_user_id, target_type, target_id, action, reason, expires_at, created_at
                ) VALUES(?,?,?,?,?,?,?,?)""",
                (actor_id, target_user_id, target_type, target_id, action, reason.strip()[:500], expires_at, now),
            )
            action_id = int(cur.lastrowid)
            if report_id:
                db.execute("UPDATE reports SET status='actioned', assigned_to=?, resolved_at=? WHERE id=?", (actor_id, now, int(report_id)))
            if action in ("hide", "unsuggest", "warn", "suspend_social"):
                self._emit_notification(
                    db,
                    user_id=target_user_id,
                    actor_id=actor_id,
                    event_type="mod_notice",
                    title=f"Moderation notice: {action.replace('_', ' ')}",
                    body=f"{reason.strip()[:180]} (You may appeal from Community settings.)",
                    url_path="/app?community_tab=mine",
                )
            return {"id": action_id, "action": action, "target_type": target_type, "target_id": target_id}

    def dismiss_report(self, report_id: int, actor_id: int) -> None:
        now = int(time.time())
        with self._lock, self._db() as db:
            db.execute("UPDATE reports SET status='dismissed', assigned_to=?, resolved_at=? WHERE id=?", (actor_id, now, int(report_id)))

    def submit_appeal(self, action_id: int, user_id: int, appeal_text: str) -> dict[str, Any]:
        text = appeal_text.strip()[:1000]
        if len(text) < 10:
            raise ValueError("Please explain your appeal in at least 10 characters.")
        with self._lock, self._db() as db:
            row = db.execute("SELECT * FROM moderation_actions WHERE id=?", (int(action_id),)).fetchone()
            if not row or int(row["target_user_id"]) != int(user_id):
                raise LookupError("Moderation action not found")
            if row["appeal_status"] != "none":
                raise ValueError("An appeal has already been filed for this action.")
            db.execute("UPDATE moderation_actions SET appeal_text=?, appeal_status='pending' WHERE id=?", (text, int(action_id)))
            return {"id": int(action_id), "appeal_status": "pending"}

    def decide_appeal(self, action_id: int, actor_id: int, approved: bool, notes: str) -> dict[str, Any]:
        now = int(time.time())
        status = "approved" if approved else "denied"
        with self._lock, self._db() as db:
            row = db.execute("SELECT * FROM moderation_actions WHERE id=?", (int(action_id),)).fetchone()
            if not row:
                raise LookupError("Moderation action not found")
            db.execute("UPDATE moderation_actions SET appeal_status=? WHERE id=?", (status, int(action_id)))
            if approved:
                if row["target_type"] == "post":
                    db.execute("UPDATE posts SET moderation_state='published', updated_at=? WHERE id=?", (now, row["target_id"]))
                elif row["target_type"] == "user" and row["action"] == "suspend_social":
                    db.execute("UPDATE community_profiles SET social_status='active', suspended_until=NULL, updated_at=? WHERE user_id=?", (now, row["target_user_id"]))
            self._emit_notification(
                db,
                user_id=int(row["target_user_id"]),
                actor_id=actor_id,
                event_type="appeal_decision",
                title=f"Your moderation appeal was {status}",
                body=notes.strip()[:180] or f"Appeal {status}.",
                url_path="/app?community_tab=mine",
            )
            return {"id": int(action_id), "appeal_status": status}

    def decide_sec_review(self, post_id: str, reviewer_id: int, decision: str, notes: str) -> dict[str, Any]:
        if decision not in ("approved_educational", "edit_required", "rejected_noncompliant"):
            raise ValueError("Invalid Nigerian SEC compliance decision")
        now = int(time.time())
        with self._lock, self._db() as db:
            post = db.execute("SELECT * FROM posts WHERE id=?", (post_id,)).fetchone()
            if not post:
                raise LookupError("Post not found")
            db.execute(
                """UPDATE compliance_reviews
                   SET decision=?, reviewer_id=?, decision_notes=?, reviewed_at=?
                   WHERE post_id=?""",
                (decision, reviewer_id, notes.strip()[:600], now, post_id),
            )
            if decision == "approved_educational":
                db.execute("UPDATE posts SET moderation_state='published', updated_at=? WHERE id=?", (now, post_id))
                if post["visibility"] == "public":
                    self._sync_fts(db, post_id, post["post_type"], post["symbol"], post["title"], post["body"], True)
                msg = "Your post passed educational compliance review and is now live."
            elif decision == "edit_required":
                # Remains in sec_hold so author can edit wording and resubmit
                msg = f"Edit requested for Nigerian SEC educational compliance: {notes.strip()[:160]}"
            else:
                db.execute("UPDATE posts SET moderation_state='hidden', updated_at=? WHERE id=?", (now, post_id))
                db.execute("DELETE FROM posts_fts WHERE post_id=?", (post_id,))
                self._award_rep(db, int(post["author_id"]), REP_POINTS["sec_rejected"], "sec_rejected", "post", post_id)
                msg = f"Post declined under Nigerian SEC educational compliance policy: {notes.strip()[:160]}"

            self._emit_notification(
                db,
                user_id=int(post["author_id"]),
                actor_id=reviewer_id,
                post_id=post_id,
                event_type="sec_review",
                title="Compliance review update",
                body=msg,
                url_path=f"/i/{post_id}",
            )
            return {"post_id": post_id, "decision": decision}

    # ── Integrated Feature Feedback: Status, Merge, Promote, Ship, Dashboard ──

    def change_feature_status(
        self,
        *,
        post_id: str,
        new_status: str,
        actor_id: int,
        note: str = "",
    ) -> dict[str, Any]:
        if new_status not in FEATURE_STATUSES:
            raise ValueError("Invalid feature status")
        if new_status == "not_planned" and len(note.strip()) < 10:
            raise ValueError("Declining a feature request ('Not Planned') requires an official reason (at least 10 characters).")
        now = int(time.time())
        with self._lock, self._db() as db:
            post = db.execute("SELECT * FROM posts WHERE id=? AND post_type='feature'", (post_id,)).fetchone()
            fm = db.execute("SELECT * FROM feature_meta WHERE post_id=?", (post_id,)).fetchone()
            if not post or not fm:
                raise LookupError("Feature request not found")
            old_status = fm["status"]
            if old_status == new_status:
                return self._load_post_full(db, post_id, viewer_id=actor_id)  # type: ignore
            first_reply = fm["first_builder_reply_at"] or now
            decline_reason = note.strip()[:500] if new_status == "not_planned" else fm["decline_reason"]
            shipped_at = now if new_status == "shipped" else fm["shipped_at"]
            db.execute(
                """UPDATE feature_meta
                   SET status=?, decline_reason=?, first_builder_reply_at=?, shipped_at=?
                   WHERE post_id=?""",
                (new_status, decline_reason, first_reply, shipped_at, post_id),
            )
            db.execute(
                "INSERT INTO status_history(post_id, from_status, to_status, changed_by, note, created_at) VALUES(?,?,?,?,?,?)",
                (post_id, old_status, new_status, actor_id, note.strip()[:500], now),
            )
            # Award +10 rep first time a feature reaches 'planned'
            if new_status == "planned" and old_status != "planned":
                already = db.execute(
                    "SELECT 1 FROM reputation_events WHERE user_id=? AND reason='feature_planned' AND ref_id=?",
                    (post["author_id"], post_id),
                ).fetchone()
                if not already:
                    self._award_rep(db, int(post["author_id"]), REP_POINTS["feature_planned"], "feature_planned", "post", post_id)

            # Pin official explanation comment when declining
            if new_status == "not_planned" and note.strip():
                cid = _new_id(10)
                db.execute(
                    "INSERT INTO comments(id, post_id, author_id, body, is_official_reply, created_at, updated_at) VALUES(?,?,?,?,1,?,?)",
                    (cid, post_id, actor_id, f"Official status update (Not Planned): {note.strip()}", now, now),
                )
                db.execute("UPDATE feature_meta SET official_response_comment_id=? WHERE post_id=?", (cid, post_id))
                c_cnt = db.execute("SELECT COUNT(*) FROM comments WHERE post_id=? AND moderation_state='published'", (post_id,)).fetchone()[0]
                db.execute("UPDATE posts SET comments_count=? WHERE id=?", (int(c_cnt), post_id))

            # Notify all voters & author of status change
            label = new_status.replace("_", " ").title()
            recipients = {int(post["author_id"])}
            for r in db.execute("SELECT user_id FROM votes WHERE target_type='post' AND target_id=?", (post_id,)).fetchall():
                recipients.add(int(r["user_id"]))
            for rid in recipients - {actor_id}:
                self._emit_notification(
                    db,
                    user_id=rid,
                    actor_id=actor_id,
                    post_id=post_id,
                    event_type="feature_status",
                    title=f"Feature moved to {label}: {post['title'][:70]}",
                    body=note.strip()[:160] or f"Status updated from {old_status.replace('_', ' ')} to {label}.",
                    url_path=f"/i/{post_id}",
                )
            return self._load_post_full(db, post_id, viewer_id=actor_id)  # type: ignore

    def merge_duplicate_feature(self, *, source_id: str, target_id: str, actor_id: int, note: str = "") -> dict[str, Any]:
        """Merge duplicate feature request `source_id` into canonical `target_id` with exact vote deduplication."""
        if source_id == target_id:
            raise ValueError("Cannot merge a feature request into itself.")
        now = int(time.time())
        with self._lock, self._db() as db:
            src = db.execute("SELECT * FROM posts WHERE id=? AND post_type='feature'", (source_id,)).fetchone()
            tgt = db.execute("SELECT * FROM posts WHERE id=? AND post_type='feature'", (target_id,)).fetchone()
            if not src or not tgt:
                raise LookupError("Both source and target must be feature requests.")
            if tgt["moderation_state"] == "merged":
                raise ValueError("Target feature has already been merged into another request.")
            if src["moderation_state"] == "merged":
                raise ValueError("Source feature is already merged.")

            # Move unique votes from source -> target (deduplicating users who voted on both!)
            src_votes = db.execute(
                "SELECT user_id, weight_at_vote, fingerprint_hash, created_at FROM votes WHERE target_type='post' AND target_id=?",
                (source_id,),
            ).fetchall()
            moved = 0
            deduped = 0
            src_voters: set[int] = {int(src["author_id"])}
            for v in src_votes:
                uid = int(v["user_id"])
                src_voters.add(uid)
                exists_on_tgt = db.execute(
                    "SELECT 1 FROM votes WHERE target_type='post' AND target_id=? AND user_id=?",
                    (target_id, uid),
                ).fetchone()
                if exists_on_tgt:
                    deduped += 1
                else:
                    db.execute(
                        """INSERT INTO votes(target_type, target_id, user_id, vote_kind, weight_at_vote, fingerprint_hash, merged_from_post_id, created_at)
                           VALUES('post',?,?, 'upvote', ?,?,?,?)""",
                        (target_id, uid, v["weight_at_vote"], v["fingerprint_hash"], source_id, v["created_at"]),
                    )
                    moved += 1
            db.execute("DELETE FROM votes WHERE target_type='post' AND target_id=?", (source_id,))

            # Recompute canonical counts cleanly from SUM
            agg = db.execute(
                "SELECT COUNT(*) AS n, COALESCE(SUM(weight_at_vote),0) AS w FROM votes WHERE target_type='post' AND target_id=?",
                (target_id,),
            ).fetchone()
            new_cnt, new_w = int(agg["n"]), float(agg["w"])
            hot = compute_hot_score(new_cnt, int(tgt["comments_count"]), int(tgt["created_at"]))
            db.execute("UPDATE posts SET votes_count=?, hot_score=?, updated_at=? WHERE id=?", (new_cnt, hot, now, target_id))
            db.execute("UPDATE feature_meta SET weighted_vote_score=? WHERE post_id=?", (new_w, target_id))

            # Mark source merged & remove from FTS
            db.execute("UPDATE posts SET moderation_state='merged', votes_count=0, updated_at=? WHERE id=?", (now, source_id))
            db.execute(
                "UPDATE feature_meta SET merged_into_post_id=?, first_builder_reply_at=COALESCE(first_builder_reply_at, ?) WHERE post_id=?",
                (target_id, now, source_id),
            )
            db.execute("DELETE FROM posts_fts WHERE post_id=?", (source_id,))
            db.execute(
                "INSERT INTO status_history(post_id, from_status, to_status, changed_by, note, created_at) VALUES(?,?,?,?,?,?)",
                (target_id, "merged_in", "merged_in", actor_id, f"Merged duplicate #{source_id} (+{moved} unique votes, {deduped} overlapping). {note}".strip(), now),
            )

            for rid in src_voters - {actor_id}:
                self._emit_notification(
                    db,
                    user_id=rid,
                    actor_id=actor_id,
                    post_id=target_id,
                    event_type="feature_merged",
                    title=f"Your feature vote was merged into: {tgt['title'][:65]}",
                    body=f"Combined duplicate requests so all {new_cnt} votes count together.",
                    url_path=f"/i/{target_id}",
                )
            return {
                "source_id": source_id,
                "target_id": target_id,
                "votes_moved": moved,
                "votes_deduped": deduped,
                "target_votes_count": new_cnt,
            }

    def promote_to_feature(
        self,
        *,
        source_type: str,
        source_id: str,
        actor_id: int,
        title: str,
        body: Optional[str] = None,
    ) -> dict[str, Any]:
        """Convert any community idea, mind, or comment into a feature request crediting the original author."""
        if source_type not in ("post", "comment"):
            raise ValueError("source_type must be 'post' or 'comment'")
        with self._db() as db:
            if source_type == "post":
                row = db.execute("SELECT author_id, body, symbol, timeframe, snapshot_id FROM posts WHERE id=?", (source_id,)).fetchone()
                if not row:
                    raise LookupError("Source post not found")
                orig_author = int(row["author_id"])
                orig_body = body or row["body"]
                symbol, tf, snap = row["symbol"], row["timeframe"], row["snapshot_id"]
            else:
                row = db.execute(
                    """SELECT c.author_id, c.body, p.symbol, p.timeframe, p.snapshot_id
                       FROM comments c JOIN posts p ON p.id=c.post_id WHERE c.id=?""",
                    (source_id,),
                ).fetchone()
                if not row:
                    raise LookupError("Source comment not found")
                orig_author = int(row["author_id"])
                orig_body = body or row["body"]
                symbol, tf, snap = row["symbol"], row["timeframe"], None

        created = self.create_post(
            author_id=orig_author,
            post_type="feature",
            title=title.strip()[:140],
            body=orig_body.strip()[:4000],
            symbol=symbol or "",
            timeframe=tf or "",
            snapshot_id=snap,
            visibility="public",
            moderation_state="published",
            context_snapshot={"promoted_from": f"{source_type}:{source_id}"},
            promoted_from_type=source_type,
            promoted_from_id=source_id,
            promoted_by_user_id=actor_id,
        )
        with self._lock, self._db() as db:
            self._emit_notification(
                db,
                user_id=orig_author,
                actor_id=actor_id,
                post_id=created["id"],
                event_type="promoted_to_feature",
                title="Your community input was promoted to a Feature Request!",
                body=title.strip()[:160],
                url_path=f"/i/{created['id']}",
            )
        return created

    def ship_feature(
        self,
        *,
        post_id: str,
        actor_id: int,
        version_tag: str,
        summary_md: str,
    ) -> dict[str, Any]:
        """Atomically mark feature Shipped, publish Changelog + 'You asked, we built' card, award badge & rep, notify all voters & commenters."""
        now = int(time.time())
        changelog_id = _new_id(10)
        builder_post_id = _new_id(10)
        with self._lock, self._db() as db:
            post = db.execute("SELECT * FROM posts WHERE id=? AND post_type='feature'", (post_id,)).fetchone()
            fm = db.execute("SELECT * FROM feature_meta WHERE post_id=?", (post_id,)).fetchone()
            if not post or not fm:
                raise LookupError("Feature request not found")
            orig_author_id = int(post["author_id"])
            author_prof = db.execute("SELECT handle, display_name FROM community_profiles WHERE user_id=?", (orig_author_id,)).fetchone()
            a_handle = f"@{author_prof['handle']}" if author_prof else "a community member"

            # 1. Create "You asked, we built" card in Builders' Corner & main feed
            card_title = f"You asked, we built: {post['title'][:100]}"
            card_body = (
                f"Shipped in **{version_tag.strip()}** — originally requested by {a_handle} "
                f"with **{post['votes_count']} community votes**.\n\n{summary_md.strip()}"
            )
            db.execute(
                """INSERT INTO posts(
                    id, post_type, author_id, symbol, timeframe, direction, category,
                    title, body, visibility, moderation_state, hot_score, created_at, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    builder_post_id, "builder_update", actor_id, "", "", "neutral", "general",
                    card_title[:140], card_body, "public", "published",
                    compute_hot_score(5, 0, now, editors_pick=True), now, now,
                ),
            )
            self._sync_fts(db, builder_post_id, "builder_update", "", card_title, card_body, True)

            # 2. Create changelog entry
            db.execute(
                "INSERT INTO changelogs(id, version_tag, title, summary_md, builder_post_id, author_id, published_at) VALUES(?,?,?,?,?,?,?)",
                (changelog_id, version_tag.strip()[:40], card_title[:140], summary_md.strip(), builder_post_id, actor_id, now),
            )

            # 3. Update feature_meta & status_history
            old_status = fm["status"]
            db.execute(
                """UPDATE feature_meta
                   SET status='shipped', linked_changelog_id=?, first_builder_reply_at=COALESCE(first_builder_reply_at, ?), shipped_at=?
                   WHERE post_id=?""",
                (changelog_id, now, now, post_id),
            )
            db.execute(
                "INSERT INTO status_history(post_id, from_status, to_status, changed_by, note, created_at) VALUES(?,?,?,?,?,?)",
                (post_id, old_status, "shipped", actor_id, f"Shipped in {version_tag.strip()}: {summary_md.strip()[:200]}", now),
            )

            # 4. Award "Shaped the product" badge & +50 rep to original author (idempotent)
            already_shipped_rep = db.execute(
                "SELECT 1 FROM reputation_events WHERE user_id=? AND reason='feature_shipped' AND ref_id=?",
                (orig_author_id, post_id),
            ).fetchone()
            if not already_shipped_rep:
                db.execute(
                    "UPDATE community_profiles SET shaped_product_count = shaped_product_count + 1, updated_at=? WHERE user_id=?",
                    (now, orig_author_id),
                )
                self._award_rep(db, orig_author_id, REP_POINTS["feature_shipped"], "feature_shipped", "post", post_id)

            # 5. Notify ALL voters AND commenters
            recipients: set[int] = {orig_author_id}
            for r in db.execute("SELECT user_id FROM votes WHERE target_type='post' AND target_id=?", (post_id,)).fetchall():
                recipients.add(int(r["user_id"]))
            for r in db.execute("SELECT DISTINCT author_id FROM comments WHERE post_id=? AND moderation_state='published'", (post_id,)).fetchall():
                recipients.add(int(r["author_id"]))
            for rid in recipients - {actor_id}:
                self._emit_notification(
                    db,
                    user_id=rid,
                    actor_id=actor_id,
                    post_id=builder_post_id,
                    event_type="feature_shipped",
                    title=f"Shipped ({version_tag.strip()}): {post['title'][:70]}",
                    body="You asked, we built it! Tap to read the release note.",
                    url_path=f"/i/{builder_post_id}",
                )

            return {
                "feature_id": post_id,
                "changelog_id": changelog_id,
                "builder_post_id": builder_post_id,
                "notified_count": len(recipients - {actor_id}),
                "author_awarded_badge": not bool(already_shipped_rep),
            }

    def get_builders_dashboard(self, *, sort: str = "weighted", status_filter: str = "") -> dict[str, Any]:
        now = int(time.time())
        with self._db() as db:
            where = ["po.post_type = 'feature'", "po.moderation_state = 'published'"]
            params: list[Any] = []
            if status_filter and status_filter in FEATURE_STATUSES:
                where.append("fm.status = ?")
                params.append(status_filter)
            order_map = {
                "votes": "po.votes_count DESC, po.created_at DESC",
                "recency": "po.created_at DESC",
                "sla": "CASE WHEN fm.first_builder_reply_at IS NULL THEN 0 ELSE 1 END ASC, fm.sla_due_at ASC",
                "weighted": "fm.weighted_vote_score DESC, po.votes_count DESC",
            }
            order_by = order_map.get(sort, order_map["weighted"])
            rows = db.execute(
                f"""SELECT po.id, po.title, po.body, po.symbol, po.timeframe, po.votes_count, po.comments_count, po.created_at,
                           fm.status, fm.weighted_vote_score, fm.sla_due_at, fm.first_builder_reply_at,
                           fm.decline_reason, fm.context_snapshot_json, fm.external_issue_ref, fm.linked_changelog_id,
                           pr.handle AS author_handle, pr.display_name AS author_name
                    FROM posts po
                    JOIN feature_meta fm ON fm.post_id = po.id
                    JOIN community_profiles pr ON pr.user_id = po.author_id
                    WHERE {' AND '.join(where)}
                    ORDER BY {order_by}
                    LIMIT 200""",
                params,
            ).fetchall()
            items = []
            sla_breaches = 0
            sla_warning = 0
            for r in rows:
                unanswered = r["first_builder_reply_at"] is None
                hours_left = round((int(r["sla_due_at"]) - now) / 3600.0, 1) if unanswered else None
                breached = unanswered and int(r["sla_due_at"]) < now
                if breached:
                    sla_breaches += 1
                elif unanswered and hours_left is not None and hours_left <= 48:
                    sla_warning += 1
                items.append({
                    "id": r["id"],
                    "title": r["title"],
                    "body": r["body"][:280],
                    "symbol": r["symbol"],
                    "timeframe": r["timeframe"],
                    "status": r["status"],
                    "votes_count": r["votes_count"],
                    "weighted_vote_score": round(float(r["weighted_vote_score"]), 2),
                    "comments_count": r["comments_count"],
                    "author_handle": r["author_handle"],
                    "author_name": r["author_name"],
                    "created_at": r["created_at"],
                    "sla_due_at": r["sla_due_at"],
                    "first_builder_reply_at": r["first_builder_reply_at"],
                    "sla_hours_left": hours_left,
                    "sla_breached": breached,
                    "external_issue_ref": r["external_issue_ref"],
                    "context": json.loads(r["context_snapshot_json"] or "{}"),
                })
            return {
                "items": items,
                "summary": {
                    "total": len(items),
                    "sla_breaches": sla_breaches,
                    "sla_warning_48h": sla_warning,
                },
            }

    def export_features(self, fmt: str = "json", status_filter: str = "") -> tuple[str, str]:
        data = self.get_builders_dashboard(sort="weighted", status_filter=status_filter)["items"]
        if fmt == "csv":
            buf = io.StringIO()
            w = csv.writer(buf)
            w.writerow(["id", "status", "votes", "weighted_score", "title", "author", "symbol", "timeframe", "sla_breached", "external_ref"])
            for it in data:
                w.writerow([
                    it["id"], it["status"], it["votes_count"], it["weighted_vote_score"],
                    it["title"], f"@{it['author_handle']}", it["symbol"], it["timeframe"],
                    it["sla_breached"], it["external_issue_ref"],
                ])
            return buf.getvalue(), "text/csv"
        if fmt == "github":
            issues = [
                {
                    "title": f"[Community #{it['id']}] {it['title']}",
                    "body": (
                        f"Requested by @{it['author_handle']} · Votes: {it['votes_count']} "
                        f"(weighted {it['weighted_vote_score']})\n\n{it['body']}\n\n"
                        f"Context: `{json.dumps(it['context'])}`"
                    ),
                    "labels": ["community-feature", f"status:{it['status']}"],
                }
                for it in data
            ]
            return json.dumps(issues, indent=2), "application/json"
        return json.dumps(data, indent=2), "application/json"

    # ── Notifications & Success Metrics ───────────────────────────────────────

    def get_notifications(self, user_id: int, limit: int = 30) -> dict[str, Any]:
        with self._db() as db:
            rows = db.execute(
                "SELECT * FROM community_notifications WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
                (user_id, max(1, min(100, int(limit)))),
            ).fetchall()
            unread = db.execute(
                "SELECT COUNT(*) FROM community_notifications WHERE user_id=? AND is_read=0", (user_id,)
            ).fetchone()[0]
            return {"unread": int(unread), "items": [dict(r) for r in rows]}

    def mark_notifications_read(self, user_id: int) -> None:
        with self._lock, self._db() as db:
            db.execute("UPDATE community_notifications SET is_read=1 WHERE user_id=? AND is_read=0", (user_id,))

    def get_metrics(self, days: int = 30) -> dict[str, Any]:
        now = int(time.time())
        since_w = now - 7 * 86400
        since_d = now - max(1, int(days)) * 86400
        with self._db() as db:
            wap = db.execute(
                "SELECT COUNT(DISTINCT author_id) FROM posts WHERE created_at>=? AND moderation_state!='removed'",
                (since_w,),
            ).fetchone()[0]
            ideas_by_symbol = [
                {"symbol": r["symbol"], "count": int(r["n"])}
                for r in db.execute(
                    """SELECT symbol, COUNT(*) AS n FROM posts
                       WHERE post_type IN ('idea','mind') AND symbol!='' AND moderation_state='published' AND created_at>=?
                       GROUP BY symbol ORDER BY n DESC LIMIT 10""",
                    (since_d,),
                ).fetchall()
            ]
            pub_total = db.execute(
                "SELECT COUNT(*) FROM posts WHERE moderation_state IN ('published','unsuggested') AND created_at>=?",
                (since_d,),
            ).fetchone()[0]
            rep_actioned = db.execute(
                "SELECT COUNT(*) FROM reports WHERE status='actioned' AND created_at>=?", (since_d,)
            ).fetchone()[0]
            # Builder SLA & Response Time
            feat_rows = db.execute(
                """SELECT po.created_at, fm.first_builder_reply_at, fm.sla_due_at, fm.status
                   FROM posts po JOIN feature_meta fm ON fm.post_id=po.id
                   WHERE po.post_type='feature' AND po.moderation_state='published' AND po.created_at>=?""",
                (since_d,),
            ).fetchall()
            resp_hours = sorted(
                (int(r["first_builder_reply_at"]) - int(r["created_at"])) / 3600.0
                for r in feat_rows if r["first_builder_reply_at"] is not None
            )
            median_resp_h = round(resp_hours[len(resp_hours) // 2], 1) if resp_hours else None
            within_sla = sum(
                1 for r in feat_rows
                if r["first_builder_reply_at"] is not None and int(r["first_builder_reply_at"]) <= int(r["sla_due_at"])
            )
            sla_pct = round(100.0 * within_sla / len(resp_hours), 1) if resp_hours else None
            shipped_pct = round(
                100.0 * sum(1 for r in feat_rows if r["status"] == "shipped") / len(feat_rows), 1
            ) if feat_rows else 0.0
            snap_views = db.execute(
                "SELECT COUNT(*) AS n, COALESCE(SUM(views_count),0) AS v FROM snapshots WHERE created_at>=? AND visibility!='deleted'",
                (since_d,),
            ).fetchone()
            return {
                "window_days": days,
                "weekly_active_publishers": int(wap),
                "ideas_per_symbol": ideas_by_symbol,
                "report_rate_pct": round(100.0 * rep_actioned / max(1, int(pub_total)), 2),
                "median_builder_response_hours": median_resp_h,
                "sla_7d_compliance_pct": sla_pct,
                "voted_requests_shipped_pct": shipped_pct,
                "snapshots_created": int(snap_views["n"]),
                "snapshot_views": int(snap_views["v"]),
            }
