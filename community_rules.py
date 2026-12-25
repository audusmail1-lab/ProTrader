"""
PROTrader Community — Quality, Safety, Anti-Gaming & Nigerian SEC Compliance Rules.

Pure, deterministic rule engine with zero dependency on trading execution modules.
Every check runs synchronously in < 2 ms and returns structured, auditable results
so authors get actionable inline fixes and admins have a complete Nigerian SEC
compliance audit trail.
"""
from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Optional

HOUSE_RULES_VERSION = "2026-12-v1"

RISK_DISCLAIMER = (
    "Educational market analysis only — not financial advice, investment "
    "solicitation, or a signal service. Trading involves risk of loss."
)

HOUSE_RULES_SECTIONS = [
    {
        "id": "educational_only",
        "title": "1. Educational Analysis Only (Nigerian SEC Framing)",
        "body": (
            "Share chart structure, reasoning, and invalidation levels for learning. "
            "Never promise returns, advertise guaranteed wins, manage other people's "
            "funds, or sell paid trading signals."
        ),
    },
    {
        "id": "no_promo_links",
        "title": "2. No Self-Promotion or External Links",
        "body": (
            "Do not post Telegram groups, WhatsApp numbers, referral codes, broker "
            "affiliate links, Discord invites, or off-platform solicitations in ideas, "
            "comments, or bios."
        ),
    },
    {
        "id": "quality_craft",
        "title": "3. Show Your Work — No Spam or Low-Effort Calls",
        "body": (
            "Published ideas require a chart snapshot with actual analysis or drawings "
            "and a clear written explanation. Avoid ALL-CAPS shouting and naked 'buy/sell now' calls."
        ),
    },
    {
        "id": "respectful_debate",
        "title": "4. Respectful Debate & Zero Harassment",
        "body": (
            "Challenge the chart thesis, never the person. Personal attacks, hate speech, "
            "or mocking losing trades will result in a warning or social suspension."
        ),
    },
    {
        "id": "original_work",
        "title": "5. No Plagiarism",
        "body": (
            "Only publish charts and analysis you created yourself. Credit the source "
            "when referencing someone else's public setup."
        ),
    },
    {
        "id": "honest_reputation",
        "title": "6. One Account & No Reputation Manipulation",
        "body": (
            "Duplicate accounts, like-for-like rings, follow-for-follow schemes, and "
            "coordinated feature vote brigading incur automatic reputation penalties "
            "and social suspension."
        ),
    },
]

# Valid enums
POST_TYPES = frozenset({"idea", "mind", "feature", "builder_update", "poll"})
DIRECTIONS = frozenset({"long", "short", "neutral"})
VISIBILITIES = frozenset({"public", "private", "unlisted"})
IDEA_CATEGORIES = frozenset({
    "general",
    "price_action",
    "smc_liquidity",
    "indicators",
    "trend_structure",
    "risk_management",
    "macro_news",
    "multi_timeframe",
})
UPDATE_TYPES = frozenset({"active", "target_hit", "stopped_out", "news_impact"})
FEATURE_STATUSES = frozenset({
    "new",
    "under_review",
    "planned",
    "in_progress",
    "shipped",
    "not_planned",
})
REPORT_REASONS = frozenset({
    "scam_or_signal_selling",
    "promised_returns_sec",
    "self_promo_link",
    "spam_or_low_effort",
    "harassment",
    "plagiarism",
    "manipulation",
    "other",
})
MOD_ACTIONS = frozenset({
    "hide",
    "unhide",
    "unsuggest",
    "restore",
    "warn",
    "suspend_social",
    "unsuspend",
    "editors_pick",
    "unpick_editors",
    "appeal_approved",
    "appeal_denied",
})

