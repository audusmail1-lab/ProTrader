import { GoogleGenAI } from '@google/genai';
import { buildDeterministicTradePlan, evaluateRiskFirewall } from '../engine/riskFirewall.js';
import { countRecentConsecutiveLosses } from '../engine/convictionSizer.js';
const GEMINI_DESK_SCHEMA = {
    type: 'object',
    properties: {
        ariaPrimeMessage: { type: 'string' },
        oracleAdversaryMessage: { type: 'string' },
        sentinelWatchMessage: { type: 'string' },
        governorVerdict: {
            type: 'string',
            enum: ['EXECUTE', 'SET_LIMIT', 'WAIT_CONFIRMATION', 'REJECT'],
        },
        governorMessage: { type: 'string' },
        confidenceDelta: { type: 'number' },
        executiveSummary: { type: 'string' },
    },
    required: [
        'ariaPrimeMessage',
        'oracleAdversaryMessage',
        'sentinelWatchMessage',
        'governorVerdict',
        'governorMessage',
        'confidenceDelta',
        'executiveSummary',
    ],
};
export class MultiAgentTradingDesk {
    geminiApiKey;
    geminiModel;
    activeModel;
    lastError = null;
    rateLimitedUntil = new Map();
    constructor(apiKey = process.env.GEMINI_API_KEY || '', model = 'gemini-4-hydrogen') {
        this.geminiApiKey = apiKey;
        this.geminiModel = model;
        this.activeModel = model;
    }
    configureGemini(apiKey, model) {
        this.geminiApiKey = apiKey.trim();
        if (model) {
            this.geminiModel = model;
            this.activeModel = model;
        }
        this.lastError = null;
        this.rateLimitedUntil.clear();
    }
    isGeminiEnabled() {
        return this.geminiApiKey.length > 10;
    }
    getModelName() {
        return this.geminiModel;
    }
    getActiveModelName() {
        return this.activeModel;
    }
    getApiKey() {
        return this.geminiApiKey;
    }
    getLastError() {
        return this.lastError;
    }
    async conveneDesk(params) {
        const { tech, aria, sentinel, oracle, portfolio, openPositions, riskConfig, journal, cortexContext, playbook, newsShield, activeDirectionalLock, symbolPolicy, marketRegime, lookahead, allowLlm = true, } = params;
        const now = Date.now();
        const pbMatch = playbook;
        const reg = pbMatch?.regimeSelection;
        const strategyEngine = reg?.engineId && reg.engineId !== 'NONE'
            ? reg.engineId
            : playbook?.id === 'LIQUIDITY_SWEEP_RECLAIM'
                ? 'SWEEP_RECLAIM'
                : playbook?.id === 'VOLATILITY_SQUEEZE_IGNITION'
                    ? 'SQUEEZE_IGNITION'
                    : 'TREND_CONTINUATION';
        const vwapAligned = Boolean(reg?.vwapAligned ?? (pbMatch?.vwapProfile && pbMatch.vwapProfile.pricePosition !== 'AT_POC'));
        const plan = buildDeterministicTradePlan(tech, aria, portfolio, riskConfig, playbook, symbolPolicy, {
            openPositions,
            lookahead: lookahead ?? null,
            recentConsecutiveLosses: countRecentConsecutiveLosses(journal.getEntries()),
            strategyEngine,
            vwapAligned,
            regimeEngineConfirmed: Boolean(reg?.active),
            newsSurpriseBias: newsShield?.macroSurpriseBias,
            newsSurpriseActive: Boolean(newsShield?.macroSurpriseBias && newsShield.macroSurpriseBias !== 'NEUTRAL'),
        });
        const firewallResult = plan
            ? evaluateRiskFirewall(plan, tech, aria, sentinel, oracle, portfolio, openPositions, riskConfig, newsShield, activeDirectionalLock, symbolPolicy, playbook, marketRegime)
            : null;
        const edge = journal.getEdgeAdjustment({
            session: tech.session,
            ariaScore: aria.scorePct,
            oracleAgreed: oracle.agreesWithAria,
            regime: sentinel.regime,
        });
        // Base deterministic conviction score synthesizing ARIA + Oracle + Empirical Journal Edge + CORTEX Symbol Skill Bias
        const isActiveEngineBC = Boolean(reg?.active && (reg.engineId === 'SWEEP_RECLAIM' || reg.engineId === 'SQUEEZE_IGNITION'));
        const totalEdgeAdj = Math.max(-20, Math.min(18, edge.adjustment + (cortexContext?.symbolBias ?? 0)));
        let baseConfidence = Math.round(aria.scorePct * 0.6 + oracle.convictionScore * 0.4 + totalEdgeAdj);
        if (isActiveEngineBC && reg) {
            baseConfidence = Math.max(baseConfidence, Math.round(reg.confidence + totalEdgeAdj * 0.5));
        }
        baseConfidence = Math.max(15, Math.min(97, baseConfidence));
        const executeFloor = riskConfig.riskProfile === 'AGGRESSIVE'
            ? 56
            : riskConfig.riskProfile === 'SNIPER'
                ? 70
                : 60;
        // Intelligent Desk Verdict: Hard Safety Rails have absolute veto; Engine B/C verified setups clear even if trend-only ARIA is NO_SETUP!
        let verdict = 'REJECT';
        if (!plan || (aria.status === 'NO_SETUP' && !isActiveEngineBC)) {
            verdict = 'REJECT';
        }
        else if (firewallResult?.approved && baseConfidence >= executeFloor) {
            verdict = plan.entryType === 'LIMIT' ? 'SET_LIMIT' : 'EXECUTE';
        }
        else if ((aria.scorePct >= 60 || isActiveEngineBC) &&
            firewallResult &&
            firewallResult.blockedBy.every((b) => b === 'Closed Confirmation Candle Lock' || b === 'ARIA Confluence Floor')) {
            verdict = 'WAIT_CONFIRMATION';
        }
        else if ((aria.scorePct >= 65 || isActiveEngineBC) && !firewallResult?.approved) {
            verdict = 'WAIT_CONFIRMATION';
        }
        else {
            verdict = 'REJECT';
        }
        // Build crisp deterministic debate first (instant, zero latency, zero hallucination)
        const dirLabel = aria.candidateDirection;
        const latestStruct = tech.structureEvents[tech.structureEvents.length - 1];
        const pbLabel = playbook ? `${playbook.name} (${playbook.fractal.alignedCount}/4 TF)` : aria.setupName;
        const ariaPrimeMsg = plan
            ? `${dirLabel} [${pbLabel}] on ${tech.symbol} scoring ${aria.scorePct}% (${aria.passedCount}/10). ${playbook ? playbook.fractal.summary : `HTF=${tech.htfBias}, LTF=${tech.ltfBias}`}. Latest break: ${latestStruct ? `${latestStruct.direction} ${latestStruct.type} @ ${latestStruct.price.toFixed(2)}` : 'pending'}. Proposed ${plan.entryType} @ ${plan.entryPrice}, SL ${plan.stopLoss} (${plan.atrMultipleSl}× ATR), TP1 ${plan.takeProfit1}, TP2 ${plan.takeProfit2} (1:${plan.riskReward2}).`
            : `No directional edge on ${tech.symbol}. Structure neutral (${aria.scorePct}% ARIA). Standing aside.`;
        const oracleAdvMsg = `Adversarial Stress-Test (${oracle.contrarianScenario.probability}% counter-risk): ${oracle.contrarianScenario.title}. ${oracle.trapWarning} Counter-trigger above/below ${oracle.primaryScenario.invalidation} invalidates primary thesis.`;
        const regimeCtxTag = marketRegime
            ? ` | Router=${marketRegime.mode} (Reg ${marketRegime.regularLiquidityScore} vs Syn ${marketRegime.syntheticsOpportunityScore})`
            : '';
        const laTag = lookahead
            ? ` | Look-Ahead: ${lookahead.micro5m.lookaheadTriggerReady ? '5m IGNITION' : lookahead.squeeze.active ? `SQUEEZE(${lookahead.squeeze.coiledBars}b)` : lookahead.magnets.primaryTarget ? `Magnet ${lookahead.magnets.primaryTarget.label}@${lookahead.magnets.primaryTarget.price}` : 'Scanning'}`
            : '';
        const sentinelMsg = `Regime=${sentinel.regime.replace(/_/g, ' ')} | Session=${tech.session} (${sentinel.sessionQuality}) | Sweep Risk=${sentinel.liquiditySweepRisk}% | Spread=${tech.spread}${regimeCtxTag}${laTag}. ${sentinel.summary}`;
        const firewallNote = firewallResult
            ? firewallResult.approved
                ? `Risk Firewall PASSED all 10 hard-coded gates (${plan?.lotSize} lots / $${plan?.riskDollars} risk).`
                : `Risk Firewall BLOCKED execution on: ${firewallResult.blockedBy.join(', ')}.`
            : 'No actionable plan submitted to firewall.';
        const governorMsg = verdict === 'EXECUTE' || verdict === 'SET_LIMIT'
            ? `${verdict === 'SET_LIMIT' ? 'APPROVED FOR SNIPER PULLBACK LIMIT' : 'APPROVED FOR EXECUTION'} (Conviction ${baseConfidence}%, Journal Edge ${edge.adjustment >= 0 ? '+' : ''}${edge.adjustment}). ${firewallNote} 2-Stage Profit Shield armed.`
            : verdict === 'WAIT_CONFIRMATION'
                ? `HOLD / AWAIT CONFIRMATION (Conviction ${baseConfidence}%). Setup structure is compelling, but discipline requires clearing blocked gates first. ${firewallNote}`
                : `REJECTED (Conviction ${baseConfidence}%). Capital preservation prioritized. ${firewallNote}`;
        let poweredBy = 'QUANT_ENGINE';
        let modelUsed = 'QUANT_ENGINE';
        let finalAriaMsg = ariaPrimeMsg;
        let finalOracleMsg = oracleAdvMsg;
        let finalSentinelMsg = sentinelMsg;
        let finalGovMsg = governorMsg;
        let summary = verdict === 'EXECUTE' && plan
            ? `APEX Desk authorized ${plan.direction} ${tech.symbol} @ ${plan.entryPrice} | SL ${plan.stopLoss} | TP2 ${plan.takeProfit2} (1:${plan.riskReward2} R:R).`
            : verdict === 'WAIT_CONFIRMATION'
                ? `APEX Desk stalking ${dirLabel} ${tech.symbol} at ${aria.confluenceZone?.label ?? 'value'} — awaiting closed confirmation candle & firewall clearance.`
                : `APEX Desk standing aside on ${tech.symbol} — insufficient asymmetric edge.`;
        // Optional live Gemini 4 enrichment with fast 5s timeout — ONLY when approved or explicitly requested
        // so blocked setups never stall simultaneous 15m candle closes!
        if (allowLlm && this.isGeminiEnabled() && (firewallResult?.approved || verdict !== 'REJECT')) {
            const ai = new GoogleGenAI({
                apiKey: this.geminiApiKey,
                httpOptions: { timeout: 5_000 },
            });
            const nowMs = Date.now();
            const rawModels = Array.from(new Set([this.geminiModel, 'gemini-3.5-flash-lite', 'gemini-4-neon']));
            const fallbackModels = rawModels.filter((m) => (this.rateLimitedUntil.get(m) ?? 0) <= nowMs);
            const modelsToTry = fallbackModels.length > 0 ? fallbackModels : ['gemini-3.5-flash-lite'];
            const promptPayload = {
                symbol: tech.symbol,
                price: tech.price,
                session: tech.session,
                htfBias: tech.htfBias,
                ltfBias: tech.ltfBias,
                ema20: tech.ema20,
                ema50: tech.ema50,
                atr14: tech.atr14,
                stoch: { k: tech.stochK, d: tech.stochD, bias: tech.stochBias },
                latestCandle: tech.latestCandle,
                aria: {
                    scorePct: aria.scorePct,
                    status: aria.status,
                    candidateDirection: aria.candidateDirection,
                    keyConcerns: aria.keyConcerns,
                },
                sentinel: {
                    regime: sentinel.regime,
                    threatLevel: sentinel.threatLevel,
                    sweepRisk: sentinel.liquiditySweepRisk,
                    warnings: sentinel.warnings,
                },
                oracle: {
                    agrees: oracle.agreesWithAria,
                    primary: oracle.primaryScenario,
                    contrarian: oracle.contrarianScenario,
                    trapWarning: oracle.trapWarning,
                },
                journalEdge: edge,
                marketRegimeRouter: marketRegime
                    ? {
                        mode: marketRegime.mode,
                        regularLiquidityScore: marketRegime.regularLiquidityScore,
                        syntheticsOpportunityScore: marketRegime.syntheticsOpportunityScore,
                        sessionContext: marketRegime.sessionContext,
                        calendarNote: marketRegime.calendarNote,
                        contextReason: marketRegime.contextReason,
                        recommendedFocusSymbol: marketRegime.recommendedFocusSymbol,
                    }
                    : null,
                lookaheadRadar: lookahead
                    ? {
                        micro5m: lookahead.micro5m.summary,
                        squeeze: lookahead.squeeze.summary,
                        magnet: lookahead.magnets.summary,
                        leadLag: lookahead.leadLag.summary,
                        preFire: lookahead.preFire.triggerCondition,
                    }
                    : null,
                cortexSecondBrainDoctrine: cortexContext?.activeRules ?? [],
                cortexSymbolBias: cortexContext?.symbolBias ?? 0,
                proposedPlan: plan,
                firewallApproved: firewallResult?.approved ?? false,
                firewallBlockedBy: firewallResult?.blockedBy ?? [],
            };
            for (const candidateModel of modelsToTry) {
                try {
                    const response = await ai.interactions.create({
                        model: candidateModel,
                        store: false,
                        system_instruction: "You are PROTrader APEX, an institutional 4-agent trading committee (ARIA-PRIME Strategist, ORACLE-ADVERSARY Devil's Advocate, SENTINEL-WATCH Macro/Risk Guardian, APEX-GOVERNOR Desk Director) backed by APEX CORTEX persistent Second Brain memory. Obey cortexSecondBrainDoctrine rules and use ONLY exact numbers provided. CRITICAL: If firewallApproved is false, governorVerdict MUST NOT be EXECUTE (use WAIT_CONFIRMATION or REJECT). Return strict JSON.",
                        input: JSON.stringify(promptPayload),
                        response_format: {
                            type: 'text',
                            mime_type: 'application/json',
                            schema: GEMINI_DESK_SCHEMA,
                        },
                    });
                    const rawText = response.output_text;
                    if (rawText) {
                        const parsed = JSON.parse(rawText);
                        finalAriaMsg = parsed.ariaPrimeMessage || finalAriaMsg;
                        finalOracleMsg = parsed.oracleAdversaryMessage || finalOracleMsg;
                        finalSentinelMsg = parsed.sentinelWatchMessage || finalSentinelMsg;
                        finalGovMsg = parsed.governorMessage || finalGovMsg;
                        summary = parsed.executiveSummary || summary;
                        const delta = Math.max(-10, Math.min(10, Number(parsed.confidenceDelta) || 0));
                        baseConfidence = Math.max(15, Math.min(98, baseConfidence + delta));
                        // Hard Firewall Enforcement: AI can downgrade EXECUTE to WAIT/REJECT, NEVER upgrade a blocked trade to EXECUTE!
                        if (parsed.governorVerdict === 'EXECUTE' && firewallResult?.approved) {
                            verdict = 'EXECUTE';
                        }
                        else if (parsed.governorVerdict !== 'EXECUTE') {
                            verdict = parsed.governorVerdict;
                        }
                        poweredBy = 'GEMINI';
                        modelUsed = candidateModel;
                        this.activeModel = candidateModel;
                        this.lastError =
                            candidateModel !== this.geminiModel
                                ? `Active on ${candidateModel} (auto-routed around ${this.geminiModel} quota/load)`
                                : null;
                        break;
                    }
                }
                catch (err) {
                    const msg = err.message;
                    this.lastError = msg;
                    if (msg.includes('429') || msg.includes('Rate limit')) {
                        // Cooldown rate-limited model for 15 minutes so we don't waste round-trips
                        this.rateLimitedUntil.set(candidateModel, Date.now() + 15 * 60 * 1000);
                    }
                    console.warn(`[APEX Desk] Gemini model ${candidateModel} failed:`, msg);
                }
            }
        }
        const debate = [
            {
                id: `msg-aria-${now}`,
                timestamp: now,
                agent: 'ARIA-PRIME',
                role: 'SMC Strategist',
                stance: aria.status === 'CONFIRMED' ? 'APPROVE' : aria.scorePct >= 65 ? 'WAIT' : 'VETO',
                confidence: aria.scorePct,
                message: finalAriaMsg,
                evidence: [
                    `ARIA ${aria.scorePct}% (${aria.passedCount}/${aria.totalCount})`,
                    `HTF ${tech.htfBias} · LTF ${tech.ltfBias}`,
                    plan ? `R:R 1:${plan.riskReward2}` : 'No Plan',
                ],
                poweredBy,
            },
            {
                id: `msg-oracle-${now + 1}`,
                timestamp: now + 1,
                agent: 'ORACLE-ADVERSARY',
                role: "Devil's Advocate",
                stance: oracle.agreesWithAria ? 'CAUTIOUS' : 'VETO',
                confidence: oracle.convictionScore,
                message: finalOracleMsg,
                evidence: [
                    `Primary ${oracle.primaryScenario.probability}% vs Trap ${oracle.contrarianScenario.probability}%`,
                    `Invalidation ${oracle.primaryScenario.invalidation}`,
                ],
                poweredBy,
            },
            {
                id: `msg-sentinel-${now + 2}`,
                timestamp: now + 2,
                agent: 'SENTINEL-WATCH',
                role: 'Regime & Liquidity Guard',
                stance: sentinel.allowExecution
                    ? sentinel.threatLevel === 'LOW'
                        ? 'APPROVE'
                        : 'CAUTIOUS'
                    : 'VETO',
                confidence: Math.max(20, 100 - sentinel.liquiditySweepRisk),
                message: finalSentinelMsg,
                evidence: [
                    `${tech.session} (${sentinel.sessionQuality})`,
                    `Sweep Risk ${sentinel.liquiditySweepRisk}%`,
                    `Threat: ${sentinel.threatLevel}`,
                ],
                poweredBy,
            },
            {
                id: `msg-gov-${now + 3}`,
                timestamp: now + 3,
                agent: 'APEX-GOVERNOR',
                role: 'Chief Risk Director',
                stance: verdict === 'EXECUTE'
                    ? 'APPROVE'
                    : verdict === 'WAIT_CONFIRMATION'
                        ? 'WAIT'
                        : 'VETO',
                confidence: baseConfidence,
                message: finalGovMsg,
                evidence: [
                    `Journal Edge ${edge.adjustment >= 0 ? '+' : ''}${edge.adjustment}`,
                    firewallResult?.approved ? 'Firewall 10/10 PASS' : `Blocked (${firewallResult?.blockedBy.length ?? 0})`,
                    `Verdict: ${verdict}`,
                ],
                poweredBy,
            },
        ];
        return {
            id: `dec-${now}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: now,
            symbol: tech.symbol,
            verdict,
            confidence: baseConfidence,
            edgeAdjustment: totalEdgeAdj,
            plan,
            debate,
            firewallResult,
            summary,
            poweredBy,
            modelUsed,
        };
    }
}
//# sourceMappingURL=tradingDesk.js.map