"""
PROTrader Community — FastAPI Router & Public OpenGraph Share Pages.

Isolated failure domain:
  - Controlled by COMMUNITY_ENABLED (default '1') and COMMUNITY_READ_ONLY (default '0').
  - Reads identity strictly via accounts_mod.user_from_request() (zero writes to accounts.db).
  - Never imports or calls any trading/execution module.
  - Emits optional fire-and-forget notifications via notify_mod when available.
"""
from __future__ import annotations

import base64
import hashlib
import html
import logging
import os
import re
import time
from typing import Any, Callable, Optional
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from community_rules import (
    HOUSE_RULES_SECTIONS,
    HOUSE_RULES_VERSION,
    RISK_DISCLAIMER,
    evaluate_comment,
    evaluate_post,
)
from community_store import (
    CommunityStore,
    LocalDiskVideoStorage,
    MAX_SNAPSHOT_BYTES,
    MAX_VIDEO_DURATION_SEC,
    detect_video_format,
)

log = logging.getLogger("community.api")

_DATA_URL_RE = re.compile(r"^data:image/(?:png|webp|jpeg);base64,", re.IGNORECASE)
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,24}$")


def _community_enabled() -> bool:
    return os.getenv("COMMUNITY_ENABLED", "1").strip() != "0"


def _community_read_only(store: CommunityStore) -> bool:
    if os.getenv("COMMUNITY_READ_ONLY", "0").strip() == "1":
        return True
    return store.storage.free_mb() < 200.0


def _same_origin(request: Request) -> None:
    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site and fetch_site not in ("same-origin", "none"):
        raise HTTPException(403, "Cross-origin request rejected.")
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        host = (request.headers.get("host") or "").strip()
        parsed = urlsplit(origin)
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.netloc
            or not host
            or parsed.netloc.lower() != host.lower()
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise HTTPException(403, "Cross-origin request rejected.")


def _ip_hint(request: Request) -> str:
    raw = ""
    if os.getenv("TRUST_CF_HEADERS", "0").strip() == "1":
        raw = (request.headers.get("cf-connecting-ip") or "").strip()
    if not raw and request.client and request.client.host:
        raw = str(request.client.host).strip()
    parts = raw.split(".")
    if len(parts) == 4 and all(p.isdigit() for p in parts):
        return f"{parts[0]}.{parts[1]}.{parts[2]}.*"
    return raw[:45]


def _fingerprint_hash(request: Request) -> str:
    ip = _ip_hint(request)
    ua = (request.headers.get("user-agent") or "")[:120]
    salt = os.getenv("COMMUNITY_FP_SALT", "protrader-community-v1")
    return hashlib.sha256(f"{salt}|{ip}|{ua}".encode("utf-8")).hexdigest()[:32]


def _public_origin(request: Request) -> str:
    env_url = os.getenv("APP_URL", "").strip().rstrip("/")
    if env_url:
        return env_url
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "https").split(",", 1)[0].strip()
    host = (request.headers.get("host") or "app.protraderacademy.company").strip()
    return f"{proto}://{host}"


def _fmt_utc(ts: int) -> str:
    return time.strftime("%d %b %Y · %H:%M UTC", time.gmtime(int(ts or 0)))


# ── Pydantic Request Schemas ──────────────────────────────────────────────────

class SnapshotCreateReq(BaseModel):
    image_base64: str = Field(..., min_length=32, max_length=2_400_000)
    symbol: str = Field(..., min_length=1, max_length=32)
    timeframe: str = Field(..., min_length=1, max_length=12)
    theme: str = Field(default="dark", max_length=12)
    width: int = Field(default=0, ge=0, le=8192)
    height: int = Field(default=0, ge=0, le=8192)
    stripped_account_info: bool = True
    stripped_order_labels: bool = True
    drawings_count: int = Field(default=0, ge=0, le=1000)
    indicators: list[str] = Field(default_factory=list)
    chart_timestamp: int = Field(default=0, ge=0)
    chart_price: Optional[float] = None
    workspace_state: Optional[dict[str, Any]] = None
    visibility: str = Field(default="public", max_length=16)


class PostPrecheckReq(BaseModel):
    post_type: str = Field(default="idea")
    title: str = Field(default="")
    body: str = Field(default="")
    symbol: str = Field(default="")
    timeframe: str = Field(default="")
    direction: str = Field(default="neutral")
    has_snapshot: bool = False
    drawings_count: int = 0
    indicators: list[str] = Field(default_factory=list)
    disclaimer_accepted: bool = True


class VideoUploadInitReq(BaseModel):
    mime_type: str = Field(default="video/webm", max_length=64)
    duration_sec: float = Field(default=0.0, ge=0.0, le=float(MAX_VIDEO_DURATION_SEC) + 5.0)
    trim_start_sec: float = Field(default=0.0, ge=0.0, le=float(MAX_VIDEO_DURATION_SEC))
    trim_end_sec: float = Field(default=0.0, ge=0.0, le=float(MAX_VIDEO_DURATION_SEC) + 5.0)
    width: int = Field(default=1920, ge=0, le=4096)
    height: int = Field(default=1080, ge=0, le=4096)
    byte_size: int = Field(default=0, ge=0)
    layout_mode: str = Field(default="corner", max_length=16)
    privacy_shield: bool = True
    symbol: str = Field(default="", max_length=32)
    timeframe: str = Field(default="", max_length=12)
    poster_snapshot_id: Optional[str] = None
    visibility: str = Field(default="public", max_length=16)


class VideoCompleteReq(BaseModel):
    byte_size: Optional[int] = Field(default=None, ge=0)
    duration_sec: Optional[float] = Field(default=None, ge=0.0, le=float(MAX_VIDEO_DURATION_SEC) + 5.0)
    trim_start_sec: Optional[float] = Field(default=None, ge=0.0)
    trim_end_sec: Optional[float] = Field(default=None, ge=0.0)
    width: Optional[int] = Field(default=None, ge=0, le=4096)
    height: Optional[int] = Field(default=None, ge=0, le=4096)
    poster_snapshot_id: Optional[str] = None


class PostCreateReq(BaseModel):
    post_type: str = Field(default="idea")
    title: str = Field(default="")
    body: str = Field(default="")
    symbol: str = Field(default="")
    timeframe: str = Field(default="")
    direction: str = Field(default="neutral")
    category: str = Field(default="general")
    snapshot_id: Optional[str] = None
    video_id: Optional[str] = None
    visibility: str = Field(default="public")
    disclaimer_accepted: bool = False
    chart_anchor_time: Optional[int] = None
    chart_anchor_price: Optional[float] = None
    drawings_count: int = 0
    indicators: list[str] = Field(default_factory=list)
    context_snapshot: Optional[dict[str, Any]] = None


class PostPatchReq(BaseModel):
    title: Optional[str] = None
    body: Optional[str] = None
    visibility: Optional[str] = None


class PostUpdateCreateReq(BaseModel):
    update_type: str
    body: str = Field(..., min_length=5, max_length=2000)
    snapshot_id: Optional[str] = None