# Sliding-window rate limits (action -> (max_count, window_seconds))
RATE_LIMITS: dict[str, tuple[int, int]] = {
    "post_idea": (5, 86400),        # 5 ideas / 24h
    "post_mind": (20, 86400),       # 20 minds / 24h
    "post_feature": (5, 86400),     # 5 feature suggestions / 24h
    "post_update": (15, 86400),     # 15 idea updates / 24h
    "snapshot": (30, 3600),         # 30 snapshots / hour
    "upload_video": (6, 3600),      # 6 video ideas / hour
    "comment": (40, 3600),          # 40 comments / hour
    "vote": (120, 3600),            # 120 votes/likes / hour
    "follow": (60, 3600),           # 60 follows / hour
    "report": (15, 86400),          # 15 reports / 24h
}

# Reputation point weights
REP_POINTS = {
    "idea_published": 5,
    "idea_liked": 2,
    "editors_pick": 25,
    "feature_planned": 10,
    "feature_shipped": 50,
    "mod_warn": -30,
    "anti_gaming_penalty": -40,
    "sec_rejected": -50,
}

# Invisible / obfuscation characters stripped before pattern matching
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060\ufeff]")

# External links / off-platform handles (hard-blocked in posts, comments, bios)
_URL_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("external_url", re.compile(r"(?i)\b(?:https?://|www\.)\S+")),
    ("obfuscated_url", re.compile(
        r"(?i)\b(?:t|telegram|wa|whatsapp|bit|tinyurl|linktr|discord|instagram|tiktok)"
        r"\s*(?:\.|\[dot\]|\(dot\)|\s+dot\s+)\s*(?:me|ly|ee|gg|com|co|ng)\b"
    )),
    ("telegram_invite", re.compile(r"(?i)\b(?:t\.me/|telegram\.me/|join\s+(?:my|our)\s+telegram)\S*")),
    ("whatsapp_invite", re.compile(r"(?i)\b(?:wa\.me/|chat\.whatsapp\.com|whatsapp\s+(?:me|us|group|vip))\b")),
    ("phone_number", re.compile(r"(?<!\d)(?:\+?234|0(?:70|80|81|90|91))\s*[-.]?\s*\d{3,4}\s*[-.]?\s*\d{4}(?!\d)")),
    ("referral_promo", re.compile(r"(?i)\b(?:use\s+my\s+(?:referral|affiliate|ib)\s+(?:code|link)|promo\s+code\s+[a-z0-9]{4,})\b")),
]

# Nigerian SEC compliance rules — guaranteed returns, signal selling, fund management
_NG_SEC_PATTERNS: list[tuple[str, str, re.Pattern[str]]] = [
    (
        "guaranteed_returns",
        "Promises or guarantees investment/trading returns",
        re.compile(
            r"(?i)\b(?:"
            r"guarantee[ds]?\s+(?:profit|profits|return|returns|win|wins|income|roi|payout)|"
            r"(?:100|99)\s*%\s*(?:win\s*rate|accurate|accuracy|sure|profit|guaranteed)|"
            r"risk[-\s]?free\s+(?:profit|return|trading|trade|income|money)|"
            r"never\s+los(?:e|es|ing)\s+(?:a\s+)?trade|"
            r"sure\s+(?:win|profit|money|banker)|"
            r"double\s+your\s+(?:money|account|capital|deposit|naira|usd|usdt)|"
            r"flip\s+(?:\$|₦|ngn|usd)?\s*\d+\s*(?:k|m)?\s*(?:to|into)\s*(?:\$|₦|ngn|usd)?\s*\d+"
            r")\b"
        ),
    ),
    (
        "periodic_roi_claim",
        "Advertises fixed daily/weekly/monthly ROI",
        re.compile(
            r"(?i)\b(?:earn|make|get|guaranteed?)\s+(?:up\s+to\s+)?\d{1,3}\s*%\s*"
            r"(?:daily|weekly|monthly|every\s+(?:day|week|month)|roi|returns?)\b"
        ),
    ),
    (
        "paid_signal_selling",
        "Promotes paid VIP signals or off-platform signal groups",
        re.compile(
            r"(?i)\b(?:"
            r"(?:join|subscribe\s+to|pay\s+for)\s+(?:my|our)\s+(?:vip|premium|paid)\s+signals?|"
            r"vip\s+signal\s+(?:group|channel|room)|"
            r"dm\s+(?:me\s+)?for\s+(?:vip|paid|daily|sure)\s+signals?|"
            r"mentorship\s+slot.*(?:\$|₦|ngn|usdt)"
            r")\b"
        ),
    ),
    (
        "unauthorized_fund_management",
        "Solicits account management, pooled funds, or crypto deposits (NG SEC restricted)",
        re.compile(
            r"(?i)\b(?:"
            r"(?:i|we)\s+(?:can\s+)?manage\s+your\s+(?:trading\s+)?account|"
            r"account\s+management\s+(?:available|service|dm|profit\s+share)|"
            r"investment\s+pool|"
            r"send\s+(?:me\s+|us\s+)?(?:usdt|btc|bitcoin|naira|funds|capital)\s+to\s+trade|"
            r"invest\s+(?:with\s+me|with\s+us|now)\s+and\s+(?:earn|get|receive)"
            r")\b"
        ),
    ),
]


