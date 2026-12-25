import { isSyntheticSymbol, REGULAR_SYMBOLS, SYNTHETIC_SYMBOLS } from './derivFeed.js';
/**
 * Evaluates real-world UTC session, weekend, and global holiday liquidity context
 * so APEX knows *when* regular Forex/Gold liquidity is genuinely institutional vs thin/closed.
 */
export function evaluateCalendarLiquidityContext(nowMs = Date.now()) {
    const d = new Date(nowMs);
    const utcDay = d.getUTCDay(); // 0=Sun, 6=Sat
    const utcHour = d.getUTCHours();
    const utcMonth = d.getUTCMonth() + 1; // 1-12
    const utcDate = d.getUTCDate();
    // Forex & Gold closed Friday 22:00 UTC -> Sunday 22:00 UTC
    const isWeekend = utcDay === 6 ||
        (utcDay === 0 && utcHour < 22) ||
        (utcDay === 5 && utcHour >= 22);
    // Major global bank holiday windows (Christmas Eve/Day/Boxing Day, New Year's Eve/Day)
    const isHolidayThinLiquidity = (utcMonth === 12 && (utcDate === 24 || utcDate === 25 || utcDate === 26 || utcDate === 31)) ||
        (utcMonth === 1 && utcDate === 1);
    // Dead institutional rollover / pre-Tokyo lull (21:00–00:30 UTC)
    const isRolloverDeadZone = utcHour >= 21 || utcHour === 0;
    let sessionLabel = 'TYO / Asian';
    if (utcHour >= 12 && utcHour < 16)
        sessionLabel = 'LDN/NY Overlap (Peak)';
    else if (utcHour >= 7 && utcHour < 12)
        sessionLabel = 'London Session';
    else if (utcHour >= 16 && utcHour < 21)
        sessionLabel = 'New York Session';
    else if (utcHour >= 21 || utcHour < 6)
        sessionLabel = 'SYD/TYO Off-Peak';
    let calendarNote = null;
    let regularPenalty = 0;
    if (isWeekend) {
        calendarNote = 'Weekend Forex/Gold Market Closure — Deriv Synthetics 24/7 active';
        regularPenalty = 45;
    }
    else if (isHolidayThinLiquidity) {
        const label = utcMonth === 12 && utcDate === 24
            ? 'Christmas Eve (Dec 24)'
            : utcMonth === 12 && utcDate === 25
                ? 'Christmas Day (Dec 25)'
                : utcMonth === 12 && utcDate === 26
                    ? 'Boxing Day (Dec 26)'
                    : 'New Year Bank Holiday';
        calendarNote = `${label} thin institutional bank liquidity`;
        regularPenalty = 24;
    }
    else if (isRolloverDeadZone) {
        calendarNote = 'NY Close / Rollover low-liquidity window (21:00–01:00 UTC)';
        regularPenalty = 20;
    }
    else if (utcHour >= 1 && utcHour < 7) {
        calendarNote = 'Asian session — moderate FX liquidity before London open';
        regularPenalty = 10;
    }
    return {
        isWeekend,
        isHolidayThinLiquidity,
        isRolloverDeadZone,
        sessionLabel,
        calendarNote,
        regularPenalty,
    };
}
/**
 * Computes a live 0–100 liquidity & impulse reaction score for a single symbol
 * based on recent 6-bar displacement vs ATR, intraday movement, structure clarity, and absence of chop.
 */
export function computeSymbolReactionScore(member) {
    const { candles, technical, aria, sentinel, oracle } = member;
    const atr = Math.max(technical.atr14, 1e-6);
    const recent6 = candles.slice(-6);
    const recentHigh = recent6.length ? Math.max(...recent6.map((c) => c.high)) : technical.price;
    const recentLow = recent6.length ? Math.min(...recent6.map((c) => c.low)) : technical.price;
    const recentExpansionAtr = Number(((recentHigh - recentLow) / atr).toFixed(2));
    const absMovePct = Math.abs(technical.changePct);
    const isSyn = isSyntheticSymbol(member.symbol);
    // Stagnation detection (flat dead candles on Forex/Gold majors)
    const isStagnant = !isSyn &&
        member.symbol !== 'BTC/USD' &&
        ((absMovePct < 0.1 && recentExpansionAtr < 1.15) ||
            (sentinel.regime === 'CHOP_RANGE' && aria.scorePct < 70));
    let score = 25;
    // Structure + ARIA confluence contribution
    score += Math.round((aria.scorePct / 100) * 34);
    // Real price displacement contribution
    if (absMovePct >= 1.2)
        score += 18;
    else if (absMovePct >= 0.45)
        score += 13;
    else if (absMovePct >= 0.18)
        score += 8;
    else if (absMovePct < 0.08)
        score -= 12;
    // Recent 6-bar liquidity expansion vs ATR
    if (recentExpansionAtr >= 1.8)
        score += 12;
    else if (recentExpansionAtr >= 1.1)
        score += 6;
    else if (recentExpansionAtr < 0.75)
        score -= 10;
    if (oracle.agreesWithAria)
        score += 8;
    if (sentinel.regime === 'PULLBACK_IN_TREND' || sentinel.regime === 'TRENDING_EXPANSION') {
        score += 7;
    }
    else if (sentinel.regime === 'CHOP_RANGE') {
        score -= 18;
    }
    if (!sentinel.spreadHealthy)
        score -= 22;
    return {
        reactionScore: Math.max(5, Math.min(100, Math.round(score))),
        isStagnant,
        recentExpansionAtr,
    };
}
/**
 * Autonomous Market Regime & Liquidity Router.
 * Continuously compares Regular Markets (XAU/USD, EUR/USD, GBP/USD, USD/JPY, BTC/USD)
 * against 24/7 Deriv Synthetics (R_100, R_75, R_50, 1HZ100V, 1HZ75V) to decide:
 *   - REGULAR_PRIME: Institutional Forex/Gold liquidity is active & reacting strongly
 *   - HYBRID_OPPORTUNISTIC: Both venues active — cherry-pick A+ across both
 *   - SYNTHETICS_ROTATION: Regular liquidity is thin/holiday/off-session/stagnant → focus Deriv Synthetics 24/7
 */
