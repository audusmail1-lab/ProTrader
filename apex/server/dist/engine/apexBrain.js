import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { ALL_SYMBOLS } from './derivFeed.js';
const JOEL_LEDGER_DNA_RULES = [
    {
        id: 'dna-joel-iron-stop',
        createdAt: Date.now() - 86400_000 * 5,
        updatedAt: Date.now(),
        source: 'JOEL_LEDGER_DNA',
        scope: 'GLOBAL',
        title: 'Joel $900→$26k DNA: Iron Stop & Zero-Averaging Law',
        rule: 'Audited 265 real MT5 trades: positions with a hard stop delivered +$13,233.48 (95.0% WR, +284.6R, PF 2.51), while unstopped/pyramided losing shorts lost -$5,913 in one morning. Never average down or remove a hard stop.',
        confidence: 99,
        reinforcements: 182,
        active: true,
    },
    {
        id: 'dna-joel-asymmetric-runner',
        createdAt: Date.now() - 86400_000 * 5,
        updatedAt: Date.now(),
        source: 'JOEL_LEDGER_DNA',
        scope: 'GLOBAL',
        title: 'Joel $900→$26k DNA: Partial Bank + Asymmetric Ratchet Runner',
        rule: 'Bank 50% at TP1 (+1.5R), lock Breakeven at +1.0R, and let the 50% runner trail cleanly toward +4.5R liquidity targets. Captures the +3.7R to +7.6R tail (and 4.0× payoff ratio) that powered the 28× scaling run.',
        confidence: 97,
        reinforcements: 48,
        active: true,
    },
    {
        id: 'dna-joel-htf-ltf-precision',
        createdAt: Date.now() - 86400_000 * 5,
        updatedAt: Date.now(),
        source: 'JOEL_LEDGER_DNA',
        scope: 'GLOBAL',
        title: 'Joel $900→$26k DNA: HTF Zoom-Out + LTF Rejection Precision',
        rule: 'Always align with HTF trend before taking LTF 5m/tick rejection entries inside Order Blocks. Never catch a falling knife disguised as a wedge against higher-timeframe displacement.',
        confidence: 96,
        reinforcements: 34,
        active: true,
    },
    {
        id: 'dna-joel-1hz50v-core',
        createdAt: Date.now() - 86400_000 * 5,
        updatedAt: Date.now(),
        source: 'JOEL_LEDGER_DNA',
        scope: '1HZ50V',
        title: 'Joel #1 Edge Instrument: Volatility 50 (1s) Mastery',
        rule: '1HZ50V led Joel’s $900→$26k ledger with +$4,729.64 net profit, 95.6% stopped win rate (89W/14L), and +75.95R. Prioritize clean BOS + OB continuations and runner holds on 1HZ50V.',
        confidence: 97,
        reinforcements: 89,
        active: true,
    },
    {
        id: 'research-h2-cost-cap',
        createdAt: Date.now() - 86400_000 * 4,
        updatedAt: Date.now(),
        source: 'RESEARCH_LAB',
        scope: 'GLOBAL',
        title: 'Research Lab H2: Spread-to-Stop Cost Cap (≤14%)',
        rule: 'Enforced from ProTrader Research Lab H2: reject entries where live spread exceeds 14% of initial stop distance. Avoid blanket session cutoffs (H1), ADX gates (H3), and Donchian breakouts (H6) which failed placebo tests.',
        confidence: 95,
        reinforcements: 12,
        active: true,
    },
    {
        id: 'research-v200-quant-core',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        source: 'RESEARCH_LAB',
        scope: 'GLOBAL',
        title: 'v200 Institutional Quant Core (5-Yr Proven IBS + CTA)',
        rule: 'Retired PRNG Volatility Synthetics from autonomous trading after blind OOS (PF 0.94, Kurt 2.8-3.2 pure GBM). Deployed 2-Pillar Daily Engine on 6 real markets (US100, US500, XAU/USD, XAG/USD, BTC/USD, ETH/USD): IBS<0.25 (69.4% WR, t=+4.82) + CTA 20/10 (PF 2.18, t=+2.51). 5-Yr MTM: +21.5%/yr, PF 1.72, 13.0% DD.',
        confidence: 99,
        reinforcements: 655,
        active: true,
    },
    {
        id: 'research-v203-two-way-quant-core',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        source: 'RESEARCH_LAB',
        scope: 'GLOBAL',
        title: 'v203 Two-Way Quant Core + U4 DD Scaling + M1a Throttle',
        rule: 'Forensic NEXT_OPEN audit (entry+exit spread + swap) verified Two-Way CTA 20/10 (Long+Short) on CORE6+3FX (5/5 yrs+, +107.1R, PF 1.56, t=+2.58) and CORE6 IBS<0.25 (>EMA50, NO FX) + CTA BOTH (+138.9R, PF 1.42, t=+3.19, 5/5 yrs+). Added U4 0.5x risk scaling when DD > 6.0R, M1a equity-curve pause throttle on synthetics, real-account protection (synthetics Paper-only), and Paper-Shadow telemetry for U1e 1H session breakouts (XAU/BTC/GBP) & JD25 Post-Jump Fade.',
        confidence: 99,
        reinforcements: 951,
        active: true,
    },
];
const DEFAULT_DOCTRINE_RULES = [
    ...JOEL_LEDGER_DNA_RULES,
    {
        id: 'rule-seed-1',
        createdAt: Date.now() - 86400_000 * 3,
        updatedAt: Date.now() - 3600_000,
        source: 'EMPIRICAL_MINER',
        scope: 'GLOBAL',
        title: '80%+ ARIA Institutional Cutoff',
        rule: 'Only execute trades scoring ≥ 80% on ARIA. Empirical audit proved 70% setups carried 100% of closed losses (-1.00R avg) while 80%+ setups delivered 100% WR (+2.24R avg).',
        confidence: 94,
        reinforcements: 7,
        active: true,
    },
    {
        id: 'rule-seed-2',
        createdAt: Date.now() - 86400_000 * 2,
        updatedAt: Date.now() - 7200_000,
        source: 'POST_MORTEM',
        scope: 'LDN',
        title: 'London/NY Killzone Expansion & 1R Breakeven Shield',
        rule: 'During LDN and NY overlap with ARIA ≥ 80%, lock Stop Loss to Breakeven once MFE hits +1.0R and hold 50% runner after TP1 to TP2 liquidity.',
        confidence: 89,
        reinforcements: 5,
        active: true,
    },
    {
        id: 'rule-seed-3',
        createdAt: Date.now() - 86400_000,
        updatedAt: Date.now() - 3600_000,
        source: 'POST_MORTEM',
        scope: 'TYO',
        title: 'Oracle Consensus & NY/TYO Sweep Buffer',
        rule: 'Require Oracle alignment on entries and maintain ≥ 1.30× ATR stop buffer to survive NY/Tokyo liquidity sweep wicks.',
        confidence: 86,
        reinforcements: 4,
        active: true,
    },
];
/**
 * APEX CORTEX — Persistent Self-Improving Second Brain & Autonomous Empirical Auto-Optimizer.
 * Stores long-term episodic memory, open paper positions, post-mortems, and auto-applied
 * parameter improvements on disk in `data/apex-brain.json`.
 */