def normalize_text(text: str) -> str:
    """Strip zero-width obfuscation and normalize Unicode compatibility forms."""
    s = unicodedata.normalize("NFKC", text or "")
    s = _ZERO_WIDTH_RE.sub("", s)
    return s.strip()


def uppercase_ratio(text: str) -> float:
    """Return fraction of alphabetic characters that are uppercase."""
    letters = [ch for ch in (text or "") if ch.isalpha()]
    if len(letters) < 12:
        return 0.0
    upper = sum(1 for ch in letters if ch.isupper())
    return upper / len(letters)


def detect_banned_links(text: str) -> list[dict[str, str]]:
    clean = normalize_text(text)
    hits: list[dict[str, str]] = []
    for code, pat in _URL_PATTERNS:
        m = pat.search(clean)
        if m:
            hits.append({"rule": code, "excerpt": m.group(0)[:80]})
    return hits


def detect_ng_sec_triggers(text: str) -> list[dict[str, str]]:
    clean = normalize_text(text)
    hits: list[dict[str, str]] = []
    for code, desc, pat in _NG_SEC_PATTERNS:
        m = pat.search(clean)
        if m:
            hits.append({"rule": code, "description": desc, "excerpt": m.group(0)[:100]})
    return hits


def strip_links_for_bio(bio: str) -> str:
    """Sanitize a trader's profile bio by removing URLs/handles and enforcing length."""
    clean = normalize_text(bio)
    for _, pat in _URL_PATTERNS:
        clean = pat.sub("[link removed]", clean)
    return clean[:240].strip()


@dataclass
class PrecheckResult:
    ok: bool = True
    moderation_state: str = "published"  # published | unsuggested | sec_hold | blocked
    blocking_errors: list[dict[str, str]] = field(default_factory=list)
    warnings: list[dict[str, str]] = field(default_factory=list)
    sec_triggers: list[dict[str, str]] = field(default_factory=list)
    quality_score: int = 100

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "moderation_state": self.moderation_state,
            "blocking_errors": self.blocking_errors,
            "warnings": self.warnings,
            "sec_triggers": self.sec_triggers,
            "quality_score": self.quality_score,
            "disclaimer": RISK_DISCLAIMER,
        }