export function evaluateMarketRegime(params) {
    const { members, activeAccountKind, newsBlackoutActiveOnRegular, autoSwitchEnabled, lastSwitchedAt, feedSource = 'REPLAY', nowMs = Date.now(), } = params;
    const cal = evaluateCalendarLiquidityContext(nowMs);
    const regularMembers = members.filter((m) => REGULAR_SYMBOLS.includes(m.symbol));
    const syntheticMembers = members.filter((m) => SYNTHETIC_SYMBOLS.includes(m.symbol));
    // CRITICAL: When DERIV_LIVE is active and Forex/Gold are closed (weekends / holidays),
    // closed markets have isLiveFeed === false — NEVER score fake replay fallback candles as live FX liquidity!
    const closedRegularCount = feedSource === 'DERIV_LIVE'
        ? regularMembers.filter((m) => m.isLiveFeed === false).length
        : 0;
    const liveRegularMembers = feedSource === 'DERIV_LIVE'
        ? regularMembers.filter((m) => m.isLiveFeed !== false)
        : regularMembers;
    const regScored = liveRegularMembers.map((m) => ({
        member: m,
        ...computeSymbolReactionScore(m),
    }));
    const synScored = syntheticMembers.map((m) => ({
        member: m,
        ...computeSymbolReactionScore(m),
    }));
    const avg = (nums) => nums.length === 0 ? 0 : nums.reduce((a, b) => a + b, 0) / nums.length;
    const regularAvgMovePct = Number(avg(liveRegularMembers.map((m) => Math.abs(m.technical.changePct))).toFixed(2));
    const syntheticsAvgMovePct = Number(avg(syntheticMembers.map((m) => Math.abs(m.technical.changePct))).toFixed(2));
    // Actionable high-quality setups per venue
    const regularActiveSetups = regScored.filter((s) => !s.isStagnant &&
        s.member.aria.scorePct >= 75 &&
        s.member.sentinel.allowExecution &&
        s.member.oracle.agreesWithAria).length;
    const syntheticsActiveSetups = synScored.filter((s) => s.member.aria.scorePct >= 70 &&
        s.member.sentinel.allowExecution &&
        s.member.oracle.agreesWithAria).length;
    // Score each venue using top-2 best setups blended with venue average
    const top2Reg = [...regScored]
        .sort((a, b) => b.reactionScore - a.reactionScore)
        .slice(0, 2);
    const top2Syn = [...synScored]
        .sort((a, b) => b.reactionScore - a.reactionScore)
        .slice(0, 2);
    // Penalize regular liquidity heavily whenever Forex/Gold markets are actually closed on Deriv!
    const closedMarketPenalty = closedRegularCount >= 3 ? 45 : closedRegularCount * 12;
    let rawRegScore = regScored.length === 0
        ? 5
        : avg(top2Reg.map((s) => s.reactionScore)) * 0.65 +
            avg(regScored.map((s) => s.reactionScore)) * 0.35 -
            cal.regularPenalty -
            closedMarketPenalty;
    if (newsBlackoutActiveOnRegular)
        rawRegScore -= 25;
    const regularLiquidityScore = Math.max(5, Math.min(100, Math.round(rawRegScore)));
    const rawSynScore = avg(top2Syn.map((s) => s.reactionScore)) * 0.7 +
        avg(synScored.map((s) => s.reactionScore)) * 0.3 +
        (syntheticsActiveSetups >= 2 ? 8 : syntheticsActiveSetups === 1 ? 4 : 0);
    const syntheticsOpportunityScore = Math.max(10, Math.min(100, Math.round(rawSynScore)));
    const syntheticsPermittedOnAccount = activeAccountKind === 'paper';
    const accountConstraintNote = !syntheticsPermittedOnAccount
        ? 'Active cTrader broker account cannot execute Deriv Synthetics — switch to Paper / Deriv to trade Synthetics Rotation.'
        : null;
    let mode = 'HYBRID_OPPORTUNISTIC';
    if (syntheticsPermittedOnAccount &&
        (cal.isWeekend ||
            closedRegularCount >= 3 ||
            newsBlackoutActiveOnRegular ||
            (regularLiquidityScore < 52 && syntheticsOpportunityScore >= 52) ||
            (regularActiveSetups === 0 &&
                syntheticsActiveSetups >= 1 &&
                syntheticsOpportunityScore >= regularLiquidityScore + 10))) {
        mode = 'SYNTHETICS_ROTATION';
    }
    else if (regularLiquidityScore >= 68 &&
        regularLiquidityScore >= syntheticsOpportunityScore - 5 &&
        !cal.isWeekend) {
        mode = 'REGULAR_PRIME';
    }
    else if (!syntheticsPermittedOnAccount) {
        mode = 'REGULAR_PRIME';
    }
    // Pick the highest-conviction recommended focus symbol for the active routed venue
    const rankPool = mode === 'SYNTHETICS_ROTATION'
        ? synScored
        : mode === 'REGULAR_PRIME'
            ? regScored
            : [...synScored, ...regScored];
    const sortedPool = [...rankPool].sort((a, b) => {
        const aPos = a.member.hasOpenPosition ? 1 : 0;
        const bPos = b.member.hasOpenPosition ? 1 : 0;
        if (bPos !== aPos)
            return bPos - aPos;
        const aAction = a.member.aria.scorePct >= 75 && a.member.oracle.agreesWithAria ? 1 : 0;
        const bAction = b.member.aria.scorePct >= 75 && b.member.oracle.agreesWithAria ? 1 : 0;
        if (bAction !== aAction)
            return bAction - aAction;
        return b.reactionScore - a.reactionScore;
    });
    const recommendedFocusSymbol = sortedPool[0]?.member.symbol ?? (mode === 'SYNTHETICS_ROTATION' ? 'R_100' : 'XAU/USD');
    const topSynNames = [...synScored]
        .sort((a, b) => b.reactionScore - a.reactionScore)
        .slice(0, 3)
        .map((s) => `${s.member.symbol} (${s.member.aria.scorePct}%)`)
        .join(', ');
    let headline = '';
    let contextReason = '';
    if (mode === 'SYNTHETICS_ROTATION') {
        headline = `SYNTHETICS ROTATION · 24/7 Active (${syntheticsOpportunityScore}/100)`;
        const closedTag = closedRegularCount >= 3
            ? `${closedRegularCount}/5 Regular FX/Gold markets are currently CLOSED on Deriv. `
            : cal.calendarNote
                ? `${cal.calendarNote}. `
                : '';
        contextReason = `${closedTag}Regular liquidity is ${regularLiquidityScore}/100 (${regularActiveSetups} A+ setups) while Deriv Synthetics stream 24/7 with strong directional flow (${syntheticsOpportunityScore}/100, avg move ${syntheticsAvgMovePct}%). APEX rotated focus to ${topSynNames}.`;
    }
    else if (mode === 'REGULAR_PRIME') {
        headline = `REGULAR PRIME · ${cal.sessionLabel} (${regularLiquidityScore}/100)`;
        contextReason = !syntheticsPermittedOnAccount && regularLiquidityScore < 52
            ? `Regular liquidity is quiet (${regularLiquidityScore}/100), but active cTrader account restricts Deriv Synthetics. Staying selective on Regular pairs (${regularActiveSetups} setups).`
            : `Institutional liquidity active during ${cal.sessionLabel} (Regular ${regularLiquidityScore}/100 vs Synthetics ${syntheticsOpportunityScore}/100). Prioritizing Forex/Gold/Crypto while Synthetics remain on standby.`;
    }
    else {
        headline = `HYBRID DESK · Regular ${regularLiquidityScore} / Synthetics ${syntheticsOpportunityScore}`;
        contextReason = `${cal.calendarNote ? `${cal.calendarNote}. ` : ''}Scanning both Regular Markets (${regularActiveSetups} ready) and 24/7 Deriv Synthetics (${syntheticsActiveSetups} ready) simultaneously — taking only the cleanest A+ setups across either venue.`;
    }
    return {
        mode,
        regularLiquidityScore,
        syntheticsOpportunityScore,
        regularAvgMovePct,
        syntheticsAvgMovePct,
        regularActiveSetups,
        syntheticsActiveSetups,
        sessionContext: cal.sessionLabel,
        calendarNote: cal.calendarNote,
        headline,
        contextReason,
        recommendedFocusSymbol,
        syntheticsPermittedOnAccount,
        accountConstraintNote,
        autoSwitchEnabled,
        lastSwitchedAt,
    };
}
//# sourceMappingURL=marketRouter.js.map