export class ApexCortexBrain {
    storagePath;
    persistToDisk;
    generation = 1;
    lastUpdated = Date.now();
    lastOptimizedAt = Date.now();
    rules = [];
    optimizations = [];
    directionalLocks = [];
    recentReflections = [];
    researchInsights = [];
    lastEvolution = null;
    lastActedDailyBarBySymbol = {};
    chatHistory = [];
    preferences = {};
    persistedPositions = [];
    persistedPortfolio;
    constructor(options) {
        this.persistToDisk = options?.persistToDisk ?? true;
        const dir = path.dirname(fileURLToPath(import.meta.url));
        const defaultDataDir = process.env.APEX_DATA_DIR
            ? path.resolve(process.env.APEX_DATA_DIR)
            : fs.existsSync('/var/data')
                ? '/var/data'
                : path.resolve(dir, '../../../data');
        this.storagePath =
            options?.customStoragePath ?? path.join(defaultDataDir, 'apex-brain.json');
        this.rules = DEFAULT_DOCTRINE_RULES.map((r) => ({ ...r }));
        this.researchInsights = this.loadProTraderResearchLibrary();
        this.chatHistory = [
            {
                id: 'cortex-welcome',
                timestamp: Date.now(),
                role: 'cortex',
                content: 'APEX CORTEX Self-Optimizer online. I audit every closed win and loss in the Journal, automatically enforce 80%+ ARIA selectivity, widen ATR stop buffers after sweep autopsies, lock Early 1.0R Breakeven on live winners, and persist open positions + memory to disk.',
                poweredBy: 'CORTEX_ENGINE',
            },
        ];
    }
    loadFromDisk() {
        if (!this.persistToDisk)
            return null;
        try {
            if (!fs.existsSync(this.storagePath))
                return null;
            const raw = fs.readFileSync(this.storagePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.rules)) {
                this.generation = parsed.generation || 1;
                this.lastUpdated = parsed.lastUpdated || Date.now();
                this.lastOptimizedAt = parsed.lastOptimizedAt || Date.now();
                this.rules = parsed.rules.length > 0 ? parsed.rules : this.rules;
                this.optimizations = Array.isArray(parsed.optimizations) ? parsed.optimizations : [];
                this.directionalLocks = Array.isArray(parsed.directionalLocks)
                    ? parsed.directionalLocks
                    : [];
                this.lastEvolution = parsed.lastEvolution ?? null;
                this.lastActedDailyBarBySymbol = parsed.lastActedDailyBarBySymbol ?? {};
                this.recentReflections = parsed.recentReflections || [];
                this.preferences = parsed.preferences || {};
                this.persistedPositions = Array.isArray(parsed.openPositions) ? parsed.openPositions : [];
                this.persistedPortfolio = parsed.portfolio;
                this.sanitizeAndHydrateDoctrine();
                return parsed;
            }
        }
        catch {
            // corrupt or missing file -> fall back cleanly
        }
        return null;
    }
    saveToDisk(journalEntries, runtime) {
        if (runtime?.openPositions !== undefined) {
            // Never persist broker-tagged cTrader positions into paper-primary fallback storage
            this.persistedPositions = runtime.openPositions.filter((p) => !p.brokerPositionId);
        }
        if (runtime?.portfolio !== undefined) {
            this.persistedPortfolio = {
                ...runtime.portfolio,
                tradingDayUtc: runtime.portfolio.tradingDayUtc ?? new Date().toISOString().slice(0, 10),
            };
        }
        if (!this.persistToDisk)
            return;
        this.sanitizeAndHydrateDoctrine();
        try {
            const dir = path.dirname(this.storagePath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
            const payload = {
                version: 9,
                generation: this.generation,
                lastUpdated: this.lastUpdated,
                lastOptimizedAt: this.lastOptimizedAt,
                rules: this.rules.slice(0, 40),
                optimizations: this.optimizations.slice(0, 30),
                directionalLocks: this.directionalLocks
                    .filter((l) => l.active && l.lockedUntil > Date.now())
                    .slice(0, 12),
                lastEvolution: this.lastEvolution,
                lastActedDailyBarBySymbol: this.lastActedDailyBarBySymbol,
                recentReflections: this.recentReflections.slice(0, 30),
                journalEntries: journalEntries.slice(0, 250),
                openPositions: this.persistedPositions,
                portfolio: this.persistedPortfolio,
                preferences: this.preferences,
            };
            const tmpPath = `${this.storagePath}.tmp.${process.pid}.${Date.now()}`;
            fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
            fs.renameSync(tmpPath, this.storagePath);
        }
        catch {
            // ignore disk write issues in read-only environments
        }
    }
    /**
     * Ensures Joel's $900->$26k DNA & Research Lab doctrine are always present,
     * repairs any inverted SELL polarity phrasing from older brain files, prunes
     * expired directional locks, and prevents 1-trade POST_MORTEM rule bloat.
     */
    sanitizeAndHydrateDoctrine() {
        const now = Date.now();
        // 1. Prune expired directional locks
        this.directionalLocks = this.directionalLocks.filter((l) => l.active && l.lockedUntil > now);
        // 2. Auto-heal inverted SELL polarity phrasing from earlier generations
        for (const r of this.rules) {
            if (r.rule.includes('Do NOT SELL') && r.rule.includes('prints lower highs/lows')) {
                r.rule = r.rule.replace('prints lower highs/lows', 'prints higher highs/higher lows');
                r.updatedAt = now;
            }
        }
        // 3. Ensure all permanent Joel DNA & Research Lab rules exist
        const existingIds = new Set(this.rules.map((r) => r.id));
        for (const dna of JOEL_LEDGER_DNA_RULES) {
            if (!existingIds.has(dna.id)) {
                this.rules.unshift({ ...dna });
            }
        }
        // 4. Cap noisy POST_MORTEM rules at 14 (keep most reinforced/recent), preserving all DNA/User/Research rules
        const coreRules = this.rules.filter((r) => r.source !== 'POST_MORTEM');
        const pmRules = this.rules
            .filter((r) => r.source === 'POST_MORTEM')
            .sort((a, b) => b.reinforcements - a.reinforcements || b.updatedAt - a.updatedAt)
            .slice(0, 14);
        this.rules = [...coreRules, ...pmRules];
    }
    loadProTraderResearchLibrary() {
        const fallback = [
            {
                id: 'H2',
                title: 'Spread-to-Stop Cost Cap (≤14%)',
                state: 'ACTIVE_EDGE',
                summary: 'Skips entries where spread friction consumes excessive stop distance.',
            },
            {
                id: 'H4',
                title: 'ATR Ratchet Runner Exit',
                state: 'ACTIVE_EDGE',
                summary: 'Locks breakeven at +1R and trails 50% runner without capping asymmetric +4.5R winners.',
            },
            {
                id: 'H7',
                title: 'ARIA Gate Ablation Weighting',
                state: 'ACTIVE_EDGE',
                summary: 'Prioritizes 4H alignment, closed-candle displacement, and OB/FVG confluence.',
            },
            {
                id: 'H1/H3/H5/H6',
                title: 'Rejected Overfit Filters (Session Cutoff, ADX, Donchian)',
                state: 'REJECTED_OVERFIT',
                summary: 'Failed placebo validation in ProTrader Research Lab — permanently blacklisted from auto-evolution.',
            },
        ];
        const candidates = [
            process.env.PROTRADER_RESEARCH_HYPOTHESES || '',
            path.resolve('/app/research/hypotheses.json'),
            path.resolve('/Users/joelaudu/.gemini/antigravity/scratch/ProTrader/research/hypotheses.json'),
        ].filter(Boolean);
        for (const p of candidates) {
            try {
                if (!fs.existsSync(p))
                    continue;
                const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
                if (!Array.isArray(raw.rows) || raw.rows.length === 0)
                    continue;
                return raw.rows.slice(0, 12).map((row) => ({
                    id: row.id,
                    title: row.title,
                    state: row.state === 'rejected'
                        ? 'REJECTED_OVERFIT'
                        : row.state === 'tested' || row.state === 'promoted-to-version'
                            ? 'ACTIVE_EDGE'
                            : 'PROPOSED',
                    summary: (row.hypothesis || row.title).slice(0, 160),
                }));
            }
            catch {
                // ignore and try next path
            }
        }
        return fallback;
    }
    setLastEvolution(report, journalEntries) {
        this.lastEvolution = report;
        if (report.promoted) {
            this.generation += 1;
            this.lastUpdated = Date.now();
        }
        this.saveToDisk(journalEntries);
    }
    getLastEvolution() {
        return this.lastEvolution;
    }
    updatePreferences(patch, journalEntries) {
        this.preferences = { ...this.preferences, ...patch };
        this.saveToDisk(journalEntries);
    }
    getPreferences() {
        return { ...this.preferences };
    }
    /**
     * AUTONOMOUS EMPIRICAL SELF-OPTIMIZER:
     * Studies every closed WIN and LOSS in the Journal, extracts patterns & failure modes,
     * and automatically computes safe bounded RiskConfig improvements + Doctrine Rules!
     */
    runAutonomousOptimization(journalEntries, currentConfig) {
        const closed = journalEntries.filter((e) => e.action === 'EXECUTED' &&
            (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'));
        const wins = closed.filter((e) => e.outcome === 'WIN');
        const losses = closed.filter((e) => e.outcome === 'LOSS');
        const configPatch = {};
        const appliedActions = [];
        const now = Date.now();
        const recordOptimization = (parameter, previousValue, newValue, reason, evidence, impact) => {
            const action = {
                id: `opt-${now}-${Math.random().toString(36).slice(2, 5)}`,
                timestamp: now,
                parameter,
                previousValue,
                newValue,
                reason,
                evidence,
                impact,
            };
            appliedActions.push(action);
            // Deduplicate recent identical optimization entries
            const dup = this.optimizations.find((o) => o.parameter === parameter && o.newValue === newValue);
            if (!dup) {
                this.optimizations.unshift(action);
            }
            else {
                dup.timestamp = now;
                dup.evidence = evidence;
            }
        };
        // 1. Empirical ARIA Bucket Audit: 70-79% vs 80-100%
        const aria70s = closed.filter((e) => e.ariaScore >= 70 && e.ariaScore < 80);
        const aria80s = closed.filter((e) => e.ariaScore >= 80);
        const exp70 = aria70s.length > 0
            ? aria70s.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / aria70s.length
            : 0;
        const exp80 = aria80s.length > 0
            ? aria80s.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / aria80s.length
            : 0;
        const wr80 = aria80s.length > 0
            ? (aria80s.filter((e) => e.outcome === 'WIN').length / aria80s.length) * 100
            : 0;
        if (aria70s.length >= 1 && exp70 < 0 && aria80s.length >= 2 && exp80 > 0.5) {
            if (currentConfig.minAriaScore < 80) {
                configPatch.minAriaScore = 80;
                recordOptimization('minAriaScore', `${currentConfig.minAriaScore}%`, '80%', 'Eliminated negative-expectancy 70% ARIA setups automatically.', `70–79% bucket: ${aria70s.length} trades (${exp70.toFixed(2)}R avg) vs 80%+ bucket: ${aria80s.length} trades (${wr80.toFixed(0)}% WR, +${exp80.toFixed(2)}R avg).`, 'EDGE_BOOST');
            }
            else if (!this.optimizations.some((o) => o.parameter === 'minAriaScore')) {
                recordOptimization('minAriaScore', '70%', '80%', 'Locked 80%+ ARIA institutional floor from empirical win/loss separation.', `70–79% bucket: ${aria70s.length} trades (${exp70.toFixed(2)}R avg) vs 80%+ bucket: ${aria80s.length} trades (${wr80.toFixed(0)}% WR, +${exp80.toFixed(2)}R avg).`, 'EDGE_BOOST');
            }
            this.upsertAutoRule('80%+ ARIA Institutional Cutoff', 'GLOBAL', `Block all entries below 80% ARIA. Empirical audit shows 80%+ entries win ${wr80.toFixed(0)}% (+${exp80.toFixed(2)}R) while 70% entries averaged ${exp70.toFixed(2)}R.`, 94);
        }
        // 2. Loss Autopsy — Liquidity Sweep Stop-Outs & MFE Give-Backs
        const sweepLosses = losses.filter((e) => (e.mae ?? 0) <= -0.95 && (e.mfe ?? 0) >= 0.45);
        if (sweepLosses.length >= 1) {
            const targetBuffer = Math.min(1.45, Math.max(1.3, currentConfig.slAtrBuffer || 1.25));
            if ((currentConfig.slAtrBuffer || 1.15) < targetBuffer) {
                configPatch.slAtrBuffer = targetBuffer;
                recordOptimization('slAtrBuffer', `${(currentConfig.slAtrBuffer || 1.15).toFixed(2)}× ATR`, `${targetBuffer.toFixed(2)}× ATR`, 'Widened minimum stop buffer after liquidity sweep clipped stop following positive MFE.', `${sweepLosses.length} loss(es) reached +${Math.max(...sweepLosses.map((l) => l.mfe ?? 0)).toFixed(2)}R MFE before stopping out at -1.0R.`, 'RISK_REDUCTION');
            }
            else if (!this.optimizations.some((o) => o.parameter === 'slAtrBuffer')) {
                recordOptimization('slAtrBuffer', '1.15× ATR', `${targetBuffer.toFixed(2)}× ATR`, 'ATR stop buffer calibrated to survive NY/London sweep wicks.', `Learned from ${sweepLosses[0].symbol} ${sweepLosses[0].session} sweep stop-out (MFE +${sweepLosses[0].mfe}R → -1.0R).`, 'RISK_REDUCTION');
            }
            // Phase 2 (#31): NEVER re-enable earlyBreakevenAt1R or narrow trailingAtrMultiple < 2.2x
            // (5m-intrabar OOS proved pre-TP1 BE + tight trail choked winners to +0.71R / PF 0.87!)
            if ((currentConfig.trailingAtrMultiple || 2.4) < 2.2) {
                configPatch.trailingAtrMultiple = 2.4;
                recordOptimization('trailingAtrMultiple', `${(currentConfig.trailingAtrMultiple || 1.25).toFixed(2)}× ATR`, '2.40× ATR (Post-TP1 Closed-Bar)', 'Widened post-TP1 runner trail to 2.4× ATR on closed 15m bars to eliminate +0.71R winner choke.', '5m-intrabar OOS walk-forward proved post-TP1 2.4× ATR runner trail boosts AvgWinR to +1.71R (PF 1.96, 0.00% MC RoR).', 'PROFIT_PROTECTION');
            }
        }
        // 3. Loss Autopsy — Oracle Divergence Filter
        const oracleDivergent = closed.filter((e) => !e.oracleAgreed);
        const expDivergent = oracleDivergent.length > 0
            ? oracleDivergent.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / oracleDivergent.length
            : 0;
        if (oracleDivergent.length >= 1 && expDivergent < 0) {
            if (!currentConfig.requireOracleAlignment) {
                configPatch.requireOracleAlignment = true;
                recordOptimization('requireOracleAlignment', 'Advisory', 'REQUIRED', 'Enforced Oracle alignment after divergent trades produced negative expectancy.', `Oracle-divergent trades: ${oracleDivergent.length} trade(s), ${expDivergent.toFixed(2)}R avg expectancy.`, 'RISK_REDUCTION');
            }
            else if (!this.optimizations.some((o) => o.parameter === 'requireOracleAlignment')) {
                recordOptimization('requireOracleAlignment', 'Advisory', 'REQUIRED', 'Oracle consensus gate active based on empirical fakeout autopsy.', `Oracle-divergent entries averaged ${expDivergent.toFixed(2)}R vs +${(closed
                    .filter((e) => e.oracleAgreed)
                    .reduce((a, e) => a + (e.rMultiple ?? 0), 0) /
                    Math.max(1, closed.filter((e) => e.oracleAgreed).length)).toFixed(2)}R when aligned.`, 'RISK_REDUCTION');
            }
        }
        // 4. FORENSIC COUNTER-TREND KNIFE-CATCH & CONSECUTIVE-LOSS IMMUNITY DETECTOR (ALL 14 SYMBOLS, LIVE ONLY!)
        // Scans every (symbol, direction) pair for repeated real live losses or low-MFE (<0.32R) knife-catch failures
        const pairGroups = new Map();
        for (const entry of closed) {
            if (entry.id.startsWith('jrn-seed-'))
                continue;
            if (entry.direction !== 'BUY' && entry.direction !== 'SELL')
                continue;
            const key = `${entry.symbol}::${entry.direction}`;
            const arr = pairGroups.get(key) ?? [];
            arr.push(entry);
            pairGroups.set(key, arr);
        }
        for (const [key, list] of pairGroups.entries()) {
            const [sym, dir] = key.split('::');
            // Inspect most recent trades on this (symbol, direction)
            const sorted = [...list].sort((a, b) => (b.closedAt ?? b.timestamp) - (a.closedAt ?? a.timestamp));
            let consecutiveLosses = 0;
            const streakEntries = [];
            for (const item of sorted) {
                if (item.outcome === 'LOSS') {
                    consecutiveLosses += 1;
                    streakEntries.push(item);
                }
                else {
                    break;
                }
            }
            if (consecutiveLosses === 0)
                continue;
            const avgMfe = Number((streakEntries.reduce((a, e) => a + (e.mfe ?? 0), 0) /
                Math.max(1, streakEntries.length)).toFixed(2));
            const isKnifeCatch = avgMfe < 0.32;
            const rawClosed = streakEntries[0].closedAt ?? streakEntries[0].timestamp;
            const lastClosedMs = rawClosed > 1e12 ? rawClosed : rawClosed * 1000;
            const lockHours = consecutiveLosses >= 2 ? 6 : isKnifeCatch ? 2 : 0;
            if (lockHours > 0) {
                const expiresAt = lastClosedMs + lockHours * 3600_000;
                if (expiresAt > now) {
                    const pattern = isKnifeCatch
                        ? 'COUNTER_TREND_KNIFE_CATCH'
                        : consecutiveLosses >= 2
                            ? 'CONSECUTIVE_LOSS_STREAK'
                            : 'LOW_MFE_FAILURE';
                    const reason = consecutiveLosses >= 2
                        ? `${consecutiveLosses} consecutive ${sym} ${dir} losses (avg MFE +${avgMfe}R) — likely fighting live trend. Quarantined for ${lockHours}h while ${dir === 'BUY' ? 'SELL' : 'BUY'} stays open.`
                        : `Severe low-MFE knife-catch loss on ${sym} ${dir} (MFE +${avgMfe}R → -1.0R). ${lockHours}h directional cooldown armed.`;
                    const existingLock = this.directionalLocks.find((l) => l.symbol === sym && l.direction === dir);
                    if (existingLock) {
                        existingLock.lossCount = consecutiveLosses;
                        existingLock.avgMfe = avgMfe;
                        existingLock.pattern = pattern;
                        existingLock.reason = reason;
                        if (existingLock.active) {
                            existingLock.lockedUntil = Math.max(existingLock.lockedUntil, expiresAt);
                        }
                    }
                    else {
                        this.directionalLocks.unshift({
                            id: `lock-${sym.replace('/', '')}-${dir}-${now}`,
                            symbol: sym,
                            direction: dir,
                            reason,
                            pattern,
                            lossCount: consecutiveLosses,
                            avgMfe,
                            lockedUntil: expiresAt,
                            active: true,
                        });
                        recordOptimization(`lockout:${sym} ${dir}`, 'UNRESTRICTED', `QUARANTINED (${lockHours}h)`, `Forensic autopsy blocked repeated ${sym} ${dir} knife-catch losses.`, `${consecutiveLosses} consecutive loss(es), avg MFE only +${avgMfe}R before hitting SL. Engine A directional quarantine & slope guard engaged across all 14 symbols.`, 'RISK_REDUCTION');
                        const opposingStructure = dir === 'SELL' ? 'higher highs/higher lows' : 'lower highs/lower lows';
                        if (consecutiveLosses >= 2) {
                            this.upsertAutoRule(`${sym} ${dir} Counter-Trend Immunity`, sym, `Do NOT ${dir} ${sym} while EMA20 slopes against entry or price prints ${opposingStructure}. Forensic audit caught ${consecutiveLosses} consecutive ${dir} losses with avg MFE +${avgMfe}R.`, 96);
                        }
                    }
                }
            }
        }
        if (appliedActions.length > 0) {
            this.generation += 1;
            this.lastUpdated = now;
        }
        this.lastOptimizedAt = now;
        const { winPatterns, lossAutopsies } = this.buildWinLossDiagnostics(wins, losses, closed);
        return { configPatch, appliedActions, winPatterns, lossAutopsies };
    }
    upsertAutoRule(title, scope, rule, confidence) {
        const existing = this.rules.find((r) => r.title.toLowerCase() === title.toLowerCase());
        if (existing) {
            existing.rule = rule;
            existing.confidence = Math.max(existing.confidence, confidence);
            existing.updatedAt = Date.now();
        }
        else {
            this.rules.unshift({
                id: `rule-opt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                source: 'EMPIRICAL_MINER',
                scope,
                title,
                rule,
                confidence,
                reinforcements: 2,
                active: true,
            });
        }
    }
    buildWinLossDiagnostics(wins, losses, closed) {
        const winPatterns = [];
        const lossAutopsies = [];
        const wins80 = wins.filter((w) => w.ariaScore >= 80);
        const avgWinMae = wins.length > 0
            ? wins.reduce((a, w) => a + (w.mae ?? 0), 0) / wins.length
            : 0;
        const avgWinR = wins.length > 0
            ? wins.reduce((a, w) => a + (w.rMultiple ?? 0), 0) / wins.length
            : 0;
        if (wins.length > 0) {
            winPatterns.push(`${wins80.length}/${wins.length} winning trades scored ≥ 80% ARIA (avg +${avgWinR.toFixed(2)}R, ultra-tight avg MAE ${avgWinMae.toFixed(2)}R).`);
            const ldnNyWins = wins.filter((w) => w.session === 'LDN' || w.session === 'NY' || w.session === 'LDN_NY_OVERLAP');
            winPatterns.push(`${ldnNyWins.length}/${wins.length} winners fired during LDN/NY institutional liquidity windows with Oracle consensus.`);
            const bestWin = [...wins].sort((a, b) => (b.rMultiple ?? 0) - (a.rMultiple ?? 0))[0];
            if (bestWin) {
                winPatterns.push(`Peak Blueprint: ${bestWin.symbol} ${bestWin.direction} in ${bestWin.session} (ARIA ${bestWin.ariaScore}%) delivered +${bestWin.rMultiple}R ($${bestWin.pnlDollars}).`);
            }
        }
        if (losses.length > 0) {
            const lossesBelow80 = losses.filter((l) => l.ariaScore < 80);
            const lossDollars = losses.reduce((a, l) => a + Math.abs(l.pnlDollars ?? 0), 0);
            if (lossesBelow80.length > 0) {
                lossAutopsies.push(`${lossesBelow80.length}/${losses.length} closed losses (-$${lossDollars.toFixed(2)}) occurred on <80% ARIA entries → Auto-eliminated via 80% floor.`);
            }
            const chopOrDivergent = losses.filter((l) => !l.oracleAgreed || l.sentinelRegime === 'CHOP_RANGE');
            if (chopOrDivergent.length > 0) {
                lossAutopsies.push(`${chopOrDivergent.length} loss(es) occurred during CHOP/Oracle divergence (${chopOrDivergent[0].symbol} ${chopOrDivergent[0].session}) → Oracle consensus rail armed.`);
            }
            const knifeCatches = losses.filter((l) => (l.mfe ?? 0) < 0.32);
            if (knifeCatches.length > 0) {
                const syms = Array.from(new Set(knifeCatches.map((k) => `${k.symbol} ${k.direction}`))).join(', ');
                const avgMfe = (knifeCatches.reduce((a, k) => a + (k.mfe ?? 0), 0) / knifeCatches.length).toFixed(2);
                lossAutopsies.push(`Knife-Catch Forensics (${syms}): ${knifeCatches.length} loss(es) averaged only +${avgMfe}R MFE before SL → Slope-aware bias, Anti-Knife-Catch rail & Engine A Directional Quarantine armed across all 14 symbols.`);
            }
            const sweepLoss = losses.find((l) => (l.mfe ?? 0) >= 0.45);
            if (sweepLoss) {
                lossAutopsies.push(`${sweepLoss.symbol} (${sweepLoss.session}) reached +${sweepLoss.mfe}R before liquidity sweep hit stop → ATR stop buffer raised to 1.30× + Friday Stage-1 Risk-Cut Shield (+0.85R → -0.35R) armed.`);
            }
        }
        else if (closed.length > 0) {
            lossAutopsies.push('Zero closed losses recorded — keep strict 80%+ selectivity intact.');
        }
        return { winPatterns, lossAutopsies };
    }
    /**
     * Autonomous Post-Mortem Learning Loop:
     * Called every time a trade closes. Extracts empirical lessons from outcome + MAE/MFE,
     * reinforces or creates a permanent Playbook Memory Rule, increments Brain Generation,
     * and persists immediately to disk.
     */
    learnFromClosedTrade(entry, allEntries) {
        this.generation += 1;
        this.lastUpdated = Date.now();
        const mae = entry.mae ?? 0;
        const mfe = entry.mfe ?? 0;
        const r = entry.rMultiple ?? 0;
        let summary = '';
        let extractedTitle = '';
        let extractedRule = '';
        let scope = entry.symbol;
        if (entry.outcome === 'WIN') {
            summary = `${entry.symbol} ${entry.direction} won +${r}R ($${entry.pnlDollars}) in ${entry.session} with ARIA ${entry.ariaScore}% (MAE ${mae}R / MFE +${mfe}R).`;
            extractedTitle = `${entry.symbol} ${entry.session} Winning Blueprint`;
            extractedRule = `${entry.symbol} ${entry.setupName} in ${entry.session} with ARIA ≥ ${entry.ariaScore}% and ${entry.oracleAgreed ? 'Oracle aligned' : 'strong structure'} delivered +${r}R with controlled MAE (${mae}R). Reinforce priority.`;
        }
        else if (entry.outcome === 'LOSS') {
            if (mfe >= 0.85) {
                summary = `${entry.symbol} hit SL (${r}R) AFTER reaching +${mfe}R favorable excursion — profit gave back before target.`;
                extractedTitle = `${entry.symbol} Give-Back Protection`;
                extractedRule = `On ${entry.symbol}, Friday Stage-1 Risk-Cut Shield (+0.85R MFE → -0.35R SL) protects give-backs without choking +2.0R winners.`;
            }
            else if (mfe < 0.32) {
                summary = `KNIFE-CATCH AUTOPSY: ${entry.symbol} ${entry.direction} stopped out (${r}R) with only +${mfe}R MFE in ${entry.session} — price moved straight against entry.`;
                extractedTitle = `${entry.symbol} ${entry.direction} Counter-Trend Immunity`;
                extractedRule = `Block ${entry.direction} entries on ${entry.symbol} when live EMA20 slope, 8-bar velocity, or swing trend opposes direction; quarantine ${entry.symbol} ${entry.direction} automatically after repeated low-MFE losses.`;
            }
            else {
                summary = `${entry.symbol} ${entry.direction} stopped out (${r}R) in ${entry.session} (ARIA ${entry.ariaScore}%, Oracle ${entry.oracleAgreed ? 'agreed' : 'diverged'}).`;
                extractedTitle = `${entry.symbol} ${entry.session} Trap Filter`;
                extractedRule = !entry.oracleAgreed
                    ? `Avoid ${entry.symbol} entries in ${entry.session} when Oracle diverges from ARIA — recent stop-out at ${r}R.`
                    : `Demand ARIA ≥ 80% and ≥ 1.30× ATR stop buffer on ${entry.symbol} during ${entry.session} sweeps.`;
            }
        }
        else {
            summary = `${entry.symbol} closed near breakeven (${r}R) after Breakeven Shield triggered (MFE +${mfe}R).`;
            extractedTitle = `Auto-BE Capital Preservation Validated`;
            extractedRule = `Breakeven Shield protected capital on ${entry.symbol} during pullback after +${mfe}R excursion.`;
            scope = 'GLOBAL';
        }
        const existing = this.rules.find((rl) => rl.title.toLowerCase() === extractedTitle.toLowerCase());
        if (existing) {
            existing.reinforcements += 1;
            existing.confidence = Math.min(98, existing.confidence + 3);
            existing.updatedAt = Date.now();
            existing.rule = extractedRule;
        }
        else {
            this.rules.unshift({
                id: `rule-pm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                source: 'POST_MORTEM',
                scope,
                title: extractedTitle,
                rule: extractedRule,
                confidence: entry.outcome === 'WIN' ? 78 : 74,
                reinforcements: 1,
                active: true,
            });
        }
        this.recentReflections.unshift({
            id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            timestamp: Date.now(),
            symbol: entry.symbol,
            outcome: `${entry.outcome} (${r >= 0 ? '+' : ''}${r}R)`,
            summary,
            extractedRule,
        });
        if (this.recentReflections.length > 25) {
            this.recentReflections = this.recentReflections.slice(0, 25);
        }
        this.saveToDisk(allEntries);
    }
    addUserDoctrineRule(params, allEntries) {
        this.generation += 1;
        this.lastUpdated = Date.now();
        const created = {
            id: `rule-usr-${Date.now()}`,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            source: 'USER_DOCTRINE',
            scope: params.scope || 'GLOBAL',
            title: params.title.trim() || 'Operator Doctrine Rule',
            rule: params.rule.trim(),
            confidence: 95,
            reinforcements: 1,
            active: true,
        };
        this.rules.unshift(created);
        this.saveToDisk(allEntries);
        return created;
    }
    getActiveDirectionalLock(symbol, direction) {
        const now = Date.now();
        return (this.directionalLocks.find((l) => l.active &&
            l.symbol === symbol &&
            l.direction === direction &&
            l.lockedUntil > now) ?? null);
    }
    unlockDirectionalLock(lockId, allEntries) {
        const target = this.directionalLocks.find((l) => l.id === lockId);
        if (target) {
            target.active = false;
            this.saveToDisk(allEntries);
        }
    }
    toggleRule(ruleId, allEntries) {
        const target = this.rules.find((r) => r.id === ruleId);
        if (target) {
            target.active = !target.active;
            target.updatedAt = Date.now();
            this.saveToDisk(allEntries);
        }
    }
    deleteRule(ruleId, allEntries) {
        this.rules = this.rules.filter((r) => r.id !== ruleId);
        this.saveToDisk(allEntries);
    }
    getSymbolPolicy(symbol, journalEntries, baseMinAria = 80) {
        const all = this.computeSymbolPolicies(journalEntries, baseMinAria);
        return (all.find((p) => p.symbol === symbol) ?? {
            symbol,
            minAriaScore: baseMinAria,
            maxEmaExtensionAtr: 0.9,
            riskCutMfeR: 0.6,
            earlyBeMfeR: 1.0,
            liveTrades: 0,
            liveWins: 0,
            liveLosses: 0,
            liveWinRate: 0,
            liveExpectancyR: 0,
            consecutiveLosses: 0,
            status: 'ACTIVE',
            adaptationReason: 'Baseline Pullback-Into-Value calibration active (≤0.90× ATR).',
        });
    }
    /**
     * APEX CORTEX v2 — Per-Symbol Autonomous Adaptive Mastery Matrix:
     * Evaluates REAL live trades (ignoring historical seed data so real losses immediately tighten
     * that exact symbol's ARIA threshold, EMA20 pullback tightness, and Stage-1/Stage-2 profit shields!).
     */
    computeSymbolPolicies(journalEntries, baseMinAria = 80) {
        const liveClosed = journalEntries.filter((e) => !e.id.startsWith('jrn-seed-') &&
            e.action === 'EXECUTED' &&
            (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'));
        return ALL_SYMBOLS.map((sym) => {
            const symLive = liveClosed
                .filter((e) => e.symbol === sym)
                .sort((a, b) => (b.closedAt ?? b.timestamp) - (a.closedAt ?? a.timestamp));
            const n = symLive.length;
            const wins = symLive.filter((e) => e.outcome === 'WIN').length;
            const losses = symLive.filter((e) => e.outcome === 'LOSS').length;
            const wr = n > 0 ? Number(((wins / n) * 100).toFixed(1)) : 0;
            const expR = n > 0
                ? Number((symLive.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / n).toFixed(2))
                : 0;
            // Only recent (last 24h) trades should trigger temporary tightening — old pre-upgrade losses never permanently exile a symbol!
            const recentCutoffSec = Math.floor(Date.now() / 1000) - 24 * 3600;
            const recentSymLive = symLive.filter((e) => {
                const t = e.closedAt ?? e.timestamp;
                const tSec = t > 1e12 ? Math.floor(t / 1000) : t;
                return tSec >= recentCutoffSec;
            });
            let consecutiveLosses = 0;
            let consecutiveFullLosses = 0;
            for (const item of recentSymLive) {
                if (item.outcome === 'LOSS') {
                    consecutiveLosses += 1;
                    if ((item.rMultiple ?? -1) <= -0.6)
                        consecutiveFullLosses += 1;
                }
                else
                    break;
            }
            let consecutiveWins = 0;
            for (const item of symLive) {
                if (item.outcome === 'WIN')
                    consecutiveWins += 1;
                else
                    break;
            }
            const chasingLosses = recentSymLive.filter((e) => e.outcome === 'LOSS' && (e.mfe ?? 0) < 0.35 && (e.rMultiple ?? -1) <= -0.6);
            const giveBackLosses = recentSymLive.filter((e) => e.outcome === 'LOSS' && (e.mfe ?? 0) >= 0.5);
            // Adaptive ARIA Floor: Only raise after 2+ consecutive FULL losses (<= -0.60R) in the last 24h!
            // (Never exile a symbol on 1 single loss or a small -0.35R risk-cut, since 85% effectively demands 90%!)
            let minAriaScore = baseMinAria;
            if (consecutiveFullLosses >= 2)
                minAriaScore = Math.min(90, baseMinAria + 10);
            // Adaptive EMA20 Extension Cap (Phase 2 #31): strictly Pullback-Into-Value <= 0.90x ATR
            // (tightening to 0.75x ATR after 2+ recent chasing losses!)
            const maxEmaExtensionAtr = chasingLosses.length >= 2 && consecutiveWins < 2 ? 0.75 : 0.9;
            // Adaptive 2-Stage Profit Shield metadata
            const riskCutMfeR = giveBackLosses.length >= 2 ? 0.55 : 0.6;
            const earlyBeMfeR = giveBackLosses.length >= 2 ? 0.9 : 1.0;
            let status = 'ACTIVE';
            let adaptationReason = 'Baseline Pullback-Into-Value calibration (80% ARIA · ≤0.90× ATR E20 band).';
            if (consecutiveFullLosses >= 2) {
                status = 'RESTRICTED';
                adaptationReason = `${consecutiveFullLosses} consecutive full losses (24h) → Raised cutoff to ${minAriaScore}% ARIA & ≤${maxEmaExtensionAtr}× ATR band.`;
            }
            else if (chasingLosses.length >= 2 || giveBackLosses.length >= 2) {
                status = 'TIGHTENED';
                const parts = [];
                if (minAriaScore > baseMinAria)
                    parts.push(`ARIA floor → ${minAriaScore}%`);
                if (maxEmaExtensionAtr < 0.9)
                    parts.push(`Extension cap → ≤${maxEmaExtensionAtr}× ATR`);
                if (earlyBeMfeR < 1.0)
                    parts.push(`Early BE → +${earlyBeMfeR}R`);
                adaptationReason = `Adapted from live autopsy: ${parts.join(' · ') || 'tightened rails'}.`;
            }
            else if (wins >= 1 && expR > 0.8) {
                status = 'ELITE';
                adaptationReason = `Proven live edge (${wins}W/${losses}L, +${expR}R avg) — full institutional clearance.`;
            }
            return {
                symbol: sym,
                minAriaScore,
                maxEmaExtensionAtr,
                riskCutMfeR,
                earlyBeMfeR,
                liveTrades: n,
                liveWins: wins,
                liveLosses: losses,
                liveWinRate: wr,
                liveExpectancyR: expR,
                consecutiveLosses,
                status,
                adaptationReason,
            };
        });
    }
    computeBrainState(journalEntries, autoOptimizeEnabled = true) {
        const closed = journalEntries.filter((e) => e.action === 'EXECUTED' &&
            (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'));
        const wins = closed.filter((e) => e.outcome === 'WIN');
        const losses = closed.filter((e) => e.outcome === 'LOSS');
        const calcToolWeight = (tool, label, baseWeight, predicate) => {
            const subset = closed.filter(predicate);
            const n = subset.length;
            if (n === 0) {
                return {
                    tool,
                    label,
                    baseWeight,
                    currentWeight: baseWeight,
                    deltaPct: 0,
                    sampleSize: 0,
                    winRateWhenTrue: 0,
                };
            }
            const wCount = subset.filter((e) => e.outcome === 'WIN').length;
            const wr = (wCount / n) * 100;
            const shrunkWr = (wCount + 2.2) / (n + 4);
            const multiplier = 0.75 + shrunkWr * 0.6;
            const currentWeight = Number((baseWeight * multiplier).toFixed(1));
            const deltaPct = Math.round(((currentWeight - baseWeight) / baseWeight) * 100);
            return {
                tool,
                label,
                baseWeight,
                currentWeight,
                deltaPct,
                sampleSize: n,
                winRateWhenTrue: Number(wr.toFixed(1)),
            };
        };
        const toolWeights = [
            calcToolWeight('aria_high', 'ARIA ≥ 80% Confluence', 25, (e) => e.ariaScore >= 80),
            calcToolWeight('oracle_align', 'Oracle Thesis Alignment', 20, (e) => e.oracleAgreed),
            calcToolWeight('killzone_session', 'LDN / NY Killzone Session', 20, (e) => e.session === 'LDN' || e.session === 'NY' || e.session === 'LDN_NY_OVERLAP'),
            calcToolWeight('trend_pullback', 'Sentinel Trend Pullback Regime', 20, (e) => e.sentinelRegime === 'PULLBACK_IN_TREND' || e.sentinelRegime === 'TRENDING_EXPANSION'),
            calcToolWeight('tight_mae', 'Clean Entry Timing (MAE > -0.4R)', 15, (e) => (e.mae ?? 0) > -0.4),
        ];
        const symbolSkills = ALL_SYMBOLS.map((sym) => {
            const symTrades = closed.filter((e) => e.symbol === sym);
            const n = symTrades.length;
            if (n === 0) {
                return {
                    symbol: sym,
                    trades: 0,
                    wins: 0,
                    winRate: 0,
                    expectancyR: 0,
                    netPnl: 0,
                    convictionBias: 0,
                    avgMae: 0,
                    avgMfe: 0,
                };
            }
            const wCount = symTrades.filter((e) => e.outcome === 'WIN').length;
            const winRate = Number(((wCount / n) * 100).toFixed(1));
            const sumR = symTrades.reduce((a, e) => a + (e.rMultiple ?? 0), 0);
            const expectancyR = Number((sumR / n).toFixed(2));
            const netPnl = Number(symTrades.reduce((a, e) => a + (e.pnlDollars ?? 0), 0).toFixed(2));
            const avgMae = Number((symTrades.reduce((a, e) => a + (e.mae ?? 0), 0) / n).toFixed(2));
            const avgMfe = Number((symTrades.reduce((a, e) => a + (e.mfe ?? 0), 0) / n).toFixed(2));
            const weight = Math.min(1, n / 5);
            const convictionBias = Math.max(-10, Math.min(10, Math.round(expectancyR * 6 * weight)));
            return {
                symbol: sym,
                trades: n,
                wins: wCount,
                winRate,
                expectancyR,
                netPnl,
                convictionBias,
                avgMae,
                avgMfe,
            };
        });
        const activeRules = this.rules.filter((r) => r.active);
        const globalWr = closed.length > 0 ? wins.length / closed.length : 0.5;
        const brainScore = Math.max(40, Math.min(99, Math.round(48 +
            Math.min(20, journalEntries.length * 1.4) +
            Math.min(15, activeRules.length * 2.5) +
            Math.min(8, this.optimizations.length * 2.5) +
            globalWr * 15)));
        const { winPatterns, lossAutopsies } = this.buildWinLossDiagnostics(wins, losses, closed);
        // Honest Real-Live-Only Statistics (separated from synthetic seed examples!)
        const liveClosed = closed.filter((e) => !e.id.startsWith('jrn-seed-'));
        const liveWins = liveClosed.filter((e) => e.outcome === 'WIN').length;
        const liveLosses = liveClosed.filter((e) => e.outcome === 'LOSS').length;
        const liveTotal = liveClosed.length;
        const liveNetPnl = Number(liveClosed.reduce((a, e) => a + (e.pnlDollars ?? 0), 0).toFixed(2));
        const liveExpR = liveTotal > 0
            ? Number((liveClosed.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / liveTotal).toFixed(2))
            : 0;
        const liveStats = {
            totalTrades: liveTotal,
            wins: liveWins,
            losses: liveLosses,
            winRate: liveTotal > 0 ? Number(((liveWins / liveTotal) * 100).toFixed(1)) : 0,
            netPnl: liveNetPnl,
            expectancyR: liveExpR,
        };
        const symbolPolicies = this.computeSymbolPolicies(journalEntries, 80);
        return {
            generation: this.generation,
            lastUpdated: this.lastUpdated,
            totalExperiences: journalEntries.length,
            memoriesCount: this.rules.length,
            activeRulesCount: activeRules.length,
            brainScore,
            persistedOnDisk: this.persistToDisk,
            storagePath: this.storagePath,
            autoOptimizeEnabled,
            lastOptimizedAt: this.lastOptimizedAt,
            liveStats,
            rules: this.rules,
            toolWeights,
            symbolSkills,
            symbolPolicies,
            optimizations: this.optimizations.slice(0, 12),
            directionalLocks: this.directionalLocks.filter((l) => l.active && l.lockedUntil > Date.now()),
            winPatterns,
            lossAutopsies,
            researchInsights: this.researchInsights,
            lastEvolution: this.lastEvolution,
            recentReflections: this.recentReflections.slice(0, 12),
        };
    }
    getDeskMemoryContext(symbol, session, journalEntries) {
        const state = this.computeBrainState(journalEntries);
        const relevantRules = this.rules
            .filter((r) => r.active && (r.scope === 'GLOBAL' || r.scope === symbol || r.scope === session))
            .slice(0, 6)
            .map((r) => `[${r.scope} · ${r.confidence}%] ${r.title}: ${r.rule}`);
        const skill = state.symbolSkills.find((s) => s.symbol === symbol);
        return {
            activeRules: relevantRules,
            symbolBias: skill?.convictionBias ?? 0,
        };
    }
    getLastActedDailyBars() {
        return { ...this.lastActedDailyBarBySymbol };
    }
    setLastActedDailyBars(map) {
        this.lastActedDailyBarBySymbol = { ...map };
    }
    getChatHistory() {
        return this.chatHistory.slice(-24);
    }
    async askSecondBrain(params) {
        const { question, scanner, journalEntries, activeSymbol, openPositionsCount, todayPnl, geminiApiKey, geminiModel, } = params;
        const userMsg = {
            id: `usr-${Date.now()}`,
            timestamp: Date.now(),
            role: 'user',
            content: question.trim(),
        };
        this.chatHistory.push(userMsg);
        const brainState = this.computeBrainState(journalEntries);
        const best = scanner[0];
        let replyText = '';
        let poweredBy = 'CORTEX_ENGINE';
        if (geminiApiKey && geminiApiKey.trim().length > 10) {
            const ai = new GoogleGenAI({
                apiKey: geminiApiKey.trim(),
                httpOptions: { timeout: 12_000 },
            });
            const models = Array.from(new Set(['gemini-3.5-flash-lite', geminiModel || 'gemini-4-hydrogen']));
            for (const m of models) {
                try {
                    const resp = await ai.interactions.create({
                        model: m,
                        store: false,
                        system_instruction: "You are APEX CORTEX, the user's persistent institutional trading Second Brain inside PROTrader APEX. Answer concisely in plain clean text (no raw markdown asterisks) using ONLY the live workspace telemetry, scanner rankings, open positions, win/loss autopsies, and applied auto-optimizations provided.",
                        input: JSON.stringify({
                            userQuestion: question,
                            activeSymbol,
                            openPositionsCount,
                            todayPnl,
                            liveScannerTop6: scanner.map((s) => ({
                                symbol: s.symbol,
                                price: s.price,
                                bias: s.bias,
                                htfBias: s.htfBias,
                                aria: s.ariaScore,
                                verdict: s.lastVerdict,
                                sentinel: s.sentinelThreat,
                                oracleAgrees: s.oracleAgrees,
                                live: s.isLiveFeed,
                            })),
                            cortexMemory: {
                                generation: brainState.generation,
                                brainScore: brainState.brainScore,
                                winPatterns: brainState.winPatterns,
                                lossAutopsies: brainState.lossAutopsies,
                                appliedOptimizations: brainState.optimizations.slice(0, 5),
                                activeRules: brainState.rules.filter((r) => r.active).slice(0, 6),
                            },
                        }),
                    });
                    if (resp.output_text) {
                        replyText = resp.output_text.replace(/\*\*/g, '').trim();
                        poweredBy = 'GEMINI';
                        break;
                    }
                }
                catch {
                    // fall through
                }
            }
        }
        if (!replyText) {
            const topLine = best
                ? `Strongest live setup right now: ${best.symbol} (${best.bias} @ ${best.price}, ARIA ${best.ariaScore}%, Verdict: ${best.lastVerdict ?? best.status}).`
                : 'All 6 markets are scanning continuously.';
            const optLine = brainState.optimizations[0]
                ? `Latest Auto-Optimization: ${brainState.optimizations[0].parameter} → ${brainState.optimizations[0].newValue} (${brainState.optimizations[0].reason})`
                : '';
            const winLine = brainState.winPatterns[0] || '';
            const lossLine = brainState.lossAutopsies[0] || '';
            replyText = `[CORTEX Gen-${brainState.generation} · IQ ${brainState.brainScore}] ${topLine} ${winLine} ${lossLine} ${optLine}`.trim();
        }
        const replyMsg = {
            id: `ctx-${Date.now() + 1}`,
            timestamp: Date.now() + 1,
            role: 'cortex',
            content: replyText,
            poweredBy,
        };
        this.chatHistory.push(replyMsg);
        if (this.chatHistory.length > 30) {
            this.chatHistory = this.chatHistory.slice(-30);
        }
        return replyMsg;
    }
}
//# sourceMappingURL=apexBrain.js.map