def evaluate_post(
    *,
    post_type: str,
    title: str,
    body: str,
    symbol: str = "",
    timeframe: str = "",
    direction: str = "neutral",
    has_snapshot: bool = False,
    drawings_count: int = 0,
    indicators: Optional[list[str]] = None,
    disclaimer_accepted: bool = True,
    is_staff: bool = False,
) -> PrecheckResult:
    """Run all pre-publish quality, link/scam, and Nigerian SEC compliance checks."""
    res = PrecheckResult()
    t = normalize_text(title)
    b = normalize_text(body)
    combined = f"{t}\n{b}".strip()
    inds = [x for x in (indicators or []) if str(x).strip()]

    if post_type not in POST_TYPES:
        res.blocking_errors.append({"code": "invalid_type", "message": "Unsupported post type."})

    # 1. Required fields by post_type
    if post_type == "idea":
        if len(t) < 6 or len(t) > 140:
            res.blocking_errors.append({
                "code": "title_length",
                "message": "Idea title must be between 6 and 140 characters.",
            })
        if len(b) < 40:
            res.blocking_errors.append({
                "code": "body_too_short",
                "message": "Please explain your chart thesis and invalidation (at least 40 characters).",
            })
        if len(b) > 8000:
            res.blocking_errors.append({
                "code": "body_too_long",
                "message": "Idea description exceeds the 8,000-character limit.",
            })
        if not symbol.strip():
            res.blocking_errors.append({"code": "symbol_required", "message": "Select a chart symbol."})
        if not timeframe.strip():
            res.blocking_errors.append({"code": "timeframe_required", "message": "Select a timeframe."})
        if direction not in DIRECTIONS:
            res.blocking_errors.append({"code": "invalid_direction", "message": "Direction must be long, short, or neutral."})
        if not has_snapshot:
            res.blocking_errors.append({
                "code": "snapshot_required",
                "message": "Published ideas require an attached chart snapshot.",
            })
        if not disclaimer_accepted:
            res.blocking_errors.append({
                "code": "disclaimer_required",
                "message": "Confirm the educational-only risk disclaimer before publishing.",
            })
        # Block zero-analysis ideas completely if BOTH drawings == 0 AND indicators == 0 AND body < 120
        if drawings_count <= 0 and len(inds) == 0:
            if len(b) < 120:
                res.blocking_errors.append({
                    "code": "no_chart_analysis",
                    "message": "Add at least one drawing or indicator to the chart before publishing an idea.",
                })
            else:
                res.warnings.append({
                    "code": "no_drawings_borderline",
                    "message": "No chart drawings or indicators detected — this idea will be published as Unsuggested (visible on your profile/link, not featured in Popular).",
                })
                res.quality_score -= 35

    elif post_type == "mind":
        if len(b) < 3 or len(b) > 500:
            res.blocking_errors.append({
                "code": "mind_length",
                "message": "Short notes must be between 3 and 500 characters.",
            })
        if not symbol.strip():
            res.blocking_errors.append({"code": "symbol_required", "message": "Select a market symbol for your note."})

    elif post_type == "feature":
        if len(t) < 6 or len(t) > 140:
            res.blocking_errors.append({
                "code": "title_length",
                "message": "Feature title must be between 6 and 140 characters.",
            })
        if len(b) < 20 or len(b) > 4000:
            res.blocking_errors.append({
                "code": "body_length",
                "message": "Describe the workflow problem and what would help (20–4,000 characters).",
            })

    elif post_type in ("builder_update", "poll"):
        if not is_staff:
            res.blocking_errors.append({"code": "staff_only", "message": "Only the Product Team can publish Builders' Corner updates."})
        if len(t) < 4 or len(b) < 10:
            res.blocking_errors.append({"code": "content_required", "message": "Title and body are required."})

    # 2. ALL CAPS shouting check (blocks extreme caps; demotes borderline caps)
    title_caps = uppercase_ratio(t)
    body_caps = uppercase_ratio(b)
    if (len(t) >= 15 and title_caps >= 0.75) or (len(b) >= 40 and body_caps >= 0.70):
        res.blocking_errors.append({
            "code": "all_caps",
            "message": "Please avoid posting in ALL CAPS — use normal sentence case so traders can read your analysis easily.",
        })
    elif (len(t) >= 15 and title_caps >= 0.55) or (len(b) >= 40 and body_caps >= 0.50):
        res.warnings.append({
            "code": "caps_borderline",
            "message": "Heavy capitalization detected — post may be demoted from the Popular feed.",
        })
        res.quality_score -= 25

    # 3. External promo / scam links filter (staff builder updates exempt from internal URL check)
    if not is_staff:
        link_hits = detect_banned_links(combined)
        if link_hits:
            res.blocking_errors.append({
                "code": "banned_link_or_contact",
                "message": (
                    "External links, Telegram/WhatsApp invites, referral codes, and phone numbers "
                    f"are not permitted under House Rules (detected: {link_hits[0]['excerpt']})."
                ),
            })

    # 4. Borderline thin description on Ideas -> demote rather than delete
    if post_type == "idea" and 40 <= len(b) < 90:
        res.warnings.append({
            "code": "thin_description",
            "message": "Short description (< 90 chars) — consider adding your invalidation level. Borderline posts are demoted from Popular.",
        })
        res.quality_score -= 20

    # 5. Nigerian SEC compliance check (auto-hold instead of silent deletion)
    if not is_staff and post_type in ("idea", "mind"):
        sec_hits = detect_ng_sec_triggers(combined)
        if sec_hits:
            res.sec_triggers = sec_hits
            res.warnings.append({
                "code": "ng_sec_hold",
                "message": (
                    "Flagged for Nigerian SEC educational compliance review "
                    f"({sec_hits[0]['description']}: \"{sec_hits[0]['excerpt']}\"). "
                    "Edit wording now or submit to hold for Admin compliance review."
                ),
            })

    # Final disposition
    if res.blocking_errors:
        res.ok = False
        res.moderation_state = "blocked"
    elif res.sec_triggers:
        res.ok = True
        res.moderation_state = "sec_hold"
    elif res.quality_score < 75 and post_type == "idea":
        res.ok = True
        res.moderation_state = "unsuggested"
    else:
        res.ok = True
        res.moderation_state = "published"

    return res