class CommentCreateReq(BaseModel):
    body: str = Field(..., min_length=2, max_length=2000)
    parent_comment_id: Optional[str] = None
    is_official_reply: bool = False


class FollowReq(BaseModel):
    target_type: str
    target_key: str


class ReportCreateReq(BaseModel):
    target_type: str
    target_id: str
    reason_code: str
    notes: str = Field(default="", max_length=500)


class ProfilePatchReq(BaseModel):
    handle: Optional[str] = None
    display_name: Optional[str] = None
    bio: Optional[str] = None
    avatar_url: Optional[str] = None


class ModActionReq(BaseModel):
    target_type: str
    target_id: str
    action: str
    reason: str = Field(..., min_length=3, max_length=500)
    suspend_days: int = Field(default=7, ge=0, le=365)
    report_id: Optional[int] = None


class SecDecisionReq(BaseModel):
    decision: str
    notes: str = Field(default="", max_length=600)


class RoleAssignReq(BaseModel):
    user_id: int
    community_role: str
    is_product_team: Optional[bool] = None


class AppealCreateReq(BaseModel):
    action_id: int
    appeal_text: str = Field(..., min_length=10, max_length=1000)


class AppealDecisionReq(BaseModel):
    approved: bool
    notes: str = Field(default="", max_length=500)


class FeatureStatusReq(BaseModel):
    status: str
    note: str = Field(default="", max_length=500)


class FeatureMergeReq(BaseModel):
    target_id: str
    note: str = Field(default="", max_length=300)


class PromoteReq(BaseModel):
    source_type: str
    source_id: str
    title: str = Field(..., min_length=6, max_length=140)
    body: Optional[str] = None


class FeatureShipReq(BaseModel):
    version_tag: str = Field(..., min_length=1, max_length=40)
    summary_md: str = Field(..., min_length=10, max_length=4000)


# ── SSR Public Share HTML Renderers (XSS-safe) ────────────────────────────────