def evaluate_comment(body: str, *, is_staff: bool = False) -> PrecheckResult:
    """Validate a comment or reply before saving."""
    res = PrecheckResult()
    b = normalize_text(body)
    if len(b) < 2 or len(b) > 2000:
        res.blocking_errors.append({"code": "comment_length", "message": "Comment must be between 2 and 2,000 characters."})
    if len(b) >= 25 and uppercase_ratio(b) >= 0.75:
        res.blocking_errors.append({"code": "all_caps", "message": "Please avoid commenting in ALL CAPS."})
    if not is_staff:
        link_hits = detect_banned_links(b)
        if link_hits:
            res.blocking_errors.append({
                "code": "banned_link_or_contact",
                "message": f"External links or off-platform contact details are blocked ({link_hits[0]['excerpt']}).",
            })
        sec_hits = detect_ng_sec_triggers(b)
        if sec_hits:
            res.blocking_errors.append({
                "code": "ng_sec_comment_blocked",
                "message": (
                    "This comment appears to promise returns or solicit off-platform trading "
                    f"({sec_hits[0]['description']}), which is prohibited under our Nigerian SEC educational policy."
                ),
            })
    if res.blocking_errors:
        res.ok = False
        res.moderation_state = "blocked"
    return res


def compute_hot_score(votes_count: int, comments_count: int, created_at: int, *, editors_pick: bool = False) -> float:
    """Time-decayed HackerNews/Reddit-style ranking score for the Popular feed."""
    engagement = max(0.0, float(votes_count) + 0.6 * float(comments_count) + (8.0 if editors_pick else 0.0))
    order = math.log10(max(1.0, engagement + 1.0))
    epoch_ref = 1767225600.0  # 2026-01-01 UTC
    age_units = (float(created_at) - epoch_ref) / 45000.0
    return round(order + age_units, 6)