def _render_snapshot_html(snap: dict[str, Any], origin: str) -> str:
    sym = html.escape(snap["symbol"])
    tf = html.escape(snap["timeframe"].upper())
    author = html.escape(snap["author"]["display_name"])
    handle = html.escape(snap["author"]["handle"])
    img_abs = f"{origin}{snap['image_url']}"
    page_abs = f"{origin}{snap['url']}"
    ts = html.escape(_fmt_utc(snap["created_at"]))
    title = f"{sym} ({tf}) Chart Snapshot — PROTrader Community"
    desc = f"Shared by @{handle} on PROTrader. {RISK_DISCLAIMER}"
    privacy_badge = "Clean snapshot · Account & order labels stripped" if snap["stripped_order_labels"] else "Account details excluded"
    ws_badge = ""
    if snap.get("has_workspace_state"):
        pc = int(snap.get("panes_count") or 1)
        mc = int(snap.get("markups_count") or 0)
        ws_badge = f'<span class="pill" style="background:rgba(59,130,246,.14);color:var(--acc)">Full Workspace · {pc} chart{"s" if pc != 1 else ""} · {mc} markup{"s" if mc != 1 else ""}</span>'
    open_href = f"/app?snapshot={quote(snap['id'])}" if snap.get("has_workspace_state") else f"/app?sym={quote(snap['symbol'])}"
    open_cta = "Open &amp; Restore Workspace in PROTrader →" if snap.get("has_workspace_state") else f"Open {sym} in PROTrader →"
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>{title}</title>
<meta name="description" content="{html.escape(desc)}"/>
<meta property="og:type" content="article"/>
<meta property="og:title" content="{title}"/>
<meta property="og:description" content="{html.escape(desc)}"/>
<meta property="og:image" content="{html.escape(img_abs)}"/>
<meta property="og:url" content="{html.escape(page_abs)}"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="{title}"/>
<meta name="twitter:description" content="{html.escape(desc)}"/>
<meta name="twitter:image" content="{html.escape(img_abs)}"/>
<style>
  :root{{color-scheme:dark light;--bg:#0B1220;--card:#111A2E;--tx:#F1F5F9;--mut:#94A3B8;--bd:rgba(148,163,184,.18);--acc:#3B82F6;--ok:#10B981}}
  @media(prefers-color-scheme:light){{:root{{--bg:#F8FAFC;--card:#FFFFFF;--tx:#0F172A;--mut:#475569;--bd:rgba(15,23,42,.12);--acc:#1D4ED8;--ok:#047857}}}}
  *{{box-sizing:border-box}} body{{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:var(--bg);color:var(--tx);padding:20px}}
  .wrap{{max-width:1040px;margin:0 auto}} .hdr{{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}}
  .brand{{font-weight:700;font-size:16px;text-decoration:none;color:var(--tx)}} .brand b{{color:var(--acc)}}
  .btn{{display:inline-flex;align-items:center;gap:6px;padding:9px 15px;border-radius:8px;background:var(--acc);color:#fff;text-decoration:none;font-weight:600;font-size:14px}}
  .card{{background:var(--card);border:1px solid var(--bd);border-radius:14px;overflow:hidden;box-shadow:0 12px 32px rgba(0,0,0,.18)}}
  .img-box{{background:#050A14;display:flex;justify-content:center}} .img-box img{{max-width:100%;height:auto;display:block}}
  .meta{{padding:16px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-top:1px solid var(--bd)}}
  .pill{{display:inline-flex;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(16,185,129,.14);color:var(--ok)}}
  .disc{{margin-top:14px;padding:12px 16px;border-radius:10px;border:1px solid var(--bd);color:var(--mut);font-size:12.5px;line-height:1.5}}
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr">
    <a class="brand" href="/app"><b>PRO</b>Trader · Community Snapshot</a>
    <a class="btn" href="{html.escape(open_href)}">{open_cta}</a>
  </div>
  <div class="card">
    <div class="img-box"><img src="{html.escape(snap['image_url'])}" alt="{sym} {tf} chart snapshot"/></div>
    <div class="meta">
      <div><strong>{sym} · {tf}</strong> &nbsp;·&nbsp; Shared by <strong>{author}</strong> (@{handle}) &nbsp;·&nbsp; <span style="color:var(--mut)">{ts}</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">{ws_badge}<span class="pill">✓ {html.escape(privacy_badge)}</span></div>
    </div>
  </div>
  <div class="disc"><strong>Disclaimer:</strong> {html.escape(RISK_DISCLAIMER)}</div>
</div>
</body>
</html>"""


def _render_post_html(post: dict[str, Any], origin: str) -> str:
    ptype = post["post_type"]
    title_raw = post["title"] or f"{post['symbol']} Note by @{post['author']['handle']}"
    title_esc = html.escape(title_raw)
    body_esc = html.escape(post["body"]).replace("\n", "<br/>")
    author = html.escape(post["author"]["display_name"])
    handle = html.escape(post["author"]["handle"])
    sym = html.escape(post["symbol"])
    tf = html.escape(post["timeframe"].upper())
    ts = html.escape(_fmt_utc(post["created_at"]))
    snap = post.get("snapshot")
    vid = post.get("video")
    img_meta = f'<meta property="og:image" content="{html.escape(origin + snap["image_url"])}"/><meta name="twitter:image" content="{html.escape(origin + snap["image_url"])}"/>' if snap else ""
    mse_script = ""
    if vid:
        dur = float(vid.get("duration_sec") or 0.0)
        ts = float(vid.get("trim_start_sec") or 0.0)
        te = float(vid.get("trim_end_sec") or 0.0)
        is_trimmed = (ts > 0.5) or (te > 0 and dur > 0 and te < dur - 0.5)
        frag = f"#t={ts},{te}" if (is_trimmed and te > ts) else ""
        src_url = vid.get("stream_url") or vid["video_url"]
        poster_attr = f' poster="{html.escape(vid["poster_url"] or (snap["image_url"] if snap else ""))}"' if (vid.get("poster_url") or snap) else ""
        img_block = (
            f'<div class="img-box"><video id="ptShareVideo" controls playsinline preload="metadata"{poster_attr} '
            f'data-src="{html.escape(src_url)}" data-mime="{html.escape(vid["mime_type"])}" data-dur="{dur:.2f}" '
            f'style="width:100%;max-height:680px;display:block;background:#050A14">'
            f'<source src="{html.escape(src_url + frag)}" type="{html.escape(vid["mime_type"])}"/>'
            f'</video></div>'
        )
        mse_script = (
            '<script>(function(){var v=document.getElementById("ptShareVideo");if(!v||!window.MediaSource||!window.fetch)return;'
            'var u=v.getAttribute("data-src"),m=(v.getAttribute("data-mime")||"video/mp4").split(";")[0],d=Number(v.getAttribute("data-dur"))||0;'
            'if(!u||m!=="video/mp4")return;'
            'fetch(u,{mode:"cors"}).then(function(r){if(!r.ok||!r.body)return;var rd=r.body.getReader(),buf=[],n=0,eof=false;'
            'function pump(){if(n>=65536||eof)return start();return rd.read().then(function(x){if(x.done){eof=true;return start();}if(x.value){buf.push(x.value);n+=x.value.byteLength;}return pump();});}'
            'function join(a){if(a.length===1)return a[0];var t=a.reduce(function(s,b){return s+b.byteLength;},0),o=new Uint8Array(t),p=0;a.forEach(function(b){o.set(b,p);p+=b.byteLength;});return o;}'
            'function start(){var h=join(buf),i=-1;for(var k=0;k<h.length-8;k++){if(h[k]===97&&h[k+1]===118&&h[k+2]===99&&h[k+3]===67){i=k;break;}}'
            'var hx=function(b){return b.toString(16).padStart(2,"0");},vc=i>=0?"avc1."+hx(h[i+5])+hx(h[i+6])+hx(h[i+7]):"avc1.420028";'
            'var c="video/mp4; codecs=\\""+vc+", mp4a.40.2\\"";if(!MediaSource.isTypeSupported(c))c="video/mp4; codecs=\\""+vc+"\\"";if(!MediaSource.isTypeSupported(c)){rd.cancel();return;}'
            'var ms=new MediaSource();v.src=URL.createObjectURL(ms);ms.addEventListener("sourceopen",function(){var sb=ms.addSourceBuffer(c);if(d>0){try{ms.duration=d;}catch(_){}}'
            'function app(ch){return new Promise(function(res){if(ms.readyState!=="open")return res(false);function go(){try{sb.appendBuffer(ch);sb.addEventListener("updateend",function(){res(true);},{once:true});}catch(_){res(false);}}if(sb.updating)sb.addEventListener("updateend",go,{once:true});else go();});}'
            'app(h).then(function(ok){if(!ok)return;var bt=[],bn=0;function next(){if(eof){if(ms.readyState==="open"){try{ms.endOfStream();}catch(_){}}return;}return rd.read().then(function(x){if(x.done){eof=true;return bn?app(join(bt)).then(next):next();}if(x.value&&x.value.byteLength){bt.push(x.value);bn+=x.value.byteLength;if(bn>=524288){var c2=join(bt);bt=[];bn=0;return app(c2).then(next);}}return next();});}next();});'
            '},{once:true});}pump();}).catch(function(){});})();</script>'
        )
    else:
        img_block = f'<div class="img-box"><img src="{html.escape(snap["image_url"])}" alt="{title_esc}"/></div>' if snap else ""
    dir_badge = ""
    if ptype == "idea":
        d_col = "#10B981" if post["direction"] == "long" else ("#EF4444" if post["direction"] == "short" else "#64748B")
        dir_badge = f'<span class="badge" style="background:{d_col}22;color:{d_col}">{html.escape(post["direction"].upper())}</span>'
    elif ptype == "feature" and post.get("feature"):
        st = html.escape(post["feature"]["status"].replace("_", " ").upper())
        dir_badge = f'<span class="badge" style="background:#3B82F622;color:#3B82F6">FEATURE · {st}</span>'
    elif ptype == "builder_update":
        dir_badge = '<span class="badge" style="background:#10B98122;color:#10B981">BUILDERS\' CORNER</span>'

    official_html = ""
    if ptype == "feature" and post.get("feature") and post["feature"].get("official_response"):
        of = post["feature"]["official_response"]
        official_html = (
            f'<div class="official"><strong>📌 Official Response · {html.escape(of["author_name"])} '
            f'<span class="pt-tag">Product Team</span></strong><p>{html.escape(of["body"])}</p></div>'
        )
    updates_html = ""
    if post.get("updates"):
        parts = []
        for u in post["updates"]:
            ut = html.escape(u["update_type"].replace("_", " ").upper())
            parts.append(
                f'<div class="upd"><strong>{ut}</strong> · <span>{html.escape(_fmt_utc(u["created_at"]))}</span>'
                f'<p>{html.escape(u["body"])}</p></div>'
            )
        updates_html = f'<div class="sec"><h3>Timeline Updates ({len(parts)})</h3>{"".join(parts)}</div>'

    robots = '<meta name="robots" content="noindex,nofollow"/>' if post["visibility"] != "public" else ""
    desc = f"{post['body'][:160]} — {RISK_DISCLAIMER}"
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>{title_esc} — PROTrader Community</title>
{robots}
<meta name="description" content="{html.escape(desc)}"/>
<meta property="og:type" content="article"/>
<meta property="og:title" content="{title_esc} — PROTrader"/>
<meta property="og:description" content="{html.escape(desc)}"/>
<meta property="og:url" content="{html.escape(origin + post['url'])}"/>
{img_meta}
<meta name="twitter:card" content="summary_large_image"/>
<style>
  :root{{color-scheme:dark light;--bg:#0B1220;--card:#111A2E;--tx:#F1F5F9;--mut:#94A3B8;--bd:rgba(148,163,184,.18);--acc:#3B82F6}}
  @media(prefers-color-scheme:light){{:root{{--bg:#F8FAFC;--card:#FFFFFF;--tx:#0F172A;--mut:#475569;--bd:rgba(15,23,42,.12);--acc:#1D4ED8}}}}
  *{{box-sizing:border-box}} body{{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:var(--bg);color:var(--tx);padding:20px}}
  .wrap{{max-width:920px;margin:0 auto}} .hdr{{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}}
  .brand{{font-weight:700;font-size:16px;text-decoration:none;color:var(--tx)}} .brand b{{color:var(--acc)}}
  .btn{{display:inline-flex;align-items:center;gap:6px;padding:9px 15px;border-radius:8px;background:var(--acc);color:#fff;text-decoration:none;font-weight:600;font-size:14px}}
  .card{{background:var(--card);border:1px solid var(--bd);border-radius:14px;overflow:hidden}}
  .pad{{padding:20px 22px}} .row{{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:13px;color:var(--mut)}}
  .badge{{padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:700}}
  .pt-tag{{padding:2px 7px;border-radius:999px;font-size:11px;background:#3B82F622;color:#3B82F6;font-weight:700}}
  h1{{margin:10px 0 12px;font-size:22px;line-height:1.3}} .body{{font-size:15px;line-height:1.65;color:var(--tx)}}
  .img-box{{background:#050A14;border-top:1px solid var(--bd);border-bottom:1px solid var(--bd)}} .img-box img{{width:100%;height:auto;display:block}}
  .official{{margin-top:16px;padding:14px 16px;border-radius:10px;background:rgba(59,130,246,.09);border:1px solid rgba(59,130,246,.28)}}
  .official p{{margin:8px 0 0;line-height:1.55}} .sec{{margin-top:18px;border-top:1px solid var(--bd);padding-top:14px}}
  .upd{{padding:10px 14px;border-left:3px solid var(--acc);background:rgba(148,163,184,.06);border-radius:0 8px 8px 0;margin-bottom:10px}}
  .disc{{margin-top:16px;padding:12px 16px;border-radius:10px;border:1px solid var(--bd);color:var(--mut);font-size:12.5px;line-height:1.5}}
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr">
    <a class="brand" href="/app"><b>PRO</b>Trader · Community</a>
    <a class="btn" href="/app?community_post={html.escape(post['id'])}">Open in PROTrader App →</a>
  </div>
  <article class="card">
    <div class="pad">
      <div class="row">
        {dir_badge}
        <span><strong>{author}</strong> (@{handle})</span>
        {f'<span>· {sym} {tf}</span>' if sym else ''}
        <span>· {ts}</span>
        <span>· ▲ {post['votes_count']} · 💬 {post['comments_count']}</span>
      </div>
      <h1>{title_esc}</h1>
    </div>
    {img_block}
    <div class="pad">
      <div class="body">{body_esc}</div>
      {official_html}
      {updates_html}
    </div>
  </article>
  <div class="disc"><strong>Educational Disclaimer (NG SEC Framing):</strong> {html.escape(RISK_DISCLAIMER)}</div>
</div>
{mse_script}
</body>
</html>"""


# ── Router Factory ────────────────────────────────────────────────────────────

def create_routers(
    store: CommunityStore,
    user_resolver: Callable[[Request], Optional[dict[str, Any]]],
) -> tuple[APIRouter, APIRouter]:
    """Return (api_router, public_share_router)."""
    api = APIRouter(prefix="/api/community", tags=["community"])
    share = APIRouter(tags=["community-share"])

    def _guard_enabled() -> None:
        if not _community_enabled():
            raise HTTPException(503, "PROTrader Community is temporarily paused. Your charts and trading tools continue working normally.")

    def _guard_writable() -> None:
        _guard_enabled()
        if _community_read_only(store):
            raise HTTPException(503, "PROTrader Community is temporarily in read-only mode. Please try again shortly.")

    def _opt_profile(request: Request) -> Optional[dict[str, Any]]:
        u = user_resolver(request)
        if not u:
            return None
        return store.ensure_profile(u)

    def _need_profile(request: Request, *, require_active: bool = True, require_rules: bool = False) -> dict[str, Any]:
        _guard_writable()
        _same_origin(request)
        u = user_resolver(request)
        if not u:
            raise HTTPException(401, "Sign in with your verified Pro Trader Academy account to participate in Community.")
        prof = store.ensure_profile(u)
        if require_active and prof["social_status"] != "active":
            raise HTTPException(
                403,
                detail={
                    "code": "social_suspended",
                    "message": "Your community posting privileges are currently suspended. Your charts and trading workspace remain unaffected.",
                    "suspended_until": prof["suspended_until"],
                },
            )
        if require_rules and not prof["house_rules_accepted"]:
            raise HTTPException(
                428,
                detail={
                    "code": "house_rules_required",
                    "version": HOUSE_RULES_VERSION,
                    "message": "Please accept the PROTrader Community House Rules before your first post.",
                },
            )
        return prof

    def _need_mod(request: Request, *, admin_only: bool = False) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True)
        if admin_only and not prof["is_admin"]:
            raise HTTPException(403, "Admin (Product Team) access required.")
        if not admin_only and not prof["is_moderator"]:
            raise HTTPException(403, "Moderator or Admin access required.")
        return prof

    def _check_rl(user_id: int, action: str) -> None:
        ok, retry = store.check_and_record_rate_limit(user_id, action)
        if not ok:
            raise HTTPException(
                429,
                detail={"code": "rate_limited", "retry_after": retry, "message": f"Rate limit reached. Please try again in {retry}s."},
            )

    # ── Health, Identity & House Rules ────────────────────────────────────────

    @api.get("/health")
    def health() -> dict[str, Any]:
        h = store.health_check()
        h["enabled"] = _community_enabled()
        return h

    @api.get("/me")
    def me(request: Request) -> dict[str, Any]:
        _guard_enabled()
        prof = _opt_profile(request)
        if not prof:
            return {
                "signed_in": False,
                "profile": None,
                "unread_notifications": 0,
                "house_rules_version": HOUSE_RULES_VERSION,
                "disclaimer": RISK_DISCLAIMER,
            }
        notifs = store.get_notifications(prof["user_id"], limit=5)
        out: dict[str, Any] = {
            "signed_in": True,
            "profile": prof,
            "unread_notifications": notifs["unread"],
            "house_rules_version": HOUSE_RULES_VERSION,
            "disclaimer": RISK_DISCLAIMER,
        }
        if prof["is_moderator"]:
            q = store.get_mod_queue()
            out["mod_counts"] = {
                "reports": len(q["reports"]),
                "sec_holds": len(q["sec_holds"]),
                "appeals": len(q["appeals"]),
            }
        return out

    @api.get("/rules")
    def get_rules() -> dict[str, Any]:
        return {
            "version": HOUSE_RULES_VERSION,
            "disclaimer": RISK_DISCLAIMER,
            "sections": HOUSE_RULES_SECTIONS,
        }

    @api.post("/rules/accept")
    def accept_rules(request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=False)
        updated = store.accept_house_rules(
            prof["user_id"],
            ip_hint=_ip_hint(request),
            user_agent=(request.headers.get("user-agent") or "")[:200],
        )
        return {"ok": True, "profile": updated}

    # ── Snapshots ─────────────────────────────────────────────────────────────

    @api.post("/snapshots", status_code=201)
    def create_snapshot(req: SnapshotCreateReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True)
        _check_rl(prof["user_id"], "snapshot")
        raw_b64 = _DATA_URL_RE.sub("", req.image_base64.strip())
        try:
            img_bytes = base64.b64decode(raw_b64, validate=True)
        except Exception:
            raise HTTPException(400, "Invalid base64 image payload.")
        if len(img_bytes) > MAX_SNAPSHOT_BYTES:
            raise HTTPException(413, "Snapshot exceeds 1.5 MB limit.")
        try:
            snap = store.create_snapshot(
                author_id=prof["user_id"],
                image_bytes=img_bytes,
                symbol=req.symbol,
                timeframe=req.timeframe,
                theme=req.theme,
                width=req.width,
                height=req.height,
                stripped_account_info=req.stripped_account_info,
                stripped_order_labels=req.stripped_order_labels,
                drawings_count=req.drawings_count,
                indicators=req.indicators,
                chart_timestamp=req.chart_timestamp,
                chart_price=req.chart_price,
                workspace_state=req.workspace_state,
                visibility=req.visibility,
            )
            snap["absolute_url"] = f"{_public_origin(request)}{snap['url']}"
            return snap
        except ValueError as e:
            raise HTTPException(400, str(e))
        except OSError as e:
            raise HTTPException(503, str(e))

    @api.get("/snapshots/{snapshot_id}")
    def get_snapshot_detail(snapshot_id: str, request: Request) -> dict[str, Any]:
        _guard_enabled()
        if not _ID_RE.fullmatch(snapshot_id):
            raise HTTPException(404, "Snapshot not found.")
        prof = _opt_profile(request)
        snap = store.get_snapshot(snapshot_id, viewer_id=prof["user_id"] if prof else None, include_workspace_state=True)
        if not snap:
            raise HTTPException(404, "Snapshot not found.")
        snap.pop("storage_key", None)
        return snap

    @api.delete("/snapshots/{snapshot_id}")
    def delete_snapshot(snapshot_id: str, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=False)
        try:
            ok = store.delete_snapshot(snapshot_id, prof["user_id"], is_mod=prof["is_moderator"])
        except PermissionError as e:
            raise HTTPException(403, str(e))
        if not ok:
            raise HTTPException(404, "Snapshot not found.")
        return {"ok": True}

    # ── Videos (Studio Recorder — R2 presigned or local disk fallback) ────────

    @api.get("/videos/config")
    def get_video_config() -> dict[str, Any]:
        _guard_enabled()
        return store.video_config()

    @api.post("/videos/upload-init", status_code=201)
    def init_video_upload(req: VideoUploadInitReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True, require_rules=True)
        _check_rl(prof["user_id"], "upload_video")
        try:
            vid, upload_info = store.create_pending_video(
                author_id=prof["user_id"],
                mime_type=req.mime_type,
                duration_sec=req.duration_sec,
                trim_start_sec=req.trim_start_sec,
                trim_end_sec=req.trim_end_sec,
                width=req.width,
                height=req.height,
                byte_size=req.byte_size,
                layout_mode=req.layout_mode,
                privacy_shield=req.privacy_shield,
                symbol=req.symbol,
                timeframe=req.timeframe,
                poster_snapshot_id=req.poster_snapshot_id,
                visibility=req.visibility,
            )
            return {"video": vid, **upload_info}
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.put("/videos/{video_id}/upload")
    async def upload_video_local(video_id: str, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True, require_rules=True)
        if not _ID_RE.fullmatch(video_id):
            raise HTTPException(404, "Video slot not found.")
        try:
            slot = store.get_pending_video_for_upload(video_id, prof["user_id"])
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))
        if not slot:
            raise HTTPException(404, "Video slot not found.")
        if slot["storage_backend"] != "local" or not isinstance(store.video_storage, LocalDiskVideoStorage):
            raise HTTPException(400, "This upload slot expects direct Cloudflare R2 upload.")

        max_bytes = store.video_storage.max_bytes
        target_path = store.video_storage.prepare_target_path(slot["storage_key"])
        tmp_path = f"{target_path}.part"
        total = 0
        head = bytearray()
        try:
            with open(tmp_path, "wb") as f:
                async for chunk in request.stream():
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > max_bytes:
                        raise HTTPException(413, f"Video exceeds {max_bytes // (1024 * 1024)} MB limit.")
                    if len(head) < 16:
                        need = 16 - len(head)
                        head.extend(chunk[:need])
                    f.write(chunk)
            detected = detect_video_format(bytes(head))
            if total < 16 or not detected:
                raise HTTPException(400, "Invalid video binary (expected WebM or MP4).")
            real_mime, real_ext = detected
            real_key = slot["storage_key"]
            if not real_key.endswith(real_ext):
                base_k = real_key.rsplit(".", 1)[0]
                real_key = base_k + real_ext
                target_path = store.video_storage.prepare_target_path(real_key)
            os.replace(tmp_path, target_path)
            vid = store.complete_video(
                video_id,
                prof["user_id"],
                byte_size=total,
                mime_type=real_mime,
                ext=real_ext.lstrip("."),
                storage_key=real_key,
            )
            return {"video": vid}
        except HTTPException:
            if os.path.exists(tmp_path):
                try: os.remove(tmp_path)
                except OSError: pass
            raise
        except Exception as exc:
            if os.path.exists(tmp_path):
                try: os.remove(tmp_path)
                except OSError: pass
            log.warning("video upload failed: %s", exc)
            raise HTTPException(500, "Video upload failed.")

    @api.post("/videos/{video_id}/complete")
    def complete_video_upload(video_id: str, req: VideoCompleteReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True, require_rules=True)
        if not _ID_RE.fullmatch(video_id):
            raise HTTPException(404, "Video not found.")
        try:
            vid = store.complete_video(
                video_id,
                prof["user_id"],
                byte_size=req.byte_size,
                duration_sec=req.duration_sec,
                trim_start_sec=req.trim_start_sec,
                trim_end_sec=req.trim_end_sec,
                width=req.width,
                height=req.height,
                poster_snapshot_id=req.poster_snapshot_id,
            )
            return {"video": vid}
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    # ── Posts (Ideas / Minds / Feature Suggestions / Builder Updates) ─────────

    @api.post("/posts/precheck")
    def precheck_post(req: PostPrecheckReq, request: Request) -> dict[str, Any]:
        _guard_enabled()
        prof = _opt_profile(request)
        res = evaluate_post(
            post_type=req.post_type,
            title=req.title,
            body=req.body,
            symbol=req.symbol,
            timeframe=req.timeframe,
            direction=req.direction,
            has_snapshot=req.has_snapshot,
            drawings_count=req.drawings_count,
            indicators=req.indicators,
            disclaimer_accepted=req.disclaimer_accepted,
            is_staff=bool(prof and prof["is_product_team"]),
        )
        return res.to_dict()

    @api.post("/posts", status_code=201)
    def create_post(req: PostCreateReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True, require_rules=True)
        rl_key = f"post_{req.post_type}" if req.post_type in ("idea", "mind", "feature") else "post_idea"
        _check_rl(prof["user_id"], rl_key)

        # Pull snapshot metadata if attached so auto-check uses authoritative server numbers
        drawings_count = req.drawings_count
        indicators = list(req.indicators)
        if req.snapshot_id:
            snap = store.get_snapshot(req.snapshot_id, viewer_id=prof["user_id"])
            if not snap:
                raise HTTPException(400, "Attached snapshot was not found or is unavailable.")
            drawings_count = max(drawings_count, int(snap["drawings_count"]))
            if snap["indicators"]:
                indicators = snap["indicators"]

        if req.video_id:
            vid = store.get_video(req.video_id, viewer_id=prof["user_id"])
            if not vid:
                raise HTTPException(400, "Attached video was not found or is still uploading.")
            if int(vid["author_id"]) != int(prof["user_id"]):
                raise HTTPException(403, "Cannot attach another user's video.")
            drawings_count = max(drawings_count, 1)

        check = evaluate_post(
            post_type=req.post_type,
            title=req.title,
            body=req.body,
            symbol=req.symbol,
            timeframe=req.timeframe,
            direction=req.direction,
            has_snapshot=bool(req.snapshot_id) or bool(req.video_id),
            drawings_count=drawings_count,
            indicators=indicators,
            disclaimer_accepted=req.disclaimer_accepted,
            is_staff=prof["is_product_team"],
        )
        if not check.ok:
            raise HTTPException(422, detail=check.to_dict())

        try:
            post = store.create_post(
                author_id=prof["user_id"],
                post_type=req.post_type,
                title=req.title,
                body=req.body,
                symbol=req.symbol,
                timeframe=req.timeframe,
                direction=req.direction,
                category=req.category,
                snapshot_id=req.snapshot_id,
                video_id=req.video_id,
                visibility=req.visibility,
                moderation_state=check.moderation_state,
                disclaimer_accepted=req.disclaimer_accepted,
                chart_anchor_time=req.chart_anchor_time,
                chart_anchor_price=req.chart_anchor_price,
                context_snapshot=req.context_snapshot,
                sec_triggers=check.sec_triggers,
            )
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

        return {"post": post, "precheck": check.to_dict()}

    @api.get("/posts/{post_id}")
    def get_post(post_id: str, request: Request, t: Optional[str] = Query(default=None)) -> dict[str, Any]:
        _guard_enabled()
        prof = _opt_profile(request)
        post = store.get_post(
            post_id,
            viewer_id=prof["user_id"] if prof else None,
            viewer_is_mod=bool(prof and prof["is_moderator"]),
            unlisted_token=t,
            count_view=True,
        )
        if not post:
            raise HTTPException(404, "Post not found.")
        return post

    @api.patch("/posts/{post_id}")
    def patch_post(post_id: str, req: PostPatchReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True)
        existing = store.get_post(post_id, viewer_id=prof["user_id"], viewer_is_mod=prof["is_moderator"])
        if not existing:
            raise HTTPException(404, "Post not found.")
        if int(existing["author"]["user_id"]) != int(prof["user_id"]):
            raise HTTPException(403, "Only the author can edit this post.")
        # Enforce 15-minute Idea thesis lock upfront before text precheck
        if (
            existing["post_type"] == "idea"
            and existing["moderation_state"] != "sec_hold"
            and (req.title is not None or req.body is not None)
            and (int(time.time()) - int(existing["created_at"])) > 15 * 60
        ):
            raise HTTPException(400, "Ideas lock 15 minutes after publishing to preserve track-record integrity. Post an Idea Update instead.")
        new_mod = None
        # Re-run compliance rules when author edits text
        if req.title is not None or req.body is not None:
            check = evaluate_post(
                post_type=existing["post_type"],
                title=req.title if req.title is not None else existing["title"],
                body=req.body if req.body is not None else existing["body"],
                symbol=existing["symbol"],
                timeframe=existing["timeframe"],
                direction=existing["direction"],
                has_snapshot=bool(existing["snapshot_id"]),
                drawings_count=(existing.get("snapshot") or {}).get("drawings_count", 1),
                indicators=(existing.get("snapshot") or {}).get("indicators", ["EMA"]),
                disclaimer_accepted=True,
                is_staff=prof["is_product_team"],
            )
            if not check.ok:
                raise HTTPException(422, detail=check.to_dict())
            new_mod = check.moderation_state
        try:
            return store.update_post(
                post_id,
                prof["user_id"],
                title=req.title,
                body=req.body,
                visibility=req.visibility,
                new_moderation_state=new_mod,
            )
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except (ValueError, LookupError) as e:
            raise HTTPException(400, str(e))

    @api.delete("/posts/{post_id}")
    def remove_post(post_id: str, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=False)
        try:
            ok = store.delete_post(post_id, prof["user_id"], is_mod=prof["is_moderator"])
        except PermissionError as e:
            raise HTTPException(403, str(e))
        if not ok:
            raise HTTPException(404, "Post not found.")
        return {"ok": True}

    @api.post("/posts/{post_id}/updates", status_code=201)
    def add_post_update(post_id: str, req: PostUpdateCreateReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True, require_rules=True)
        _check_rl(prof["user_id"], "post_update")
        check = evaluate_comment(req.body, is_staff=prof["is_product_team"])
        if not check.ok:
            raise HTTPException(422, detail=check.to_dict())
        try:
            return store.add_post_update(
                post_id=post_id,
                author_id=prof["user_id"],
                update_type=req.update_type,
                body=req.body,
                snapshot_id=req.snapshot_id,
            )
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    # ── Feeds, Chart Markers & Duplicate Feature Search ───────────────────────

    @api.get("/feed")
    def feed(
        request: Request,
        tab: str = Query(default="popular"),
        symbol: str = Query(default=""),
        status: str = Query(default=""),
        sort: str = Query(default="top"),
        q: str = Query(default=""),
        limit: int = Query(default=20, ge=1, le=50),
        offset: int = Query(default=0, ge=0),
    ) -> dict[str, Any]:
        _guard_enabled()
        prof = _opt_profile(request)
        return store.query_feed(
            tab=tab,
            symbol=symbol,
            status=status,
            sort=sort,
            q=q,
            viewer_id=prof["user_id"] if prof else None,
            limit=limit,
            offset=offset,
        )

    @api.get("/chart-markers")
    def chart_markers(
        request: Request,
        symbol: str = Query(...),
        tf: str = Query(default=""),
        since: int = Query(default=0, alias="from"),
        until: int = Query(default=0, alias="to"),
        limit: int = Query(default=30, ge=1, le=50),
    ) -> dict[str, Any]:
        _guard_enabled()
        prof = _opt_profile(request)
        markers = store.query_chart_markers(
            symbol=symbol,
            timeframe=tf,
            since_ts=since,
            until_ts=until,
            viewer_id=prof["user_id"] if prof else None,
            limit=limit,
        )
        return {"symbol": symbol, "markers": markers}

    @api.get("/features/similar")
    def similar_features(q: str = Query(default=""), limit: int = Query(default=5, ge=1, le=10)) -> dict[str, Any]:
        _guard_enabled()
        return {"items": store.search_similar_features(q, limit=limit)}

    # ── Engagement ────────────────────────────────────────────────────────────

    @api.post("/posts/{post_id}/vote")
    def vote_post(post_id: str, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True)
        _check_rl(prof["user_id"], "vote")
        try:
            return store.toggle_vote(
                target_type="post",
                target_id=post_id,
                user_id=prof["user_id"],
                fingerprint_hash=_fingerprint_hash(request),
            )
        except LookupError as e:
            raise HTTPException(404, str(e))

    @api.post("/comments/{comment_id}/vote")
    def vote_comment(comment_id: str, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True)
        _check_rl(prof["user_id"], "vote")
        try:
            return store.toggle_vote(
                target_type="comment",
                target_id=comment_id,
                user_id=prof["user_id"],
                fingerprint_hash=_fingerprint_hash(request),
            )
        except LookupError as e:
            raise HTTPException(404, str(e))

    @api.post("/posts/{post_id}/comments", status_code=201)
    def post_comment(post_id: str, req: CommentCreateReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True, require_rules=True)
        _check_rl(prof["user_id"], "comment")
        check = evaluate_comment(req.body, is_staff=prof["is_product_team"])
        if not check.ok:
            raise HTTPException(422, detail=check.to_dict())
        try:
            return store.add_comment(
                post_id=post_id,
                author_id=prof["user_id"],
                body=req.body,
                parent_comment_id=req.parent_comment_id,
                is_official_reply=req.is_official_reply,
                author_is_product_team=prof["is_product_team"],
            )
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/follow")
    def follow(req: FollowReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True)
        _check_rl(prof["user_id"], "follow")
        try:
            return store.toggle_follow(prof["user_id"], req.target_type, req.target_key)
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/block/{target_user_id}")
    def block_user(target_user_id: int, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=False)
        try:
            return store.toggle_block(prof["user_id"], target_user_id)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/reports", status_code=201)
    def report(req: ReportCreateReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=True)
        _check_rl(prof["user_id"], "report")
        try:
            return store.create_report(
                reporter_id=prof["user_id"],
                target_type=req.target_type,
                target_id=req.target_id,
                reason_code=req.reason_code,
                notes=req.notes,
            )
        except ValueError as e:
            raise HTTPException(400, str(e))

    # ── Profiles & Notifications ──────────────────────────────────────────────

    @api.get("/profiles/{handle}")
    def get_profile(handle: str, request: Request) -> dict[str, Any]:
        _guard_enabled()
        viewer = _opt_profile(request)
        prof = store.get_profile_by_handle(handle, viewer_id=viewer["user_id"] if viewer else None)
        if not prof:
            raise HTTPException(404, "Profile not found.")
        return prof

    @api.patch("/profiles/me")
    def patch_profile(req: ProfilePatchReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=False)
        try:
            return store.update_profile(
                prof["user_id"],
                handle=req.handle,
                display_name=req.display_name,
                bio=req.bio,
                avatar_url=req.avatar_url,
            )
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.get("/notifications")
    def get_notifications(request: Request) -> dict[str, Any]:
        _guard_enabled()
        prof = _opt_profile(request)
        if not prof:
            return {"unread": 0, "items": []}
        return store.get_notifications(prof["user_id"])

    @api.post("/notifications/read")
    def read_notifications(request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=False)
        store.mark_notifications_read(prof["user_id"])
        return {"ok": True}

    # ── Moderation, Appeals & Nigerian SEC Compliance Queue ───────────────────

    @api.get("/mod/queue")
    def mod_queue(request: Request) -> dict[str, Any]:
        _guard_enabled()
        u = user_resolver(request)
        if not u:
            raise HTTPException(401, "Sign in required.")
        prof = store.ensure_profile(u)
        if not prof["is_moderator"]:
            raise HTTPException(403, "Moderator or Admin access required.")
        return store.get_mod_queue()

    @api.post("/mod/actions")
    def mod_action(req: ModActionReq, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=False)
        try:
            return store.apply_mod_action(
                actor_id=prof["user_id"],
                actor_is_admin=prof["is_admin"],
                target_type=req.target_type,
                target_id=req.target_id,
                action=req.action,
                reason=req.reason,
                suspend_days=req.suspend_days,
                report_id=req.report_id,
            )
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/mod/reports/{report_id}/dismiss")
    def dismiss_report(report_id: int, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=False)
        store.dismiss_report(report_id, prof["user_id"])
        return {"ok": True}

    @api.post("/mod/sec/{post_id}/decide")
    def decide_sec(post_id: str, req: SecDecisionReq, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=True)
        try:
            return store.decide_sec_review(post_id, prof["user_id"], req.decision, req.notes)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/mod/roles")
    def assign_role(req: RoleAssignReq, request: Request) -> dict[str, Any]:
        _need_mod(request, admin_only=True)
        try:
            return store.set_user_role(req.user_id, req.community_role, is_product_team=req.is_product_team)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/appeals", status_code=201)
    def file_appeal(req: AppealCreateReq, request: Request) -> dict[str, Any]:
        prof = _need_profile(request, require_active=False)
        try:
            return store.submit_appeal(req.action_id, prof["user_id"], req.appeal_text)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/mod/appeals/{action_id}/decide")
    def decide_appeal(action_id: int, req: AppealDecisionReq, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=True)
        try:
            return store.decide_appeal(action_id, prof["user_id"], req.approved, req.notes)
        except LookupError as e:
            raise HTTPException(404, str(e))

    # ── Integrated Feature Lifecycle & Builders' Prioritization ───────────────

    @api.post("/features/{post_id}/status")
    def feature_status(post_id: str, req: FeatureStatusReq, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=True)
        try:
            return store.change_feature_status(post_id=post_id, new_status=req.status, actor_id=prof["user_id"], note=req.note)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/features/{post_id}/merge")
    def feature_merge(post_id: str, req: FeatureMergeReq, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=False)
        try:
            return store.merge_duplicate_feature(source_id=post_id, target_id=req.target_id, actor_id=prof["user_id"], note=req.note)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/promote-to-feature", status_code=201)
    def promote_to_feature(req: PromoteReq, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=False)
        try:
            return store.promote_to_feature(
                source_type=req.source_type,
                source_id=req.source_id,
                actor_id=prof["user_id"],
                title=req.title,
                body=req.body,
            )
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.post("/features/{post_id}/ship")
    def feature_ship(post_id: str, req: FeatureShipReq, request: Request) -> dict[str, Any]:
        prof = _need_mod(request, admin_only=True)
        try:
            return store.ship_feature(
                post_id=post_id,
                actor_id=prof["user_id"],
                version_tag=req.version_tag,
                summary_md=req.summary_md,
            )
        except LookupError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @api.get("/builders/dashboard")
    def builders_dashboard(
        request: Request,
        sort: str = Query(default="weighted"),
        status: str = Query(default=""),
    ) -> dict[str, Any]:
        _guard_enabled()
        u = user_resolver(request)
        if not u:
            raise HTTPException(401, "Sign in required.")
        prof = store.ensure_profile(u)
        if not prof["is_moderator"]:
            raise HTTPException(403, "Product Team or Moderator access required.")
        return store.get_builders_dashboard(sort=sort, status_filter=status)

    @api.get("/builders/export")
    def builders_export(
        request: Request,
        fmt: str = Query(default="json"),
        status: str = Query(default=""),
    ) -> Response:
        _guard_enabled()
        u = user_resolver(request)
        if not u:
            raise HTTPException(401, "Sign in required.")
        prof = store.ensure_profile(u)
        if not prof["is_admin"]:
            raise HTTPException(403, "Admin access required.")
        payload, media = store.export_features(fmt=fmt, status_filter=status)
        if media == "text/csv":
            return PlainTextResponse(payload, media_type="text/csv", headers={"Content-Disposition": "attachment; filename=protrader-features.csv"})
        return Response(content=payload, media_type="application/json")

    @api.get("/builders/metrics")
    def builders_metrics(request: Request, days: int = Query(default=30, ge=1, le=365)) -> dict[str, Any]:
        _guard_enabled()
        u = user_resolver(request)
        if not u:
            raise HTTPException(401, "Sign in required.")
        prof = store.ensure_profile(u)
        if not prof["is_moderator"]:
            raise HTTPException(403, "Staff access required.")
        return store.get_metrics(days=days)

    # ── Public Shareable Pages (/s/{id} & /i/{id}) ────────────────────────────

    @share.get("/s/{snapshot_id}")
    def public_snapshot_page(snapshot_id: str, request: Request) -> HTMLResponse:
        _guard_enabled()
        if not _ID_RE.fullmatch(snapshot_id):
            raise HTTPException(404, "Snapshot not found.")
        prof = _opt_profile(request)
        snap = store.get_snapshot(snapshot_id, viewer_id=prof["user_id"] if prof else None, count_view=True)
        if not snap:
            raise HTTPException(404, "Snapshot not found.")
        return HTMLResponse(_render_snapshot_html(snap, _public_origin(request)))

    @share.get("/s/{snapshot_id}/image.{ext}")
    def public_snapshot_image(snapshot_id: str, ext: str, request: Request) -> Response:
        _guard_enabled()
        if not _ID_RE.fullmatch(snapshot_id) or ext.lower() not in ("webp", "png", "jpg"):
            raise HTTPException(404, "Snapshot image not found.")
        prof = _opt_profile(request)
        got = store.get_snapshot_bytes(snapshot_id, viewer_id=prof["user_id"] if prof else None)
        if not got:
            raise HTTPException(404, "Snapshot image not found.")
        data, mime = got
        return Response(
            content=data,
            media_type=mime,
            headers={
                "Cache-Control": "public, max-age=31536000, immutable",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @share.api_route("/v/{video_id}.{ext}", methods=["GET", "HEAD"])
    def public_video_stream(video_id: str, ext: str, request: Request) -> Response:
        _guard_enabled()
        if not _ID_RE.fullmatch(video_id) or ext.lower() not in ("webm", "mp4"):
            raise HTTPException(404, "Video not found.")
        prof = _opt_profile(request)
        pb = store.get_video_playback(video_id, viewer_id=prof["user_id"] if prof else None)
        if not pb:
            raise HTTPException(404, "Video not found.")
        if pb[0] == "redirect":
            return RedirectResponse(url=pb[1], status_code=302)
        path, mime = pb[1], pb[2]
        file_size = os.path.getsize(path)
        range_hdr = (request.headers.get("range") or "").strip()
        base_headers = {
            "Accept-Ranges": "bytes",
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
        }
        start = 0
        end = file_size - 1
        status = 200
        if range_hdr.startswith("bytes="):
            spec = range_hdr[6:].split(",", 1)[0].strip()
            if "-" in spec:
                s_str, e_str = spec.split("-", 1)
                try:
                    if s_str:
                        start = int(s_str)
                        end = int(e_str) if e_str else file_size - 1
                    elif e_str:
                        suffix = int(e_str)
                        start = max(0, file_size - suffix)
                        end = file_size - 1
                except ValueError:
                    raise HTTPException(416, "Invalid Range header.")
                if start < 0 or start >= file_size or end < start:
                    return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
                end = min(end, file_size - 1)
                status = 206
                base_headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        length = end - start + 1
        base_headers["Content-Length"] = str(length)

        def _iter_file():
            with open(path, "rb") as f:
                f.seek(start)
                left = length
                while left > 0:
                    buf = f.read(min(65536, left))
                    if not buf:
                        break
                    left -= len(buf)
                    yield buf

        return StreamingResponse(_iter_file(), status_code=status, media_type=mime, headers=base_headers)

    @share.get("/i/{post_id}")
    def public_post_page(post_id: str, request: Request, t: Optional[str] = Query(default=None)) -> HTMLResponse:
        _guard_enabled()
        if not _ID_RE.fullmatch(post_id):
            raise HTTPException(404, "Post not found.")
        prof = _opt_profile(request)
        post = store.get_post(
            post_id,
            viewer_id=prof["user_id"] if prof else None,
            viewer_is_mod=bool(prof and prof["is_moderator"]),
            unlisted_token=t,
            count_view=True,
        )
        if not post:
            raise HTTPException(404, "Post not found.")
        return HTMLResponse(_render_post_html(post, _public_origin(request)))

    return api, share


def _make_notify_hook(notify_mod: Any) -> Optional[Callable[[dict[str, Any]], None]]:
    """Optional fire-and-forget bridge to notify.py; never raises or blocks."""
    if notify_mod is None:
        return None

    def _hook(payload: dict[str, Any]) -> None:
        try:
            # Lightweight non-blocking delivery if user has linked Telegram/Push in notify_mod
            if hasattr(notify_mod, "send_community_notice"):
                notify_mod.send_community_notice(payload)
        except Exception as exc:
            log.debug("community notify hook skipped: %s", exc)

    return _hook


def mount(
    app: FastAPI,
    *,
    accounts_mod: Any,
    notify_mod: Any = None,
    store: Optional[CommunityStore] = None,
) -> CommunityStore:
    """Mount Community routers onto the main PROTrader FastAPI app cleanly."""
    st = store or CommunityStore(notify_hook=_make_notify_hook(notify_mod))
    api_router, share_router = create_routers(st, accounts_mod.user_from_request)
    app.include_router(api_router)
    app.include_router(share_router)
    return st
