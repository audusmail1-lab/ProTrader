/* Pro Trader Academy V3 — Futuristic Upgrade of V2
   3D Extruded Candle-Logo Monolith · Draggable Risk Lab · Real 10 CloudFront Videos */

(() => {
  'use strict';

  const V3_VER = '20261230-v3';
  const ALEX_VER = '20261013-alex1';
  const LANDING_ANCHORS = new Set([
    'top', 'home', 'workspace-3d', 'journey', 'path', 'skill-check',
    'intelligence', 'risk-lab', 'journal', 'library', 'learn',
    'classes', 'community', 'plans', 'operator', 'faq',
    'academy', 'workspace', 'risk', 'review', 'main-content',
  ]);

  // Preserve emailed verification/reset links, /classroom#teaching, #questions, #privacy, etc.
  function routeLegacyLink() {
    const route = location.hash.slice(1);
    if (!route) return false;
    if (!LANDING_ANCHORS.has(route)) {
      location.replace('/classroom' + location.hash);
      return true;
    }
    return false;
  }
  if (routeLegacyLink()) return;
  window.addEventListener('hashchange', routeLegacyLink);

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const YOUTUBE_URL = 'https://www.youtube.com/channel/UCFp5sEYEmSsnMcKV6P1U4DQ';

  let motionPaused = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let lastFocus = null;
  const sessionState = {
    user: null,
    policyVersion: '2026-09-18',
    enrollmentOpen: true,
    appUrl: 'https://app.protraderacademy.company/',
    telegram: {},
  };

  // One real Ask Alex experience (ElevenLabs voice + text + team handoff) across site & classroom.
  let alexSupportPromise = null;
  function ensureAlexSupport() {
    if (!alexSupportPromise) {
      alexSupportPromise = import(`/cinematic/alex-support.js?v=${ALEX_VER}`)
        .then(({ initAlexSupport }) => initAlexSupport())
        .catch(() => null);
    }
    return alexSupportPromise;
  }
  function openAlexSupport(mode = 'text') {
    return ensureAlexSupport().then((support) => {
      if (support) return support.open(mode);
      toast('Ask Alex is unavailable right now. Message us at /classroom#contact.');
    });
  }

  /* ── Data ────────────────────────────────────────────── */
  const TICKER = [
    { code: 'EURUSD', label: 'EUR/USD', price: 1.06074, base: 1.06276, digits: 5, step: 0.00009 },
    { code: 'XAUUSD', label: 'XAU/USD', price: 2684.50, base: 2671.20, digits: 2, step: 0.85 },
    { code: 'BTCUSD', label: 'BTC/USD', price: 94820.0, base: 95490.0, digits: 1, step: 45 },
    { code: 'GBPUSD', label: 'GBP/USD', price: 1.27166, base: 1.27064, digits: 5, step: 0.00011 },
    { code: 'NAS100', label: 'NAS100', price: 21428.5, base: 21310.0, digits: 1, step: 8.5 },
  ];

  const CHAPTERS = [
    { num: '01', name: 'Arrive', title: 'Start without pressure or risk', desc: 'Open your free classroom account with no card and no broker connection. Your $10,000 practice account uses live market prices so every lesson feels real with nothing real at risk.', rows: [['Account type', '$10,000 Paper'], ['Broker required?', 'No — non-custodial'], ['Card required?', 'Never'], ['Time to start', 'Under 2 min']] },
    { num: '02', name: 'Understand', title: 'Read structure before chasing indicators', desc: 'Learn how candlesticks, session liquidity, and higher-timeframe trends connect. Every lesson isolates one concept so you can mark one level you can explain.', rows: [['Core skill', 'BOS / CHoCH & liquidity'], ['Example chart', 'EUR/USD · 15M & 4H'], ['Practice drill', 'Mark 1 explainable level'], ['Outcome', 'Clarity over clutter']] },
    { num: '03', name: 'Interpret', title: 'Audit ARIA, Oracle & Sentinel — each with a real job', desc: 'Instead of blind signal alerts, ARIA audits 10 real-time gates & 14 Iron Laws, Oracle runs an independent 4-timeframe top-down market review (never reading ARIA scores), and Sentinel observes closed candles 24/7 with versioned cohort tracking.', rows: [['ARIA engine', '10 gates · 14 Iron Laws'], ['Oracle analyst', 'Independent 4-TF review'], ['Sentinel radar', '7.2c / 7.3 closed candles'], ['Compliance', 'Evidence, not certainty']] },
    { num: '04', name: 'Plan', title: 'Size the trade before feeling the market', desc: 'Set entry, stop loss beyond noise, and target first. Drag handles straight on the Risk Lab chart and watch commission-adjusted R:R update immediately.', rows: [['Example size', '0.48 lots (48,000 units)'], ['Stop loss', 'Mandatory on every plan'], ['R:R after fees', '1.90 : 1 ($3.36 comm)'], ['Emotional filter', 'Plan before entry']] },
    { num: '05', name: 'Review', title: 'Turn every closed trade into evidence', desc: 'Protect your Kept Days streak (prepared + zero broken rules + all trades reviewed — profit never counts). Process vs. Results stay separate (30/100 trades), backed by 1m/tick replay (MFE/MAE) and Decision DNA after 20+ decisions.', rows: [['Kept Days streak', 'Discipline · never profit'], ['Process vs Results', '30 min · 100 provisional'], ['Trade Replay', 'Deriv tick / 1m MFE/MAE'], ['Decision DNA', 'Unlocks at 20+ trades']] },
  ];

  const QUIZ = [
    { q: 'How would you describe your trading experience right now?', opts: [
      { k: 'beginner', t: 'Complete beginner', s: 'Learning candlesticks, risk math, and how charts work.' },
      { k: 'intermediate', t: 'Inconsistent / returning trader', s: 'Know the basics, struggle with sizing or exits.' },
      { k: 'structured', t: 'Refining a written process', s: 'Want structured journaling, regime filters, and live review.' },
    ] },
    { q: 'What is your biggest friction point on a chart?', opts: [
      { k: 'noise', t: 'Too many conflicting indicators', s: 'I hesitate because signals disagree.' },
      { k: 'risk', t: 'Position sizing & moving stops', s: 'One bad trade wipes out careful gains.' },
      { k: 'review', t: 'Not reviewing what worked', s: 'I repeat avoidable mistakes.' },
    ] },
    { q: 'How much time can you practice each week?', opts: [
      { k: 'light', t: '1–2 focused hours', s: 'Short guides + one weekly drill.' },
      { k: 'steady', t: '3–5 hours', s: 'Structured lessons + live replay.' },
      { k: 'deep', t: '6+ hours', s: 'Daily journal reviews + live Q&A.' },
    ] },
  ];

  const ARIA_VERDICTS = ['MATCHED', 'QUALIFIED', 'WAITING', 'OBSERVER', 'BLOCKED'];
  const ARIA_GATES_ALIGNED = [
    { short: 'EMA',  name: 'EMA Stack',        val: 'EMA 20 > EMA 50',        ok: true,  law: 'Trend alignment · Law #1' },
    { short: 'RSI',  name: 'RSI Momentum',     val: 'RSI 58.4 (50–75)',       ok: true,  law: 'Momentum gate · Law #9' },
    { short: 'MACD', name: 'MACD Direction',   val: 'Hist +0.00031 ↑',        ok: true,  law: 'MACD vs signal · Law #9' },
    { short: 'STRU', name: 'Market Structure', val: 'HH / HL (10-bar)',       ok: true,  law: 'MSS confirmed · Law #12' },
    { short: 'CAND', name: 'Live Candle',      val: 'Bullish body close',     ok: true,  law: 'Confirmation · Law #7' },
    { short: 'ATR',  name: 'ATR Band',         val: '1.12× mean (0.6–1.8×)',  ok: true,  law: 'ATR Stop buffer · Law #13' },
    { short: 'MACR', name: 'Macro Align',      val: 'Above EMA 200',          ok: true,  law: 'HTF alignment · Law #14' },
    { short: 'STOC', name: 'Stochastic',       val: '%K 64 > %D 58',          ok: true,  law: 'Momentum cross · Law #9' },
    { short: 'PATT', name: 'Pattern Gate',     val: 'No clean pattern',       ok: false, law: 'Awaiting candle pattern' },
    { short: 'FIBO', name: 'Fibonacci Zone',   val: 'Past 61.8% zone',        ok: false, law: 'Fibonacci gate · Law #10' },
  ];
  const ARIA_GATES_MIXED = [
    { short: 'EMA',  name: 'EMA Stack',        val: 'EMAs tangled',           ok: false, law: 'No clear slope · Law #1' },
    { short: 'RSI',  name: 'RSI Momentum',     val: 'RSI 48.1 neutral',       ok: false, law: 'Below 50 buy band · Law #9' },
    { short: 'MACD', name: 'MACD Direction',   val: 'Flat near zero',         ok: false, law: 'No expansion · Law #9' },
    { short: 'STRU', name: 'Market Structure', val: 'Range bound (10-bar)',   ok: false, law: 'MCC DEAD_ZONE check · Law #14' },
    { short: 'CAND', name: 'Live Candle',      val: 'Inside prior bar',       ok: false, law: 'Forming candle not final' },
    { short: 'ATR',  name: 'ATR Band',         val: '0.94× mean normal',      ok: true,  law: 'Normal vol (0.6–1.8×)' },
    { short: 'MACR', name: 'Macro Align',      val: 'Above EMA 200',          ok: true,  law: 'HTF context intact' },
    { short: 'STOC', name: 'Stochastic',       val: '%K 51 flat',             ok: true,  law: 'Mid-zone stabilization' },
    { short: 'PATT', name: 'Pattern Gate',     val: 'Pin bar rejection',      ok: true,  law: 'Rejection wick logged' },
    { short: 'FIBO', name: 'Fibonacci Zone',   val: 'Inside 50–61.8%',        ok: true,  law: 'Pullback zone · Law #10' },
  ];

  const ORACLE_DATA = {
    aligned: {
      regime: 'Trending · 4H↑',
      setupInval: '15m close below 1.08640',
      contextInval: '4H structural break below 1.08120',
      layers: [
        { tf: '4H', role: 'Higher-TF Context', status: 'TRENDING ↑', desc: 'Confirmed 2×2 swings (120-bar) rising; macro demand anchored at 1.08120.' },
        { tf: '1H', role: 'Active Structure',  status: 'HH / HL',    desc: 'Touch-based S/R cluster within 0.35× ATR(14); no majority-vote averaging.' },
        { tf: '15M', role: 'Setup Trigger',    status: 'READY',      desc: 'Rejection holding above 1.08690 cluster; distinct setup invalidation active.' },
        { tf: '5M', role: 'Timing Refinement', status: 'CONFIRM',    desc: 'Closed-candle impulse aligned with forming spot; entry timing window open.' },
      ],
    },
    mixed: {
      regime: 'Ranging · Uncertain',
      setupInval: '15m close outside 1.08610–1.08920',
      contextInval: '4H break below 1.07980',
      layers: [
        { tf: '4H', role: 'Higher-TF Context', status: 'UNCERTAIN',  desc: '2×2 swings overlapping inside prior weekly range; macro bias neutralized.' },
        { tf: '1H', role: 'Active Structure',  status: 'CONGESTED',  desc: 'Price rotating around mid-band 0.35× ATR(14) S/R cluster.' },
        { tf: '15M', role: 'Setup Trigger',    status: 'HOLD',       desc: 'No clean trigger at range extremes; avoid mid-range entries.' },
        { tf: '5M', role: 'Timing Refinement', status: 'WAIT CLOSE', desc: 'Forming candles snapping back inside prior body — wait for closed confirmation.' },
      ],
    },
  };

  const SENTINEL_FOCUS = [
    { sym: 'NAS100',  tf: '15m', ring: 0, angle: -0.62, m15: '7.2c Watch', h1: 'Aligned', h4: 'Aligned', spreadPct: '2.1%', shadow: 'atr2 / chan10', note: 'News-week short block armed. 7.2c closed-candle observer active; 7.3 challenger shadowing exits.' },
    { sym: 'XAU/USD', tf: '15m', ring: 0, angle:  0.88, m15: 'Review',     h1: 'Aligned', h4: 'Aligned', spreadPct: '2.8%', shadow: 'atr2 / chan10', note: '1R trail arm ready on closed 15m candle. Spread-to-stop well under the 5% challenger cap.' },
    { sym: 'XAU/USD', tf: '1h',  ring: 1, angle:  2.35, m15: '—',          h1: 'Review',  h4: 'Aligned', spreadPct: '1.4%', shadow: 'atr2 / chan10', note: 'Higher-TF expansion holding; wave-5 veto clear. Frozen cohort tracking live vs. backtest.' },
    { sym: 'BTC/USD', tf: '1h',  ring: 1, angle: -2.10, m15: '—',          h1: 'Wait',    h4: 'Aligned', spreadPct: '3.2%', shadow: 'atr2 / chan10', note: '24/7 closed-candle monitoring active; awaiting confirmed 1h trigger without auto-execution.' },
  ];

  const VIDEOS = [
    { kind: 'orientation', cat: 'ACADEMY & APP · GUIDE + VIDEO', dur: '0:32', title: 'How the Academy and app work together', desc: 'See where to learn, where to explore, and how to bring your observations back to your lessons.', poster: '/posters/motion-8.jpg', captions: '/captions/motion-8.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/c8ed9b23-79fb-4023-90b3-80f19fe477b5.mp4' },
    { kind: 'foundation', cat: 'CHART FOUNDATIONS · GUIDE + VIDEO', dur: '0:34', title: 'Make your chart readable', desc: 'Choose one market and timeframe, mark a horizontal level, then return to Cursor.', poster: '/posters/motion-1.jpg', captions: '/captions/motion-1.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/5f89eec4-2cdf-4bf9-8791-8172c25f7f3b.mp4' },
    { kind: 'foundation', cat: 'TRADE & RISK · GUIDE + VIDEO', dur: '0:45', title: 'Know your trade ticket', desc: 'Review direction, order type, lot size, SL/TP, estimated loss, margin, and R:R before a paper order.', poster: '/posters/motion-0.jpg', captions: '/captions/motion-0.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/3debebde-e7d6-445b-804d-2b29fe6817b9.mp4' },
    { kind: 'tools', cat: 'ANALYSIS TOOLS · GUIDE + VIDEO', dur: '0:32', title: 'Read a pattern with context', desc: 'Review the pattern name, direction and score in Scanner, then compare overlays with the chart.', poster: '/posters/motion-2.jpg', captions: '/captions/motion-2.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/b88e6fcf-ee48-4207-a5a1-3735a721b2eb.mp4' },
    { kind: 'tools', cat: 'ANALYSIS TOOLS · GUIDE + VIDEO', dur: '0:33', title: 'Understand ARIA’s checks', desc: 'Read ARIA’s market conditions, passed and failed gates, and its waiting verdict.', poster: '/posters/motion-5.jpg', captions: '/captions/motion-5.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/ab877314-f27b-4c8a-ae82-908942c58eb9.mp4' },
    { kind: 'tools', cat: 'ANALYSIS TOOLS · GUIDE + VIDEO', dur: '0:38', title: 'What Oracle’s percentage means', desc: 'Understand condition agreement and distinguish a score from a win probability.', poster: '/posters/motion-6.jpg', captions: '/captions/motion-6.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/183cdc29-3fcf-4c36-8679-27553cd857a6.mp4' },
    { kind: 'foundation', cat: 'PRACTICE & REVIEW · GUIDE + VIDEO', dur: '0:33', title: 'Turn a close into a review', desc: 'Read a paper close in Journal, then manually save a reflection in your Academy lesson.', poster: '/posters/motion-3.jpg', captions: '/captions/motion-3.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/e7d91057-68b9-4ec7-b701-de1578866ee4.mp4' },
    { kind: 'tools', cat: 'CHART FOUNDATIONS · GUIDE + VIDEO', dur: '0:37', title: 'Find your flow with shortcuts', desc: 'Open the shortcut reference and learn two keys you can use during each session.', poster: '/posters/motion-4.jpg', captions: '/captions/motion-4.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/32975123-0e6e-4622-9ea0-93e9416536fa.mp4' },
    { kind: 'orientation', cat: 'CLASS ATTENDANCE · GUIDE + VIDEO', dur: '0:32', title: 'How to join your scheduled class', desc: 'Find your invitation, check the time zone, join from email or your classroom, and ask for help.', poster: '/posters/motion-9.jpg', captions: '/captions/motion-9.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/c53d96a8-79d2-4ce6-80a0-9ad7cb359d26.mp4' },
    { kind: 'orientation', cat: 'WELCOME · GUIDE + VIDEO', dur: '0:41', title: 'Your next step. Clearer.', desc: 'Learn the foundations, explore analysis tools, and practise with guidance from your instructor.', poster: '/posters/motion-7.jpg', captions: '/captions/motion-7.vtt', mp4: 'https://d2ol7oe51mr4n9.cloudfront.net/user_3JK9HzQtMubHcINDjvbZuTRS9eo/4f3d22e5-3f51-4b09-8151-dd82a18f0c6d.mp4' },
  ];

  const SESSIONS = [
    ['01', 'Get oriented', 'Academy, paper workspace, and core habits'],
    ['02', 'Read and annotate a chart', 'Candles, structure, and one explainable level'],
    ['03', 'Understand the practice ticket', 'Direction, lot size, stop loss, and take profit'],
    ['04', 'Interpret app analysis', 'Scanner, ARIA’s ten checks, Oracle, and Sentinel'],
    ['05', 'Complete a practice workflow', 'End-to-end plan on live market prices'],
    ['06', 'Practice clinic', 'Live guided chart review and Q&A'],
    ['07', 'Review and next steps', 'Journaling, reflections, and progression criteria'],
  ];

  const JOURNAL = {
    context: '<strong>MARKET CONTEXT</strong> — Higher-timeframe trend is aligned. On the 15-minute chart, identify the level that would invalidate the idea before planning an entry.',
    plan: '<strong>THE ORIGINAL PLAN</strong><br>Entry <code class="mono">1.08840</code> · SL <code class="mono">1.08640</code> · TP <code class="mono">1.09240</code><br>Risk budget <code class="mono">1.0% / $100</code>. Keep the initial plan so results can be reviewed against original reasoning.',
    reflection: '<strong>REFLECTION PROMPT</strong> — Was the process followed? Record any change to the planned stop, size, or exit. <em>“What evidence would change my next decision?”</em>',
  };

  const FAQS = [
    ['How are ARIA and Oracle different?', 'ARIA audits 10 deterministic chart gates (EMA Stack through Fibonacci Zone) plus 14 Iron Laws to produce verdicts from MATCHED to BLOCKED. Oracle is a completely independent 4-timeframe top-down AI analyst (4H → 1H → 15M → 5M, confirmed 2×2 swings, 0.35× ATR S/R clusters, separate setup & context invalidation) that never reads ARIA’s scores. You may optionally send Oracle context one-way to ARIA. Neither predicts guaranteed profit.'],
    ['Does Sentinel run when I close the browser?', 'Yes. Sentinel is a server-side closed-candle observer focused on NAS100 15m, XAU/USD 15m & 1h, and BTC/USD 1h — running ARIA 7.2c Incumbent alongside 7.3 Challenger research cohorts and shadow exits (atr2, chan10). 15m FX is excluded (~17% spread/stop cost). It never places broker orders automatically for students.'],
    ['How does ProTrader measure discipline instead of lucky wins?', 'Your Trading Day tracks Kept Days (prepared + zero broken rules + all trades reviewed — profit never counts), keeps Process and Results scores separate (30 trades minimum, provisional until 100), includes Deriv tick / 1m trade replay with MFE/MAE, and unlocks Decision DNA after 20+ reviewed decisions.'],
    ['Where should I start, and can I ask a person for help?', 'Start with the free 18+ intake, watch the 10 short guides, and practise inside the $10,000 paper workspace. Reach a person anytime via @protrader_support_bot on Telegram or support@protraderacademy.company.'],
  ];

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    $('#toastStack').appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  /* ── Specular Mouse Spotlight ────────────────────────── */
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.spot-card');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - r.left}px`);
    card.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });

  /* ── 100% Real Multi-State ProTrader Workspace Inside Hero Titanium Bezel ── */
  const WS_REAL_STATES = {
    eurusd_15m_analysis: { src: `/v3/assets/workspace/ws_eurusd_15m_analysis.jpg?v=${V3_VER}`, sym: 'EUR/USD', code: 'EURUSD', tf: '15M', rtab: 'analysis', alt: 'Real Pro Trader live workspace — EUR/USD 15M Analysis' },
    eurusd_15m_sentinel: { src: `/v3/assets/workspace/ws_eurusd_15m_sentinel.jpg?v=${V3_VER}`, sym: 'EUR/USD', code: 'EURUSD', tf: '15M', rtab: 'sentinel', alt: 'Real Pro Trader live workspace — Sentinel tab' },
    eurusd_15m_oracle:   { src: `/v3/assets/workspace/ws_eurusd_15m_oracle.jpg?v=${V3_VER}`,   sym: 'EUR/USD', code: 'EURUSD', tf: '15M', rtab: 'oracle',   alt: 'Real Pro Trader live workspace — Oracle independent review' },
    eurusd_15m_journal:  { src: `/v3/assets/workspace/ws_eurusd_15m_journal.jpg?v=${V3_VER}`,  sym: 'EUR/USD', code: 'EURUSD', tf: '15M', rtab: 'journal',  alt: 'Real Pro Trader live workspace — Journal & Decision DNA' },
    eurusd_15m_trade:    { src: `/v3/assets/workspace/ws_eurusd_15m_trade.jpg?v=${V3_VER}`,    sym: 'EUR/USD', code: 'EURUSD', tf: '15M', rtab: 'trade',    alt: 'Real Pro Trader live workspace — Paper trade ticket' },
    eurusd_4h_analysis:  { src: `/v3/assets/workspace/ws_eurusd_4h_analysis.jpg?v=${V3_VER}`,  sym: 'EUR/USD', code: 'EURUSD', tf: '4H',  rtab: 'analysis', alt: 'Real Pro Trader live workspace — EUR/USD 4H Analysis' },
    gbpusd_15m_analysis: { src: `/v3/assets/workspace/ws_gbpusd_15m_analysis.jpg?v=${V3_VER}`, sym: 'GBP/USD', code: 'GBPUSD', tf: '15M', rtab: 'analysis', alt: 'Real Pro Trader live workspace — GBP/USD 15M Analysis' },
    usdjpy_15m_analysis: { src: `/v3/assets/workspace/ws_usdjpy_15m_analysis.jpg?v=${V3_VER}`, sym: 'USD/JPY', code: 'USDJPY', tf: '15M', rtab: 'analysis', alt: 'Real Pro Trader live workspace — USD/JPY 15M Analysis' },
  };

  // Exact pixel-verified percentage hitboxes mapped directly to the captured 1024x640 real workspace UI
  const WS_REAL_HOTSPOTS = [
    { state: 'eurusd_15m_analysis', label: 'Switch to EUR/USD', left: 6.2, top: 21.8, width: 14.8, height: 6.0, cue: false },
    { state: 'gbpusd_15m_analysis', label: 'Switch to GBP/USD', left: 6.2, top: 27.9, width: 14.8, height: 6.0, cue: true },
    { state: 'usdjpy_15m_analysis', label: 'Switch to USD/JPY', left: 6.2, top: 34.0, width: 14.8, height: 6.0, cue: false },
    { state: 'eurusd_15m_analysis', label: 'Switch timeframe to 15M', left: 29.0, top: 7.8, width: 3.1, height: 4.0, cue: false },
    { state: 'eurusd_4h_analysis',  label: 'Switch timeframe to 4H',  left: 34.9, top: 7.8, width: 2.8, height: 4.0, cue: true },
    { state: 'eurusd_15m_analysis', label: 'Open Analysis tab', left: 77.6, top: 22.8, width: 4.0, height: 5.2, cue: false },
    { state: 'eurusd_15m_sentinel', label: 'Open Sentinel tab', left: 81.8, top: 22.8, width: 4.0, height: 5.2, cue: false },
    { state: 'eurusd_15m_oracle',   label: 'Open Oracle tab',   left: 85.9, top: 22.8, width: 3.4, height: 5.2, cue: true },
    { state: 'eurusd_15m_journal',  label: 'Open Journal tab',  left: 89.4, top: 22.8, width: 3.8, height: 5.2, cue: false },
    { state: 'eurusd_15m_trade',    label: 'Open Trade tab',    left: 93.3, top: 22.8, width: 3.0, height: 5.2, cue: true },
  ];

  let activeWsReal = 'eurusd_15m_analysis';

  function syncHeroLiveTickerPill() {
    const st = WS_REAL_STATES[activeWsReal] || WS_REAL_STATES.eurusd_15m_analysis;
    const hSym = $('#heroLiveSym'), hP = $('#heroLivePrice'), hD = $('#heroLiveDelta');
    const tm = TICKER.find((x) => x.code === st.code);
    if (hSym) hSym.textContent = st.sym;
    if (tm && hP && hD) {
      const chg = ((tm.price - tm.base) / tm.base) * 100;
      const up = chg >= 0;
      hP.textContent = tm.price.toFixed(tm.digits);
      hD.textContent = `${up ? '↑ +' : '↓ '}${chg.toFixed(2)}%`;
      hD.className = up ? 'dir-up' : 'dir-down';
    } else if (st.code === 'USDJPY' && hP && hD) {
      hP.textContent = '162.417';
      hD.textContent = '↓ -0.19%';
      hD.className = 'dir-down';
    }
  }

  function initHeroRealWorkspace() {
    const scene = $('#heroSpatialScene');
    const bezel = $('#heroTiBezel');
    const floorShadow = $('#tiFloorShadow');
    const grabBar = $('#tiGrabBar');
    const hintEl = $('#tiSpatialHint');
    const imgA = $('#tiRealImgA');
    const imgB = $('#tiRealImgB');
    const hsWrap = $('#tiHotspots');
    const sheen = bezel ? bezel.querySelector('.ti-sheen') : null;
    const glare = bezel ? bezel.querySelector('.ti-glare-band') : null;
    if (!bezel || !imgA || !imgB || !hsWrap) return;

    // Preload all 8 real workspace views for instant 0ms crossfade
    Object.values(WS_REAL_STATES).forEach((s) => { const p = new Image(); p.src = s.src; });

    hsWrap.innerHTML = WS_REAL_HOTSPOTS.map((h) =>
      `<button type="button" class="ti-hs ${h.cue ? 'has-cue' : ''}" data-wsstate="${h.state}" aria-label="${h.label}" title="${h.label}" style="left:${h.left}%;top:${h.top}%;width:${h.width}%;height:${h.height}%"></button>`
    ).join('');

    let front = imgA, back = imgB;

    function setWsState(key, interacted) {
      const st = WS_REAL_STATES[key];
      if (!st) return;
      if (interacted) bezel.classList.add('has-interacted');
      activeWsReal = key;

      if (front.getAttribute('src') !== st.src) {
        back.src = st.src;
        back.alt = st.alt;
        back.classList.remove('is-back');
        back.classList.add('is-front');
        front.classList.remove('is-front');
        front.classList.add('is-back');
        const tmp = front; front = back; back = tmp;
      }

      $$('#heroTiBezel .ti-hs').forEach((b) => b.classList.toggle('is-active', b.dataset.wsstate === key));
      $$('#heroTiBezel .ti-foot-4 [data-wsstate]').forEach((b) => {
        const on = b.dataset.wsstate === key;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      syncHeroLiveTickerPill();
    }

    // ── 60fps Apple VisionOS Spatial Spring Physics Engine ──
    const sp = {
      rx: 0, ry: 0, tx: 0, ty: 0, tz: 0, sc: 1,
      vrx: 0, vry: 0, vtx: 0, vty: 0, vtz: 0, vsc: 0,
    };
    const tgt = { rx: 0, ry: 0, tx: 0, ty: 0, tz: 0, sc: 1 };
    const DEFAULT_HINT = 'GRAB BAR OR DRAG TO PICK UP · CLICK SCREEN TO USE';
    const ACTIVE_HINT = 'HOLDING IN 3D SPACE · RELEASE TO SETTLE';

    let t = 0;
    let isHovering = false;
    let isDragging = false;
    let pendingDrag = false;
    let dragMoved = false;
    let startX = 0, startY = 0;
    let captureEl = null;
    let pointerId = null;
    let hoverRx = 0, hoverRy = 0, hoverOnHs = false;

    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    function setPickedUp(on) {
      if (scene) scene.classList.toggle('is-picked-up', on);
      bezel.classList.toggle('is-picked-up', on);
      if (hintEl) hintEl.textContent = on ? ACTIVE_HINT : DEFAULT_HINT;
    }

    bezel.addEventListener('click', (e) => {
      if (dragMoved) {
        e.preventDefault();
        e.stopPropagation();
        dragMoved = false;
        return;
      }
      const btn = e.target.closest('[data-wsstate]');
      if (btn) setWsState(btn.dataset.wsstate, true);
    });

    function onPointerDown(e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.target.closest('.ti-open-live')) return;
      startX = e.clientX;
      startY = e.clientY;
      dragMoved = false;
      pointerId = e.pointerId;

      const immediateGrab = !!e.target.closest('#tiGrabBar') || !!e.target.closest('.ti-topbar');
      if (immediateGrab) {
        isDragging = true;
        pendingDrag = false;
        dragMoved = true;
        captureEl = e.currentTarget;
        try { captureEl.setPointerCapture(pointerId); } catch (_) {}
        setPickedUp(true);
        tgt.tz = 48;
        tgt.sc = 1.042;
      } else {
        isDragging = false;
        pendingDrag = true;
        captureEl = e.currentTarget;
      }
    }

    function onPointerMove(e) {
      if (scene) {
        const r = scene.getBoundingClientRect();
        const nx = (e.clientX - r.left) / Math.max(1, r.width);
        const ny = (e.clientY - r.top) / Math.max(1, r.height);
        hoverOnHs = !!e.target.closest('.ti-hs');
        const amp = hoverOnHs ? 0.55 : 1.0;
        hoverRy = (nx - 0.5) * 18 * amp;
        hoverRx = (0.5 - ny) * 13 * amp;
        if (sheen) {
          sheen.style.setProperty('--tx', `${(nx * 100).toFixed(1)}%`);
          sheen.style.setProperty('--ty', `${(ny * 100).toFixed(1)}%`);
        }
      }

      if (pendingDrag) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.hypot(dx, dy) > 6) {
          pendingDrag = false;
          isDragging = true;
          dragMoved = true;
          try { if (captureEl && pointerId !== null) captureEl.setPointerCapture(pointerId); } catch (_) {}
          setPickedUp(true);
        }
      }

      if (isDragging) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        tgt.tx = clamp(dx * 0.42, -34, 34);
        tgt.ty = clamp(dy * 0.34, -24, 24);
        tgt.ry = clamp(dx * 0.16, -22, 22);
        tgt.rx = clamp(-dy * 0.13, -16, 16);
        tgt.tz = 48;
        tgt.sc = 1.042;
      }
    }

    function endDrag() {
      if (captureEl && pointerId !== null) {
        try { captureEl.releasePointerCapture(pointerId); } catch (_) {}
      }
      pendingDrag = false;
      if (isDragging) {
        isDragging = false;
        setPickedUp(false);
        // Keep dragMoved briefly only if click fires synchronously after pointerup
        setTimeout(() => { dragMoved = false; }, 60);
      }
      captureEl = null;
      pointerId = null;
    }

    const dragTarget = scene || bezel;
    dragTarget.addEventListener('pointerenter', () => { isHovering = true; });
    dragTarget.addEventListener('pointerleave', () => {
      isHovering = false;
      hoverOnHs = false;
      if (!isDragging) { hoverRx = 0; hoverRy = 0; }
    });
    bezel.addEventListener('pointerdown', onPointerDown);
    if (grabBar) grabBar.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    function stepSpatial() {
      const narrow = window.innerWidth <= 720;
      if (motionPaused) {
        tgt.rx = 0; tgt.ry = 0; tgt.tx = 0; tgt.ty = 0; tgt.tz = 0; tgt.sc = 1;
      } else if (isDragging) {
        // controlled directly by pointer drag
      } else if (isHovering) {
        tgt.rx = hoverRx;
        tgt.ry = hoverRy;
        tgt.tx = 0;
        tgt.ty = hoverOnHs ? 0 : -4;
        tgt.tz = hoverOnHs ? 10 : 16;
        tgt.sc = hoverOnHs ? 1.006 : 1.014;
      } else {
        t += 0.016;
        if (narrow) {
          tgt.rx = 1.4 + Math.sin(t * 0.80) * 1.2;
          tgt.ry = -2.0 + Math.cos(t * 0.62) * 1.8;
          tgt.tx = 0;
          tgt.ty = Math.sin(t * 0.95) * -4.2;
          tgt.tz = 2 + Math.sin(t * 0.95) * 4;
          tgt.sc = 1.0;
        } else {
          tgt.rx = 2.8 + Math.sin(t * 0.80) * 2.4;
          tgt.ry = -4.8 + Math.cos(t * 0.62) * 3.6;
          tgt.tx = 0;
          tgt.ty = Math.sin(t * 0.95) * -6.5;
          tgt.tz = 4 + Math.sin(t * 0.95) * 6;
          tgt.sc = 1.0;
        }
      }

      const K = 0.13, D = 0.76;
      sp.vrx = (sp.vrx + (tgt.rx - sp.rx) * K) * D; sp.rx += sp.vrx;
      sp.vry = (sp.vry + (tgt.ry - sp.ry) * K) * D; sp.ry += sp.vry;
      sp.vtx = (sp.vtx + (tgt.tx - sp.tx) * K) * D; sp.tx += sp.vtx;
      sp.vty = (sp.vty + (tgt.ty - sp.ty) * K) * D; sp.ty += sp.vty;
      sp.vtz = (sp.vtz + (tgt.tz - sp.tz) * K) * D; sp.tz += sp.vtz;
      sp.vsc = (sp.vsc + (tgt.sc - sp.sc) * K) * D; sp.sc += sp.vsc;

      bezel.style.transform = `translate3d(${sp.tx.toFixed(2)}px, ${sp.ty.toFixed(2)}px, ${sp.tz.toFixed(2)}px) rotateX(${sp.rx.toFixed(2)}deg) rotateY(${sp.ry.toFixed(2)}deg) scale(${sp.sc.toFixed(4)})`;
      bezel.style.setProperty('--rim-angle', `${(142 + sp.ry * 2.6).toFixed(1)}deg`);

      if (glare) {
        glare.style.setProperty('--gx', `${(-sp.ry * 1.4).toFixed(2)}%`);
        glare.style.setProperty('--gy', `${(sp.rx * 1.2).toFixed(2)}%`);
      }

      if (floorShadow) {
        const shX = sp.tx * 0.7 - sp.ry * 1.4;
        const shScale = 1 + sp.tz * 0.004;
        const shOp = clamp(0.78 - sp.tz * 0.0065, 0.36, 0.84);
        floorShadow.style.transform = `translate3d(${shX.toFixed(2)}px, 0, 0) scale(${shScale.toFixed(3)})`;
        floorShadow.style.opacity = shOp.toFixed(2);
      }

      requestAnimationFrame(stepSpatial);
    }

    setWsState('eurusd_15m_analysis', false);
    requestAnimationFrame(stepSpatial);
  }

  /* ── Dual-Device 3D Hardware Studio (Locked to Titanium Studio) ── */
  function initWorkspace3DShowcase() {
    const shell = $('#ws3dShell');
    const stage = $('#ws3dStage');
    const scene = $('#hw3dScene');
    const imgA = $('#hwDeskImgA');
    const imgB = $('#hwDeskImgB');
    if (!shell || !stage || !scene || !imgA || !imgB) return;

    stage.dataset.theme = 'titanium';
    shell.style.setProperty('--ws-glow', 'rgba(147, 197, 253, 0.18)');
    shell.style.setProperty('--ws-beam-a', 'rgba(226, 232, 240, 0.85)');
    shell.style.setProperty('--ws-beam-b', 'rgba(56, 189, 248, 0.85)');

    let front = imgA, back = imgB;

    function setDeskScreen(stateKey) {
      const st = WS_REAL_STATES[stateKey];
      if (!st) return;
      $$('[data-hwscreen]').forEach((b) => b.classList.toggle('is-active', b.dataset.hwscreen === stateKey));
      if (front.getAttribute('src') !== st.src) {
        back.src = st.src;
        back.alt = st.alt;
        back.classList.remove('is-back');
        back.classList.add('is-front');
        front.classList.remove('is-front');
        front.classList.add('is-back');
        const tmp = front; front = back; back = tmp;
      }
    }

    // Spring-damped 3D studio camera tilt & drag orbit
    let rx = 0, ry = 0, vrx = 0, vry = 0, tRx = 0, tRy = 0;
    let dragging = false, startX = 0, startY = 0, baseRx = 0, baseRy = 0;

    scene.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true;
      startX = e.clientX; startY = e.clientY;
      baseRx = tRx; baseRy = tRy;
      scene.classList.add('is-grabbing');
      try { scene.setPointerCapture(e.pointerId); } catch (_) {}
    });
    scene.addEventListener('pointermove', (e) => {
      if (motionPaused) return;
      if (dragging) {
        tRy = Math.max(-16, Math.min(16, baseRy + (e.clientX - startX) * 0.08));
        tRx = Math.max(-10, Math.min(10, baseRx - (e.clientY - startY) * 0.06));
      } else {
        const r = scene.getBoundingClientRect();
        const nx = (e.clientX - r.left) / Math.max(1, r.width);
        const ny = (e.clientY - r.top) / Math.max(1, r.height);
        tRy = (nx - 0.5) * 14;
        tRx = (0.5 - ny) * 9;
      }
    });
    const endOrbit = () => {
      dragging = false;
      scene.classList.remove('is-grabbing');
      tRx = 0; tRy = 0;
    };
    scene.addEventListener('pointerup', endOrbit);
    scene.addEventListener('pointercancel', endOrbit);
    scene.addEventListener('pointerleave', () => { if (!dragging) { tRx = 0; tRy = 0; } });

    function tickStudio() {
      if (motionPaused) {
        rx = 0; ry = 0; vrx = 0; vry = 0;
      } else {
        vrx = (vrx + (tRx - rx) * 0.11) * 0.78; rx += vrx;
        vry = (vry + (tRy - ry) * 0.11) * 0.78; ry += vry;
      }
      stage.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
      stage.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
      stage.style.setProperty('--hw-rim-deg', `${(138 + ry * 2.4).toFixed(1)}deg`);
      stage.style.setProperty('--hw-gx', `${(-ry * 1.6).toFixed(2)}%`);
      requestAnimationFrame(tickStudio);
    }

    document.addEventListener('click', (e) => {
      const sbtn = e.target.closest('[data-hwscreen]');
      if (sbtn) setDeskScreen(sbtn.dataset.hwscreen);
    });

    requestAnimationFrame(tickStudio);
  }

  /* ── Institutional Candlestick Renderer (shared by Oracle & Risk Lab) ── */
  function drawProCandle(ctx, x, bw, o, h, l, c, yOf, focused, dimmed) {
    const up = c >= o;
    const wx = Math.floor(x) + 0.5;
    const yo = yOf(o), yc = yOf(c);
    const yh = yOf(h), yl = yOf(l);
    const top = Math.min(yo, yc);
    const bh = Math.max(1.5, Math.abs(yc - yo));
    const bx = Math.round(x - bw / 2) + 0.5;
    const bwi = Math.max(3, Math.round(bw) - 1);

    ctx.save();
    ctx.globalAlpha = dimmed ? 0.42 : 1;
    // Crisp 1px pixel-aligned wick
    ctx.strokeStyle = up ? '#2EEBB0' : '#FB7185';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(wx, yh);
    ctx.lineTo(wx, yl);
    ctx.stroke();

    // Subtle institutional gradient body fill + crisp 1px edge
    if (up) {
      const gr = ctx.createLinearGradient(0, top, 0, top + bh);
      gr.addColorStop(0, focused ? '#4BF3BE' : '#10D998');
      gr.addColorStop(1, '#099669');
      ctx.fillStyle = gr;
      ctx.fillRect(bx, top, bwi, bh);
      ctx.strokeStyle = '#3EF2BA';
      ctx.strokeRect(bx, top, bwi, bh);
    } else {
      const gr = ctx.createLinearGradient(0, top, 0, top + bh);
      gr.addColorStop(0, focused ? '#FDA4AF' : '#F43F5E');
      gr.addColorStop(1, '#BE123C');
      ctx.fillStyle = gr;
      ctx.fillRect(bx, top, bwi, bh);
      ctx.strokeStyle = '#FB7185';
      ctx.strokeRect(bx, top, bwi, bh);
    }
    ctx.restore();
  }

  function renderTicker() {
    const html = TICKER.map((m) => {
      const chg = ((m.price - m.base) / m.base) * 100;
      const up = chg >= 0;
      return `<span class="tk-item"><strong class="mono">${m.label}</strong><span class="mono muted" data-tp="${m.code}">${m.price.toFixed(m.digits)}</span><span class="mono ${up ? 'dir-up' : 'dir-down'}" data-tc="${m.code}">${up ? '↑ +' : '↓ '}${chg.toFixed(2)}%</span></span>`;
    }).join('');
    $('#tickerTrack').innerHTML = html + html;
  }

  /* ── Realistic 52-Bar Institutional OHLCV Dataset for Risk Lab ── */
  const BASE_CANDLES = (() => {
    const plan = [
      // [body, upperWick, lowerWick, vol] — tight Asian consolidation -> London sweep -> impulse -> pullback -> BOS -> retest
      [ 0.14, 0.12, 0.10, 0.52], [-0.10, 0.14, 0.10, 0.48], [ 0.08, 0.18, 0.12, 0.44], [-0.16, 0.10, 0.14, 0.58],
      [ 0.05, 0.15, 0.16, 0.40], [-0.12, 0.12, 0.18, 0.50], [ 0.10, 0.14, 0.12, 0.46], [-0.04, 0.18, 0.16, 0.38],
      [-0.22, 0.10, 0.14, 0.66], [ 0.08, 0.12, 0.16, 0.52], [-0.14, 0.10, 0.22, 0.60], [-0.42, 0.08, 0.64, 1.48],
      [ 0.54, 0.10, 0.38, 1.62], [ 0.48, 0.12, 0.10, 1.38], [ 0.34, 0.16, 0.08, 1.18], [-0.14, 0.20, 0.10, 0.72],
      [-0.18, 0.12, 0.16, 0.64], [ 0.04, 0.18, 0.20, 0.46], [ 0.28, 0.10, 0.14, 0.94], [ 0.42, 0.14, 0.08, 1.24],
      [-0.10, 0.22, 0.12, 0.68], [-0.22, 0.12, 0.16, 0.74], [-0.12, 0.14, 0.28, 0.66], [ 0.16, 0.12, 0.18, 0.70],
      [ 0.38, 0.12, 0.08, 1.12], [ 0.52, 0.10, 0.10, 1.42], [ 0.22, 0.24, 0.10, 0.96], [-0.14, 0.14, 0.18, 0.62],
      [-0.20, 0.10, 0.14, 0.68], [-0.06, 0.18, 0.22, 0.50], [ 0.26, 0.12, 0.14, 0.88], [ 0.44, 0.10, 0.08, 1.28],
      [ 0.16, 0.20, 0.12, 0.78], [-0.12, 0.12, 0.18, 0.58], [ 0.22, 0.14, 0.12, 0.84], [ 0.30, 0.10, 0.10, 1.04],
      [-0.18, 0.16, 0.14, 0.66], [-0.08, 0.12, 0.20, 0.54], [ 0.20, 0.12, 0.10, 0.80], [ 0.14, 0.18, 0.12, 0.72],
      [-0.12, 0.14, 0.14, 0.58], [ 0.24, 0.12, 0.10, 0.88], [ 0.18, 0.16, 0.12, 0.76], [-0.10, 0.14, 0.16, 0.54],
      [ 0.22, 0.10, 0.12, 0.92], [ 0.12, 0.16, 0.14, 0.68], [-0.08, 0.14, 0.18, 0.52], [ 0.24, 0.10, 0.10, 0.98],
      [ 0.16, 0.14, 0.08, 0.82], [-0.06, 0.12, 0.16, 0.58], [ 0.18, 0.10, 0.12, 0.90], [ 0.12, 0.12, 0.10, 0.86],
    ];
    const u = 0.00056;
    let p = 1.08610;
    const raw = plan.map(([b, uw, lw, vol]) => {
      const o = p, c = o + b * u;
      const h = Math.max(o, c) + uw * u;
      const l = Math.min(o, c) - lw * u;
      p = c;
      return { o, h, l, c, vol };
    });
    const shift = 1.08840 - raw[raw.length - 1].c;
    return raw.map((b) => ({ o: b.o + shift, h: b.h + shift, l: b.l + shift, c: b.c + shift, vol: b.vol }));
  })();
  const ema = (arr, n) => { const k = 2 / (n + 1); let prev = arr[0]; return arr.map((v, i) => (prev = i === 0 ? v : v * k + prev * (1 - k))); };

  /* ── 5-Chapter Stepper, Quiz & Intelligence ──────────── */
  let activeCh = 0;
  function renderChapters() {
    $('#chapterTabs').innerHTML = CHAPTERS.map((c, i) => `<button type="button" class="chapter-btn ${i === activeCh ? 'is-active' : ''}" role="tab" aria-selected="${i === activeCh}" data-ch="${i}"><span>${c.num}</span><strong>${c.name}</strong></button>`).join('');
    const ch = CHAPTERS[activeCh];
    $('#chapterStage').innerHTML = `<div><span class="eyebrow">Chapter ${ch.num} · ${ch.name}</span><h3>${ch.title}</h3><p>${ch.desc}</p><button type="button" class="btn btn-primary btn-sm" id="chNextBtn">${activeCh < 4 ? 'Next chapter →' : 'Start Free Intake'}</button></div><div class="cv-box">${ch.rows.map(([k, v]) => `<div class="cv-row"><span class="muted">${k}</span><strong class="mono">${v}</strong></div>`).join('')}</div>`;
    $('#chNextBtn').addEventListener('click', () => { if (activeCh < 4) { activeCh++; renderChapters(); } else openEnrollModal(); });
  }

  let qIdx = 0; const qAns = [];
  function renderQuiz() {
    $('#quizProgressBar').style.width = `${Math.min(100, (qIdx / QUIZ.length) * 100)}%`;
    if (qIdx >= QUIZ.length) {
      $('#quizStepLabel').textContent = 'Complete · Plan ready';
      $('#quizQuestion').textContent = 'Your Pro Trader Academy starting plan is ready.';
      $('#quizOptions').innerHTML = '<p class="muted">Retake anytime or jump straight into your recommended track.</p>';
      const e = qAns[0];
      if (e === 'beginner') { $('#qrTitle').textContent = 'Foundations Track (Guides 01–06)'; $('#qrDesc').textContent = 'Start calm and risk-free: master structure, timeframes, and 1% risk sizing.'; $('#qrList').innerHTML = '<li>Begin at Video 01 · Get Oriented</li><li>Practice Risk Lab at 0.50%–1.00%</li><li>Join Guided Session 01–03</li>'; }
      else if (e === 'intermediate') { $('#qrTitle').textContent = 'Risk & Discipline Reset (05–10)'; $('#qrDesc').textContent = 'Fix inconsistent sizing and stop rules with the draggable Risk Lab and Oracle invalidation.'; $('#qrList').innerHTML = '<li>Start with Video 03 · Trade Ticket</li><li>Use Sentinel to skip choppy ranges</li><li>Join Session 06 Practice Clinic</li>'; }
      else { $('#qrTitle').textContent = 'Execution & Decision DNA Lab'; $('#qrDesc').textContent = 'Sharpen repeatable decisions with ARIA 10-point audits and 20-trade journal reviews.'; $('#qrList').innerHTML = '<li>Start with Video 05 &amp; 06 · ARIA/Oracle</li><li>Complete 20 Process Journal records</li><li>Join Session 07 Review Clinic</li>'; }
      return;
    }
    const st = QUIZ[qIdx];
    $('#quizStepLabel').textContent = `Question ${qIdx + 1} of 3`;
    $('#quizQuestion').textContent = st.q;
    $('#quizOptions').innerHTML = st.opts.map((o) => `<button type="button" class="quiz-opt" data-qopt="${o.k}"><strong>${o.t}</strong><span>${o.s}</span></button>`).join('');
  }

  /* ── Holographic Neural Intelligence Command Core (Real ARIA / Oracle / Sentinel) ── */
  let intelMode = 'aria', snapMode = 'aligned', selS = 0;
  const exploredIntel = new Set(['aria']);
  let hoveredGate = -1, hoveredLayer = -1;
  let evalCycle = 4820, diodePulse = 0, rxRejectFlash = 0, autoFocusGate = 0, liveStreamIdx = 0;
  let scanState = { active: false, phase: null, start: 0, returnMode: 'aria' };
  let intelHits = []; // clickable/hoverable canvas targets

  function syncIntelTabCues() {
    const order = ['aria', 'oracle', 'sentinel'];
    const curIdx = order.indexOf(intelMode);
    let nextCue = null;
    if (curIdx === 0) nextCue = 'oracle';
    else if (curIdx === 1) nextCue = 'sentinel';
    else nextCue = order.find((k) => !exploredIntel.has(k)) || null;

    $$('[data-intel]').forEach((b) => {
      const k = b.dataset.intel;
      const isAct = k === intelMode;
      b.classList.toggle('is-active', isAct);
      b.classList.toggle('is-explored', exploredIntel.has(k));
      b.classList.toggle('is-next-cue', !isAct && k === nextCue);
      b.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
  }

  function switchIntelMode(nextMode, keepScan = false) {
    if (!nextMode) return;
    if (!keepScan && scanState.active) stopDiagnosticScan(true);
    intelMode = nextMode;
    hoveredGate = -1;
    hoveredLayer = -1;
    exploredIntel.add(nextMode);
    syncIntelTabCues();
    renderIntel();
  }

  let selectedOracleLayer = 0;
  let scanTimers = [];

  function setScanProgress(pct) {
    const el = $('#scanProgressFill');
    if (el) el.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }

  function stopDiagnosticScan(silent = false) {
    scanTimers.forEach((id) => clearTimeout(id));
    scanTimers = [];
    scanState = { active: false, phase: null, start: 0, returnMode: intelMode };
    setScanProgress(0);
    const btn = $('#runDiagScanBtn');
    if (btn) {
      btn.classList.remove('is-scanning');
      btn.innerHTML = '<span class="pulse-dot"></span><span>▶ Run Live Scan</span>';
    }
    syncIntelTabCues();
    if (!silent) {
      setIntelStream(`[${utcStamp()} · SCAN PAUSED] Stopped — click any gate, timeframe, or market to explore at your own pace`);
    }
  }

  function utcStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  }

  function barCountdown(periodSec) {
    const nowSec = Math.floor(Date.now() / 1000);
    const rem = periodSec - (nowSec % periodSec);
    const m = Math.floor(rem / 60), s = rem % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function setIntelStream(msg) {
    const el = $('#intelStreamText');
    if (el) el.textContent = msg;
  }

  function updateIntelHud() {
    const aligned = snapMode === 'aligned';
    const left = $('#ivHudLeft'), badge = $('#ivHudBadge'), right = $('#ivHudRight');
    const qEl = $('#intelQuestion');
    const hint = $('#ivFootHint'), meta = $('#ivFootMeta');
    if (!left) return;
    if (intelMode === 'aria') {
      left.textContent = 'ARIA v7.2 · 10 DETERMINISTIC GATES';
      if (qEl) qEl.textContent = aligned
        ? 'Does EUR/USD 15m satisfy all ten structural gates?'
        : 'Why is ARIA holding back on EUR/USD 15m?';
      badge.textContent = aligned ? 'MATCHED · 8/10' : 'WAITING · 5/10';
      badge.className = `badge-pill mono ${aligned ? 'badge-emerald' : 'badge-amber'}`;
      right.textContent = '14 IRON LAWS ARMED';
      hint.textContent = 'Drag to orbit 3D chamber · Hover or click any orb';
      meta.textContent = 'Volumetric Flux Manifold · Synaptic Gate Arcs';
    } else if (intelMode === 'oracle') {
      left.textContent = 'ORACLE 4-TF · INDEPENDENT ANALYST';
      if (qEl) qEl.textContent = aligned
        ? 'Does 4H structure independently confirm the 15m trigger?'
        : 'Why does Oracle flag an uncertain range?';
      badge.textContent = aligned ? 'PHASE LOCK 0.94' : 'PHASE LOCK 0.41';
      badge.className = `badge-pill mono ${aligned ? 'badge-ice' : 'badge-amber'}`;
      right.textContent = 'ONE-WAY · ZERO ARIA INPUT';
      hint.textContent = 'Drag to orbit 3D chamber · Click any timeframe orb';
      meta.textContent = '2×2 Swings · 0.35× ATR Clusters · Vote: OFF';
    } else {
      const f = SENTINEL_FOCUS[selS] || SENTINEL_FOCUS[0];
      left.textContent = 'SENTINEL · 24/7 CLOSED-CANDLE MONITOR';
      if (qEl) qEl.textContent = 'Which closed candles across 24/7 markets deserve review right now?';
      badge.textContent = `${f.sym} ${f.tf} · LOCKED`;
      badge.className = 'badge-pill badge-emerald mono';
      right.textContent = '7.2c INCUMBENT + 7.3 SHADOW';
      hint.textContent = 'Drag to orbit 3D chamber · Click any market orb';
      meta.textContent = '4 Live Focus Feeds · FX-15m Sector Excluded';
    }
  }

  function renderIntel() {
    const aligned = snapMode === 'aligned';
    updateIntelHud();
    const box = $('#intelInspector');
    const dock = $('#intelStageDock');
    if (!box) return;

    if (intelMode === 'aria') {
      const gates = aligned ? ARIA_GATES_ALIGNED : ARIA_GATES_MIXED;
      const verdict = aligned ? 'MATCHED' : 'WAITING';
      const score = aligned ? 8 : 5;
      box.innerHTML = `
        <div class="in-head">
          <div>
            <span class="eyebrow" style="margin-bottom:4px">ARIA / 10 Real Gates</span>
            <h3>Deterministic math. Inspectable verdicts.</h3>
          </div>
          <span class="badge-pill mono ${aligned ? 'badge-emerald' : 'badge-amber'}">${score}/10 · ${verdict}</span>
        </div>
        <div class="verdict-strip" aria-label="Real ARIA verdict states">
          ${ARIA_VERDICTS.map((v) => {
            const on = v === verdict;
            const cls = on ? (aligned ? 'is-on-matched' : 'is-on-waiting') : '';
            return `<span class="v-pill ${cls}">${v}</span>`;
          }).join('')}
        </div>
        <div class="ten-bars">${gates.map((g) => `<i class="${g.ok ? 'on' : ''}"></i>`).join('')}</div>
        <div class="gate-grid">
          ${gates.map((g, i) => `
            <button type="button" class="gate-row ${g.ok ? 'ok' : 'no'} ${hoveredGate === i ? 'is-hovered' : ''}" data-gate="${i}">
              <span class="gate-top"><span>${String(i + 1).padStart(2, '0')} · ${g.name}</span><span class="mono ${g.ok ? 'text-emerald' : 'text-coral'}">${g.ok ? '✓' : '—'}</span></span>
              <span class="gate-sub">${g.val}</span>
            </button>`).join('')}
        </div>`;
      if (dock) {
        dock.innerHTML = `
          <div class="honest-bar"><span><strong>14 Iron Laws + AI Copilot:</strong> Mirror, Dead Cat, Wyckoff, FVG, MCC Supremacy &amp; NAS100 news-week short block. Gemini streams plain-English explanations with strict privacy scrubbing (no name, email, balance, or positions sent).</span></div>
          <button type="button" class="intel-next-cta" data-jump-intel="oracle">
            <span class="inc-copy">
              <span class="inc-eyebrow mono">Up next · 02 / 03</span>
              <strong>Oracle · Independent 4-TF Analyst</strong>
              <span class="inc-sub">See how Oracle reads 4H → 5M hierarchy without ever touching ARIA’s score.</span>
            </span>
            <span class="inc-go mono">Inspect Oracle →</span>
          </button>`;
      }
      if (!scanState.active) setIntelStream(`[ARIA v7.2] ${score}/10 gates passed → Verdict ${verdict} · Hover any gate row or filament to inspect law telemetry`);
    } else if (intelMode === 'oracle') {
      const o = ORACLE_DATA[snapMode];
      box.innerHTML = `
        <div class="in-head">
          <div>
            <span class="eyebrow" style="margin-bottom:4px">Oracle / Independent 4-TF Analyst</span>
            <h3>Top-down hierarchy — never a majority vote.</h3>
          </div>
          <span class="badge-pill mono ${aligned ? 'badge-ice' : 'badge-amber'}">${o.regime}</span>
        </div>
        <div class="isolation-banner">
          <div class="isolation-head">
            <strong>One-Way Independence Shield</strong>
            <button type="button" class="btn-diode mono" id="fireDiodeBtn">Transmit 1-Way → ARIA</button>
          </div>
          <span>Oracle never reads ARIA scores, verdicts, or execution state. Users may optionally send Oracle context one-way to ARIA.</span>
        </div>
        <div class="oracle-layers">
          ${o.layers.map((l, i) => `
            <button type="button" class="oracle-layer ${(hoveredLayer >= 0 ? hoveredLayer : selectedOracleLayer) === i ? 'is-hovered' : ''}" data-olayer="${i}">
              <span class="ol-top"><span style="display:inline-flex;align-items:center;gap:8px"><span class="ol-tf">${l.tf}</span><strong>${l.role}</strong></span><span class="mono ${l.status.includes('TREND') || l.status === 'READY' || l.status === 'CONFIRM' || l.status === 'HH / HL' ? 'text-emerald' : 'text-amber'}" style="font-size:10.5px">${l.status}</span></span>
              <span class="ol-desc">${l.desc}</span>
            </button>`).join('')}
        </div>
        <div class="inval-grid">
          <div class="inval-box"><strong class="text-coral">SETUP INVALIDATION</strong><span>${o.setupInval}</span></div>
          <div class="inval-box is-ctx"><strong class="text-amber">CONTEXT INVALIDATION</strong><span>${o.contextInval}</span></div>
        </div>`;
      if (dock) {
        dock.innerHTML = `
          <div class="honest-bar"><span><strong>Also shipped:</strong> Chart image upload, forming-candle spot vs. closed updates, saved Journal reviews, ElevenLabs voice, and Weekend Study Mode.</span></div>
          <button type="button" class="intel-next-cta" data-jump-intel="sentinel">
            <span class="inc-copy">
              <span class="inc-eyebrow mono">Up next · 03 / 03</span>
              <strong>Sentinel · 7.2c / 7.3 Cohort Radar</strong>
              <span class="inc-sub">Watch 24/7 closed-candle monitoring across NAS100, Gold &amp; Bitcoin.</span>
            </span>
            <span class="inc-go mono">Inspect Sentinel →</span>
          </button>`;
      }
      const fdb = $('#fireDiodeBtn');
      if (fdb) {
        fdb.addEventListener('click', () => {
          diodePulse = 1;
          rxRejectFlash = 1;
          fdb.classList.add('is-firing');
          fdb.textContent = 'Transmitting…';
          setIntelStream(`[${utcStamp()} · ORACLE → ARIA] One-way context packet transmitted · Reverse ARIA read blocked (RX: 0 bytes)`);
          toast('One-way context transmitted (RX blocked)');
          setTimeout(() => {
            fdb.classList.remove('is-firing');
            fdb.textContent = 'Transmit 1-Way → ARIA';
          }, 950);
        });
      }
      if (!scanState.active) setIntelStream(`[${utcStamp()} · ORACLE 4-TF] Regime: ${o.regime} · 2×2 swings & 0.35× ATR density locked · One-way diode verified`);
    } else {
      const f = SENTINEL_FOCUS[selS] || SENTINEL_FOCUS[0];
      box.innerHTML = `
        <div class="in-head">
          <div>
            <span class="eyebrow" style="margin-bottom:4px">Sentinel / Closed-Candle Research Lab</span>
            <h3>24/7 observer. Versioned cohort gates.</h3>
          </div>
          <span class="badge-pill badge-emerald mono">NO AUTO-ORDERS</span>
        </div>
        <div class="cohort-compare">
          <div class="cohort-box">
            <strong class="text-emerald">ARIA 7.2c · INCUMBENT</strong>
            <span>Closed-candle 10-gate scanner, 1R trail arm, wave-5 veto &amp; NAS100 news-week short block.</span>
          </div>
          <div class="cohort-box is-chal">
            <strong class="text-ice">ARIA 7.3 · CHALLENGER</strong>
            <span>Real-markets-only paper challenger · 5% spread-to-stop cost cap · exit shadow: <code>atr2</code> / <code>chan10</code>.</span>
          </div>
        </div>
        <table class="matrix-table">
          <thead><tr><th>Focus Market</th><th>TF</th><th>State</th><th>Spread/Stop</th></tr></thead>
          <tbody>
            ${SENTINEL_FOCUS.map((x, i) => `
              <tr class="${i === selS ? 'is-sel' : ''}" data-srow="${i}">
                <td><strong class="mono">${x.sym}</strong></td>
                <td class="mono muted">${x.tf}</td>
                <td class="${x.m15 === 'Review' || x.h1 === 'Review' ? 'text-ice' : 'text-emerald'} mono">${x.tf === '15m' ? x.m15 : x.h1}</td>
                <td class="mono text-emerald">${x.spreadPct}</td>
              </tr>`).join('')}
          </tbody>
        </table>
        <div class="excl-badge">✕ 15m FX EXCLUDED · 1-yr replay showed spread costing ~17% of stop</div>`;
      if (dock) {
        dock.innerHTML = `
          <div class="honest-bar"><span><strong>${f.sym} ${f.tf}:</strong> ${f.note}</span></div>
          <div class="intel-next-row">
            <button type="button" class="intel-next-cta" data-jump-scan="1">
              <span class="inc-copy">
                <span class="inc-eyebrow mono">Full sequence · 3 engines</span>
                <strong>Run Live 3-Engine Diagnostic Scan</strong>
                <span class="inc-sub">Watch Sentinel, ARIA’s 10 gates, and Oracle’s 4-TF diode cascade together.</span>
              </span>
              <span class="inc-go mono">▶ Run Scan</span>
            </button>
            <button type="button" class="intel-replay-btn mono" data-jump-intel="aria">↺ ARIA</button>
          </div>`;
      }
      if (!scanState.active) setIntelStream(`[SENTINEL 7.2c] Locked ${f.sym} ${f.tf} · Spread/Stop ${f.spreadPct} (<5% cap) · Shadowing ${f.shadow}`);
    }
  }

  function runDiagnosticScan() {
    if (scanState.active) {
      stopDiagnosticScan(false);
      return;
    }
    const btn = $('#runDiagScanBtn');
    if (motionPaused) {
      setIntelStream('[DIAGNOSTIC] Complete — Sentinel 4/4 healthy · ARIA 10 gates audited · Oracle 4-TF shield verified');
      toast('Diagnostic scan complete');
      return;
    }
    scanTimers.forEach((id) => clearTimeout(id));
    scanTimers = [];
    scanState = { active: true, phase: 'sentinel', start: performance.now(), returnMode: intelMode };
    if (btn) {
      btn.classList.add('is-scanning');
      btn.innerHTML = '<span class="mono">■</span><span>Stop Scan</span>';
    }

    // Stage 1 (0.0s – 3.4s): SENTINEL
    selS = 0;
    switchIntelMode('sentinel', true);
    setScanProgress(12);
    setIntelStream(`[${utcStamp()} · STEP 1/3 · SENTINEL] Watching closed candles 24/7 (NAS100 15m, Gold, BTC) · 15m FX skipped (17% spread cost)`);

    scanTimers.push(setTimeout(() => {
      if (!scanState.active) return;
      selS = 2; // XAU/USD 1h
      renderIntel();
      setScanProgress(28);
      setIntelStream(`[${utcStamp()} · STEP 1/3 · SENTINEL] Locked XAU/USD 1h — Spread/Stop 1.4% (<5.0% cap) · Shadowing atr2 / chan10`);
    }, 1700));

    // Stage 2 (3.4s – 7.0s): ARIA (walks 10 real gates calmly at ~340ms/gate)
    scanTimers.push(setTimeout(() => {
      if (!scanState.active) return;
      scanState.phase = 'aria';
      switchIntelMode('aria', true);
      setScanProgress(44);
      setIntelStream(`[${utcStamp()} · STEP 2/3 · ARIA] Auditing 10 real gates + 14 Iron Laws one by one → ${snapMode === 'aligned' ? '8/10 MATCHED (2 unmet shown openly)' : '5/10 WAITING'}`);
    }, 3400));

    scanTimers.push(setTimeout(() => { if (scanState.active) setScanProgress(60); }, 5200));

    // Stage 3 (7.0s – 10.6s): ORACLE (zooms 4H -> 1H -> 15M -> 5M at 850ms/TF)
    scanTimers.push(setTimeout(() => {
      if (!scanState.active) return;
      scanState.phase = 'oracle';
      selectedOracleLayer = 0;
      switchIntelMode('oracle', true);
      setScanProgress(72);
      setIntelStream(`[${utcStamp()} · STEP 3/3 · ORACLE 4H] Checking macro 2×2 swings & context invalidation — zero ARIA input`);
    }, 7000));

    scanTimers.push(setTimeout(() => {
      if (!scanState.active) return;
      selectedOracleLayer = 1;
      renderIntel();
      setScanProgress(80);
      setIntelStream(`[${utcStamp()} · STEP 3/3 · ORACLE 1H] Mapping 0.35× ATR(14) multi-touch S/R density zone`);
    }, 7850));

    scanTimers.push(setTimeout(() => {
      if (!scanState.active) return;
      selectedOracleLayer = 2;
      renderIntel();
      setScanProgress(88);
      setIntelStream(`[${utcStamp()} · STEP 3/3 · ORACLE 15M] Pinning separate setup invalidation trigger (independent of 4H context)`);
    }, 8700));

    scanTimers.push(setTimeout(() => {
      if (!scanState.active) return;
      selectedOracleLayer = 3;
      diodePulse = 1;
      rxRejectFlash = 0.95;
      renderIntel();
      setScanProgress(96);
      setIntelStream(`[${utcStamp()} · STEP 3/3 · ORACLE 5M] Live forming candle synced · One-way TX verified · Reverse ARIA read blocked`);
    }, 9550));

    // Completion (10.6s) — stay calmly on Oracle (no jarring snap-back)
    scanTimers.push(setTimeout(() => {
      if (!scanState.active) return;
      scanTimers = [];
      scanState.active = false;
      scanState.phase = null;
      hoveredGate = -1;
      hoveredLayer = -1;
      setScanProgress(100);
      if (btn) {
        btn.classList.remove('is-scanning');
        btn.innerHTML = '<span class="pulse-dot"></span><span>▶ Run Live Scan</span>';
      }
      syncIntelTabCues();
      setIntelStream('[DIAGNOSTIC COMPLETE] All 3 engines verified — click any gate, timeframe, or market to inspect deeper');
      toast('All 3 engines verified');
      setTimeout(() => { if (!scanState.active) setScanProgress(0); }, 900);
    }, 10600));
  }

  function initIntelCoreCanvas() {
    const glCanvas = $('#intelGLCanvas');
    const canvas = $('#intelCoreCanvas');
    const wrap = $('#intelCanvasWrap');
    if (!canvas || !wrap) return;

    const glEngine = (typeof window.createIntelWebGLEngine === 'function' && glCanvas)
      ? window.createIntelWebGLEngine(glCanvas)
      : null;

    const PAL = {
      violet:  { core: '#F5F3FF', mid: '#A78BFA', glow: [139, 92, 246],  ring: 'rgba(196, 181, 253, 0.78)', line: '#A78BFA' },
      emerald: { core: '#ECFDF5', mid: '#10D998', glow: [16, 217, 152],  ring: 'rgba(110, 231, 183, 0.80)', line: '#10D998' },
      cyan:    { core: '#F0F9FF', mid: '#38BDF8', glow: [56, 189, 248],  ring: 'rgba(125, 211, 252, 0.78)', line: '#38BDF8' },
      amber:   { core: '#FFFBEB', mid: '#F5B742', glow: [245, 183, 66],  ring: 'rgba(252, 211, 77, 0.80)',  line: '#F5B742' },
      coral:   { core: '#FFF1F2', mid: '#F43F5E', glow: [244, 63, 94],   ring: 'rgba(253, 164, 175, 0.75)', line: '#F43F5E' },
    };

    const project = (x, y, z, w, h, yaw, pitch, modeIdx) => {
      if (glEngine) return glEngine.project(x, y, z, w, h, yaw, pitch, modeIdx);
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const x1 = x * cy - z * sy;
      const z1 = x * sy + z * cy;
      const y2 = y * cp - z1 * sp;
      const z2 = y * sp + z1 * cp;
      const sc = (Math.min(w, h) * 1.18) / Math.max(1.2, 4.45 + z2);
      return { x: w * 0.5 + x1 * sc, y: h * 0.51 + y2 * sc, z: z2, s: sc / ((Math.min(w, h) * 1.18) / 4.45) };
    };

    const modeIndex = () => (intelMode === 'aria' ? 0 : intelMode === 'oracle' ? 1 : 2);

    // Camera state with smooth spring damping & globe slew
    let t = 0;
    let yaw = -0.10, pitch = 0.24;
    let hoverYaw = 0, hoverPitch = 0;
    let dragYaw = 0, dragPitch = 0;
    let sentinelGoalYaw = 0.0;
    let dragging = false, movedDist = 0, startX = 0, startY = 0, baseDragYaw = 0, baseDragPitch = 0;
    let hoveredOrb = -1;

    // 4 elevated Sentinel orbital satellite beacons (lon/lat on outer shell R=1.46)
    const SENTINEL_BEACONS = [
      { lon: -0.78, lat: -0.44, pal: PAL.violet,  label: 'NAS100 15m', sub: '7.2c Watch · Block Armed', anchor: 'tl' },
      { lon:  0.86, lat: -0.34, pal: PAL.emerald, label: 'XAU/USD 15m', sub: '1R Trail · Armed', anchor: 'tr' },
      { lon: -1.68, lat:  0.42, pal: PAL.amber,   label: 'XAU/USD 1h',  sub: 'Wave-5 Clear · Cohort', anchor: 'bl' },
      { lon:  1.42, lat:  0.46, pal: PAL.cyan,    label: 'BTC/USD 1h',  sub: '24/7 Closed Candle', anchor: 'br' },
    ];

    function beaconXYZ(b, radius) {
      const rLat = Math.cos(b.lat) * radius;
      return [Math.cos(b.lon) * rLat, Math.sin(b.lat) * radius, Math.sin(b.lon) * rLat];
    }

    function drawPlanetaryOrb(ctx, p, radiusBase, pal, focused, time, idx, dualRings = true) {
      const r = radiusBase * p.s * (focused ? 1.18 : 1.0);
      const breathe = 1 + Math.sin(time * 2.0 + idx * 1.4) * 0.05;

      ctx.save();
      ctx.translate(p.x, p.y);

      // Multi-stop additive optical halo bloom
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const bloom = ctx.createRadialGradient(0, 0, r * 0.15, 0, 0, r * 3.3 * breathe);
      bloom.addColorStop(0, `rgba(${pal.glow[0]},${pal.glow[1]},${pal.glow[2]},${focused ? 0.56 : 0.36})`);
      bloom.addColorStop(0.36, `rgba(${pal.glow[0]},${pal.glow[1]},${pal.glow[2]},${focused ? 0.22 : 0.12})`);
      bloom.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bloom;
      ctx.beginPath();
      ctx.arc(0, 0, r * 3.3 * breathe, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Tilted concentric Saturn rings with orbiting pearl moons
      const ringSpecs = dualRings
        ? [
            { ang: -0.42 + idx * 0.18, rx: r * 2.05, ry: r * 0.62, lw: focused ? 1.45 : 1.05, spd: 0.92 },
            { ang:  0.64 - idx * 0.14, rx: r * 1.56, ry: r * 0.44, lw: 0.85, spd: -1.25 },
          ]
        : [
            { ang: -0.32 + idx * 0.2, rx: r * 1.85, ry: r * 0.54, lw: 1.1, spd: 1.1 },
          ];
      ringSpecs.forEach((rg, ri) => {
        ctx.save();
        ctx.rotate(rg.ang);
        ctx.strokeStyle = pal.ring;
        ctx.globalAlpha = focused ? 0.94 : (ri === 0 ? 0.68 : 0.44);
        ctx.lineWidth = rg.lw;
        ctx.beginPath();
        ctx.ellipse(0, 0, rg.rx, rg.ry, 0, 0, Math.PI * 2);
        ctx.stroke();

        const theta = time * rg.spd + idx * 1.9 + ri * 2.2;
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(Math.cos(theta) * rg.rx, Math.sin(theta) * rg.ry, focused ? 2.2 : 1.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      // Glossy Fresnel planetary glass core
      const sphere = ctx.createRadialGradient(-r * 0.30, -r * 0.30, r * 0.08, 0, 0, r * 0.84);
      sphere.addColorStop(0, '#FFFFFF');
      sphere.addColorStop(0.28, pal.core);
      sphere.addColorStop(0.62, pal.mid);
      sphere.addColorStop(1, `rgba(${pal.glow[0]},${pal.glow[1]},${pal.glow[2]},0.22)`);
      ctx.fillStyle = sphere;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    function drawCornerCallout(ctx, slot, targetP, pal, tag, title, focused, compact) {
      const anchorY = slot.isTop ? slot.y + 10 : slot.y - 30;
      const grad = ctx.createLinearGradient(slot.x, anchorY, targetP.x, targetP.y);
      grad.addColorStop(0, `rgba(${pal.glow[0]},${pal.glow[1]},${pal.glow[2]},${focused ? 0.90 : 0.45})`);
      grad.addColorStop(1, `rgba(${pal.glow[0]},${pal.glow[1]},${pal.glow[2]},${focused ? 0.95 : 0.56})`);

      ctx.save();
      ctx.strokeStyle = grad;
      ctx.lineWidth = focused ? 1.25 : 0.9;
      ctx.beginPath();
      ctx.moveTo(slot.x, anchorY);
      ctx.lineTo(targetP.x, targetP.y);
      ctx.stroke();

      ctx.fillStyle = focused ? '#FFFFFF' : pal.line;
      ctx.beginPath();
      ctx.arc(slot.x, anchorY, focused ? 2.8 : 2.0, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = 'center';
      ctx.font = `500 ${compact ? 8.2 : 9.5}px "IBM Plex Mono", ui-monospace, monospace`;
      ctx.fillStyle = focused ? pal.core : 'rgba(166, 180, 200, 0.80)';
      ctx.fillText(tag, slot.x, slot.isTop ? slot.y - 14 : slot.y - 12);

      ctx.font = `600 ${compact ? 11.2 : 13.5}px "IBM Plex Sans", system-ui, sans-serif`;
      ctx.fillStyle = focused ? '#FFFFFF' : 'rgba(241, 245, 249, 0.94)';
      ctx.fillText(title, slot.x, slot.isTop ? slot.y + 2 : slot.y + 4);
      ctx.restore();
    }

    function cornerSlots(w, h, compact) {
      const topY = compact ? 34 : 40;
      const botY = h - (compact ? 22 : 26);
      const lx = compact ? w * 0.25 : w * 0.26;
      const rx = compact ? w * 0.75 : w * 0.74;
      return {
        tl: { x: lx, y: topY, isTop: true },
        tr: { x: rx, y: topY, isTop: true },
        bl: { x: lx, y: botY, isTop: false },
        br: { x: rx, y: botY, isTop: false },
      };
    }

    /* ── Bespoke Overlay 0: ARIA 10-Gate Tokamak Singularity ── */
    function drawAriaOverlay(ctx, w, h, curYaw, curPitch, now) {
      const aligned = snapMode === 'aligned';
      const gates = aligned ? ARIA_GATES_ALIGNED : ARIA_GATES_MIXED;
      const compact = w < 540;
      const scanGate = (scanState.active && scanState.phase === 'aria')
        ? Math.min(9, Math.max(0, Math.floor((now - scanState.start - 3400) / 340)))
        : -1;
      const activeGate = scanGate >= 0 ? scanGate : (hoveredGate >= 0 ? hoveredGate : autoFocusGate);

      const coreP = project(0, 0, 0, w, h, curYaw, curPitch, 0);
      const corePal = aligned ? PAL.emerald : PAL.amber;

      // 10 helical gate satellites around the magnetic torus
      const satPts = gates.map((g, i) => {
        const ang = (i / 10) * Math.PI * 2 + t * 0.24;
        const rad = 1.24 + (i % 2) * 0.16;
        const y = Math.sin(ang * 3.0) * 0.38;
        const p = project(Math.cos(ang) * rad, y, Math.sin(ang) * rad, w, h, curYaw, curPitch, 0);
        return { g, i, p };
      });

      // Firing energy filaments from passed gates into the central singularity
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      satPts.forEach(({ g, i, p }) => {
        const isAct = i === activeGate;
        const col = g.ok ? (isAct ? '110,255,210' : '16,217,152') : '245,183,66';
        ctx.strokeStyle = `rgba(${col},${isAct ? 0.85 : (g.ok ? 0.30 : 0.14)})`;
        ctx.lineWidth = isAct ? 1.65 : (g.ok ? 0.85 : 0.65);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        const mx = (p.x + coreP.x) * 0.5 + (p.y - coreP.y) * 0.12;
        const my = (p.y + coreP.y) * 0.5 - (p.x - coreP.x) * 0.12;
        ctx.quadraticCurveTo(mx, my, coreP.x, coreP.y);
        ctx.stroke();

        if (g.ok || isAct) {
          const u = (t * (0.45 + i * 0.04) + i * 0.19) % 1;
          const iu = 1 - u;
          const bx = iu * iu * p.x + 2 * iu * u * mx + u * u * coreP.x;
          const by = iu * iu * p.y + 2 * iu * u * my + u * u * coreP.y;
          ctx.fillStyle = `rgba(255,255,255,${isAct ? 0.95 : 0.65})`;
          ctx.beginPath();
          ctx.arc(bx, by, isAct ? 2.4 : 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      ctx.restore();

      // Central radiant plasma singularity orb + crisp score etched cleanly
      drawPlanetaryOrb(ctx, coreP, compact ? 22 : 28, corePal, true, t, 0, true);
      ctx.save();
      ctx.textAlign = 'center';
      ctx.font = `700 ${compact ? 11 : 12}px "IBM Plex Mono", ui-monospace, monospace`;
      ctx.fillStyle = '#03100B';
      ctx.fillText(aligned ? '8/10' : '5/10', coreP.x, coreP.y + 4);
      ctx.font = `500 ${compact ? 8.5 : 9.5}px "IBM Plex Mono", ui-monospace, monospace`;
      ctx.fillStyle = aligned ? 'rgba(110, 231, 183, 0.9)' : 'rgba(252, 211, 77, 0.9)';
      ctx.fillText(aligned ? 'MATCHED · 14 IRON LAWS' : 'WAITING · HOLD REGIME', coreP.x, h - 22);
      ctx.restore();

      // Gate satellite nodes + dynamic hairline callout for active gate
      satPts.forEach(({ g, i, p }) => {
        const isAct = i === activeGate;
        const pal = g.ok ? PAL.emerald : PAL.amber;
        const sr = (isAct ? 6.4 : 4.2) * p.s;
        ctx.save();
        ctx.fillStyle = isAct ? '#FFFFFF' : pal.mid;
        ctx.beginPath();
        ctx.arc(p.x, p.y, sr, 0, Math.PI * 2);
        ctx.fill();
        if (isAct) {
          ctx.strokeStyle = pal.ring;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(p.x, p.y, sr + 5.5, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
        intelHits.push({ type: 'gate', idx: i, x: p.x, y: p.y, r: 18 });
      });

      const active = satPts[activeGate] || satPts[0];
      if (active) {
        const slots = cornerSlots(w, h, compact);
        const slot = active.p.x < w * 0.5 ? slots.tl : slots.tr;
        drawCornerCallout(
          ctx, slot, active.p, active.g.ok ? PAL.emerald : PAL.amber,
          `GATE ${String(active.i + 1).padStart(2, '0')} · ${active.g.ok ? 'PASS' : 'UNMET'}`,
          `${active.g.name} — ${active.g.val}`,
          true, compact
        );
      }
      // Subtle lower-left engine stamp
      ctx.save();
      ctx.font = `500 ${compact ? 8 : 9}px "IBM Plex Mono", ui-monospace, monospace`;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.textAlign = 'left';
      ctx.fillText('3D TOROIDAL FLUX CONTAINMENT', compact ? 14 : 20, h - 22);
      ctx.restore();
    }

    /* ── Bespoke Overlay 1: ORACLE — Basira-Caliber 4-TF Manifold ── */
    function drawOracleOverlay(ctx, w, h, curYaw, curPitch, now) {
      const aligned = snapMode === 'aligned';
      const layers = ORACLE_DATA[snapMode].layers;
      const compact = w < 540;
      const oPos = glEngine ? glEngine.oracleOrbs : [
        { pos: [-0.88, -0.34, 0.24] },
        { pos: [0.86, -0.26, -0.24] },
        { pos: [-0.66, 0.42, -0.26] },
        { pos: [0.68, 0.36, 0.30] },
      ];
      const configs = [
        { pal: PAL.violet,  tag: '4H CONTEXT · 2×2 SWINGS', title: `${layers[0].status} · 1.08120`, anchor: 'tl', layerIdx: 0, sz: compact ? 13 : 18 },
        { pal: PAL.cyan,    tag: '1H ACTIVE STRUCTURE',     title: `${layers[1].status} · 0.35× ATR`, anchor: 'tr', layerIdx: 1, sz: compact ? 12 : 16 },
        { pal: PAL.amber,   tag: '5M TIMING REFINEMENT',    title: `${layers[3].status} · Closed Bar`, anchor: 'bl', layerIdx: 3, sz: compact ? 11.5 : 15 },
        { pal: aligned ? PAL.emerald : PAL.amber, tag: '15M SETUP · ONE-WAY', title: aligned ? 'READY · Inval 1.08640' : 'HOLD · Inside Range', anchor: 'br', layerIdx: 2, sz: compact ? 12.5 : 17 },
      ];

      // Traveling pearlescent pulse beads along the WebGL2 braided cathedral loops
      if (glEngine && glEngine.oracleArcDefs) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        glEngine.oracleArcDefs.forEach((arc, ai) => {
          const u = (t * arc.speed + arc.phase) % 1;
          const iu = 1 - u;
          const wx = iu * iu * arc.a[0] + 2 * iu * u * arc.c[0] + u * u * arc.b[0];
          const wy = iu * iu * arc.a[1] + 2 * iu * u * arc.c[1] + u * u * arc.b[1];
          const wz = iu * iu * arc.a[2] + 2 * iu * u * arc.c[2] + u * u * arc.b[2];
          const sp = project(wx, wy, wz, w, h, curYaw, curPitch, 1);
          const pr = (ai % 2 === 0 ? 5.2 : 3.8) * sp.s;
          const g = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, pr);
          g.addColorStop(0, 'rgba(255,255,255,0.95)');
          g.addColorStop(0.42, `rgba(${Math.round(arc.col[0]*255)},${Math.round(arc.col[1]*255)},${Math.round(arc.col[2]*255)},0.62)`);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, pr, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
      }

      const activeOrbIdx = hoveredOrb >= 0 ? hoveredOrb
        : (hoveredLayer >= 0 ? [0, 1, 3, 2][hoveredLayer]
        : (scanState.active ? Math.floor((now - scanState.start) / 900) % 4 : [0, 1, 3, 2][selectedOracleLayer]));

      const projOrbs = oPos.map((o) => project(o.pos[0], o.pos[1], o.pos[2], w, h, curYaw, curPitch, 1));
      const order = projOrbs.map((_, i) => i).sort((a, b) => projOrbs[b].z - projOrbs[a].z);
      order.forEach((i) => {
        drawPlanetaryOrb(ctx, projOrbs[i], configs[i].sz, configs[i].pal, activeOrbIdx === i, t, i, true);
        intelHits.push({ type: 'olayer', idx: configs[i].layerIdx, orbIdx: i, x: projOrbs[i].x, y: projOrbs[i].y, r: 30 });
      });

      const slots = cornerSlots(w, h, compact);
      configs.forEach((cfg, i) => {
        drawCornerCallout(ctx, slots[cfg.anchor], projOrbs[i], cfg.pal, cfg.tag, cfg.title, activeOrbIdx === i, compact);
      });
    }

    /* ── Bespoke Overlay 2: SENTINEL — 3D Orbital Celestial Globe ── */
    function drawSentinelOverlay(ctx, w, h, curYaw, curPitch) {
      const compact = w < 540;
      const slots = cornerSlots(w, h, compact);
      const R_SURF = 1.08;
      const R_ORBIT = 1.48;

      const projBeacons = SENTINEL_BEACONS.map((b, i) => {
        const sPos = beaconXYZ(b, R_SURF);
        const oPos = beaconXYZ(b, R_ORBIT);
        return {
          b, i,
          surf: project(sPos[0], sPos[1], sPos[2], w, h, curYaw, curPitch, 2),
          orb: project(oPos[0], oPos[1], oPos[2], w, h, curYaw, curPitch, 2),
        };
      });

      // Vertical nadir tethers + high-altitude geodesic telemetry arcs
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      projBeacons.forEach(({ b, i, surf, orb }) => {
        const isSel = i === selS || i === hoveredOrb;
        ctx.strokeStyle = `rgba(${b.pal.glow[0]},${b.pal.glow[1]},${b.pal.glow[2]},${isSel ? 0.72 : 0.34})`;
        ctx.lineWidth = isSel ? 1.4 : 0.9;
        ctx.beginPath();
        ctx.moveTo(surf.x, surf.y);
        ctx.lineTo(orb.x, orb.y);
        ctx.stroke();

        // Surface footprint ping
        ctx.fillStyle = b.pal.mid;
        ctx.beginPath();
        ctx.arc(surf.x, surf.y, (isSel ? 3.8 : 2.6) * surf.s, 0, Math.PI * 2);
        ctx.fill();
      });

      // Geodesic relay arc from active beacon to siblings
      const hub = projBeacons[selS] || projBeacons[0];
      projBeacons.forEach(({ b, i, orb }) => {
        if (i === selS) return;
        const mx = (hub.orb.x + orb.x) * 0.5;
        const my = (hub.orb.y + orb.y) * 0.5 - 38;
        ctx.strokeStyle = `rgba(${b.pal.glow[0]},${b.pal.glow[1]},${b.pal.glow[2]},0.28)`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(hub.orb.x, hub.orb.y);
        ctx.quadraticCurveTo(mx, my, orb.x, orb.y);
        ctx.stroke();
      });
      ctx.restore();

      // Depth-sorted elevated satellite beacons
      const order = projBeacons.map((_, i) => i).sort((a, b) => projBeacons[b].orb.z - projBeacons[a].orb.z);
      order.forEach((i) => {
        const { b, orb } = projBeacons[i];
        const isSel = i === selS || i === hoveredOrb;
        drawPlanetaryOrb(ctx, orb, compact ? 10 : 12.5, b.pal, isSel, t, i, false);
        intelHits.push({ type: 'sentinel', idx: i, orbIdx: i, x: orb.x, y: orb.y, r: 28 });
      });

      projBeacons.forEach(({ b, i, orb }) => {
        const isSel = i === selS || i === hoveredOrb;
        drawCornerCallout(ctx, slots[b.anchor], orb, b.pal, `${b.label.toUpperCase()} · ${SENTINEL_FOCUS[i].spreadPct} SPREAD`, b.sub, isSel, compact);
      });

      // Excluded 15m FX slice badge on crimson meridian
      const ex = beaconXYZ({ lon: 1.95, lat: -0.15 }, 1.12);
      const exP = project(ex[0], ex[1], ex[2], w, h, curYaw, curPitch, 2);
      if (exP.z > -0.35) {
        ctx.save();
        ctx.font = `600 8.5px "IBM Plex Mono", ui-monospace, monospace`;
        ctx.fillStyle = 'rgba(253, 164, 175, 0.85)';
        ctx.textAlign = 'center';
        ctx.fillText('15m FX EXCLUDED (~17% COST)', exP.x, exP.y);
        ctx.restore();
      }
    }

    function renderFrame(now) {
      const w = wrap.clientWidth || 840;
      const h = wrap.clientHeight || 540;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const mIdx = modeIndex();

      if (glEngine) {
        glEngine.resize(w, h, dpr);
      }
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      // Per-engine camera presets & gentle idle rotation
      const targetPreset = mIdx === 0
        ? { y: (motionPaused ? 0 : t * 0.08), p: 0.34 }
        : mIdx === 1
          ? { y: -0.06 + (motionPaused ? 0 : Math.sin(t * 0.24) * 0.14), p: 0.12 + (motionPaused ? 0 : Math.cos(t * 0.18) * 0.04) }
          : { y: sentinelGoalYaw + (motionPaused ? 0 : t * 0.10), p: 0.22 };

      const ty = targetPreset.y + hoverYaw + dragYaw;
      const tp = targetPreset.p + hoverPitch + dragPitch;
      yaw += (ty - yaw) * 0.07;
      pitch += (tp - pitch) * 0.07;

      if (glEngine) {
        glEngine.render({
          modeIdx: mIdx,
          aligned: snapMode === 'aligned',
          time: t,
          yaw,
          pitch,
        });
      }

      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      intelHits = [];
      if (mIdx === 0) drawAriaOverlay(ctx, w, h, yaw, pitch, now);
      else if (mIdx === 1) drawOracleOverlay(ctx, w, h, yaw, pitch, now);
      else drawSentinelOverlay(ctx, w, h, yaw, pitch);
    }

    function loop(now) {
      if (!motionPaused && !document.hidden) {
        t += 0.016;
        diodePulse = Math.max(0, diodePulse - 0.022);
        rxRejectFlash = Math.max(0, rxRejectFlash - 0.018);
      }
      renderFrame(now);
      requestAnimationFrame(loop);
    }

    function hitTest(clientX, clientY) {
      const r = canvas.getBoundingClientRect();
      const x = clientX - r.left, y = clientY - r.top;
      for (let i = intelHits.length - 1; i >= 0; i--) {
        const h = intelHits[i];
        if (Math.hypot(x - h.x, y - h.y) <= h.r) return h;
      }
      return null;
    }

    // Autonomous live intelligence pulse & cycling telemetry log
    setInterval(() => {
      if (motionPaused || document.hidden || scanState.active) return;
      evalCycle += 1;
      autoFocusGate = (autoFocusGate + 1) % 10;
      if (hoveredGate >= 0 || hoveredLayer >= 0 || hoveredOrb >= 0) return;

      liveStreamIdx = (liveStreamIdx + 1) % 3;
      const ts = utcStamp();
      if (intelMode === 'aria') {
        const g = (snapMode === 'aligned' ? ARIA_GATES_ALIGNED : ARIA_GATES_MIXED)[autoFocusGate];
        setIntelStream(`[${ts} · ARIA #${evalCycle}] Auditing Gate ${String(autoFocusGate + 1).padStart(2, '0')} (${g.name}): ${g.ok ? 'PASS' : 'UNMET'} · ${g.val}`);
      } else if (intelMode === 'oracle') {
        const msgs = [
          `[${ts} · ORACLE 4-TF] Top-down phase lock ${snapMode === 'aligned' ? '0.94' : '0.41'} · confirmed 2×2 swings refreshed (120 bars)`,
          `[${ts} · ORACLE S/R] Touch-density cluster within 0.35× ATR(14) · separate setup vs. context invalidation active`,
          `[${ts} · ISOLATION] One-way diode integrity check OK · ARIA reverse read blocked (RX: 0 bytes)`,
        ];
        setIntelStream(msgs[liveStreamIdx]);
      } else {
        const f = SENTINEL_FOCUS[selS] || SENTINEL_FOCUS[0];
        const msgs = [
          `[${ts} · SENTINEL 7.2c] ${f.sym} ${f.tf} closed-candle check OK · next 15m bar in ${barCountdown(900)}`,
          `[${ts} · SENTINEL 7.3] Challenger shadow (${f.shadow}) · Spread/Stop ${f.spreadPct} (<5.0% cap)`,
          `[${ts} · COST GUARD] 15m FX slice excluded (~17% spread-to-stop cost in 1-yr replay)`,
        ];
        setIntelStream(msgs[liveStreamIdx]);
      }
    }, 2600);

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true;
      movedDist = 0;
      startX = e.clientX; startY = e.clientY;
      baseDragYaw = dragYaw; baseDragPitch = dragPitch;
      canvas.classList.add('is-grabbing');
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    });

    canvas.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect();
      if (dragging) {
        const dx = e.clientX - startX, dy = e.clientY - startY;
        movedDist = Math.hypot(dx, dy);
        dragYaw = Math.max(-1.2, Math.min(1.2, baseDragYaw + dx * 0.0055));
        dragPitch = Math.max(-0.55, Math.min(0.55, baseDragPitch + dy * 0.0040));
        return;
      }
      if (!motionPaused) {
        hoverYaw = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 0.22;
        hoverPitch = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 0.14;
      }
      const hit = hitTest(e.clientX, e.clientY);
      if (!hit) {
        if (hoveredOrb !== -1 || hoveredGate !== -1 || hoveredLayer !== -1) {
          hoveredOrb = -1; hoveredGate = -1; hoveredLayer = -1;
          $$('.gate-row.is-hovered, .oracle-layer.is-hovered').forEach((el) => el.classList.remove('is-hovered'));
        }
        canvas.style.cursor = 'grab';
        return;
      }
      canvas.style.cursor = 'pointer';
      hoveredOrb = typeof hit.orbIdx === 'number' ? hit.orbIdx : -1;
      if (hit.type === 'gate' && hoveredGate !== hit.idx) {
        hoveredGate = hit.idx;
        const g = (snapMode === 'aligned' ? ARIA_GATES_ALIGNED : ARIA_GATES_MIXED)[hit.idx];
        $$('.gate-row').forEach((el) => el.classList.toggle('is-hovered', Number(el.dataset.gate) === hit.idx));
        if (g) setIntelStream(`[GATE ${String(hit.idx + 1).padStart(2, '0')} · ${g.name}] ${g.ok ? 'PASS' : 'UNMET'} · ${g.val} — ${g.law}`);
      } else if (hit.type === 'olayer' && hoveredLayer !== hit.idx) {
        hoveredLayer = hit.idx;
        const l = ORACLE_DATA[snapMode].layers[hit.idx];
        $$('.oracle-layer').forEach((el) => el.classList.toggle('is-hovered', Number(el.dataset.olayer) === hit.idx));
        if (l) setIntelStream(`[ORACLE ${l.tf} · ${l.role}] ${l.status} — ${l.desc}`);
      } else if (hit.type === 'sentinel') {
        const f = SENTINEL_FOCUS[hit.idx];
        if (f) setIntelStream(`[SENTINEL · ${f.sym} ${f.tf}] ${f.note}`);
      }
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      canvas.classList.remove('is-grabbing');
      dragYaw = 0; dragPitch = 0;
    };
    canvas.addEventListener('pointerup', (e) => {
      const wasClick = movedDist < 6;
      endDrag();
      if (!wasClick) return;
      const hit = hitTest(e.clientX, e.clientY);
      if (!hit) return;
      if (hit.type === 'sentinel') {
        selS = hit.idx;
        sentinelGoalYaw = -SENTINEL_BEACONS[hit.idx].lon * 0.45;
        renderIntel();
      } else if (hit.type === 'gate') {
        hoveredGate = hit.idx;
      } else if (hit.type === 'olayer') {
        if (scanState.active) stopDiagnosticScan(true);
        selectedOracleLayer = hit.idx;
        hoveredLayer = hit.idx;
        renderIntel();
      }
    });
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', () => {
      hoverYaw = 0; hoverPitch = 0;
      hoveredOrb = -1; hoveredGate = -1; hoveredLayer = -1;
      $$('.gate-row.is-hovered, .oracle-layer.is-hovered').forEach((el) => el.classList.remove('is-hovered'));
    });

    requestAnimationFrame(loop);
  }

  /* ── Draggable Candlestick Risk Lab ──────────────────── */
  const pl = { dir: 'long', lots: 0.48, entry: 1.08840, sl: 1.08640, tp: 1.09240, dragging: null };
  const P_LO = 1.08460, P_HI = 1.09380;

  function updatePlanner() {
    const units = Math.round(pl.lots * 100000);
    const pipVal = units * 0.0001;
    const slPips = Math.max(0.5, Math.abs(pl.entry - pl.sl) / 0.0001);
    const tpPips = Math.max(0.5, Math.abs(pl.tp - pl.entry) / 0.0001);
    const comm = pl.lots * 7.0;
    const loss = slPips * pipVal + comm;
    const profit = tpPips * pipVal - comm;
    const rr = profit / Math.max(0.01, loss);
    const notional = units * pl.entry;

    $('#plLots').value = pl.lots.toFixed(2);
    $('#plEntry').value = pl.entry.toFixed(5);
    $('#plSL').value = pl.sl.toFixed(5);
    $('#plTP').value = pl.tp.toFixed(5);
    $('#plUnits').textContent = `${units.toLocaleString('en-US')} EUR units`;
    $('#plLossVal').textContent = `−$${loss.toFixed(2)}`;
    $('#plSlPips').textContent = `${slPips.toFixed(1)} pips from entry`;
    $('#plProfitVal').textContent = `+$${Math.max(0, profit).toFixed(2)}`;
    $('#plTpPips').textContent = `${tpPips.toFixed(1)} pips from entry`;
    $('#plRRVal').textContent = `${Math.max(0, rr).toFixed(2)} : 1`;
    $('#plFeeNote').textContent = `$${comm.toFixed(2)} assumed commission · Notional $${notional.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    drawPlanner();
  }

  function geom() {
    const canvas = $('#plannerCanvas'), wrap = $('#plannerWrap');
    const w = wrap.clientWidth || 720, h = Math.max(390, wrap.clientHeight || 420);
    const padL = 16, padR = 132, padT = 22, padB = 30;
    const pw = w - padL - padR, ph = h - padT - padB;
    return { canvas, w, h, padL, padR, padT, padB, pw, ph, yOf: (p) => padT + ((P_HI - p) / (P_HI - P_LO)) * (ph - 18), pOf: (y) => P_HI - ((y - padT) / (ph - 18)) * (P_HI - P_LO) };
  }

  function drawPlanner() {
    const { canvas, w, h, padL, padR, padT, padB, pw, ph, yOf } = geom();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const handleYs = [yOf(pl.tp), yOf(pl.entry), yOf(pl.sl)];
    ctx.font = '10.5px "IBM Plex Mono", monospace';
    ctx.strokeStyle = 'rgba(148,163,184,0.06)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 6; i++) {
      const y = Math.round(padT + ((ph - 18) / 6) * i) + 0.5, pv = P_HI - ((P_HI - P_LO) / 6) * i;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      if (handleYs.every((hy) => Math.abs(hy - y) > 16)) { ctx.fillStyle = '#7A8BA3'; ctx.fillText(pv.toFixed(5), w - padR + 8, y + 4); }
    }

    // Subtle vertical time grid & labels
    const times = ['08:00', '10:00', '12:00', '14:00'];
    times.forEach((lbl, idx) => {
      const x = Math.round(padL + (pw * 0.68 / 4) * idx + 24) + 0.5;
      ctx.strokeStyle = 'rgba(148,163,184,0.05)';
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, h - padB); ctx.stroke();
      ctx.fillStyle = '#64748B';
      ctx.fillText(lbl, x - 16, h - 10);
    });

    // Position Reward / Risk projection zones
    ctx.fillStyle = 'rgba(16,217,152,0.09)';
    ctx.fillRect(padL + pw * 0.58, Math.min(yOf(pl.tp), yOf(pl.entry)), pw * 0.42, Math.abs(yOf(pl.entry) - yOf(pl.tp)));
    ctx.fillStyle = 'rgba(244,63,94,0.09)';
    ctx.fillRect(padL + pw * 0.58, Math.min(yOf(pl.sl), yOf(pl.entry)), pw * 0.42, Math.abs(yOf(pl.entry) - yOf(pl.sl)));

    const step = (pw * 0.68) / BASE_CANDLES.length;
    const bw = Math.max(4, Math.min(8, step * 0.68));
    const maxV = Math.max(...BASE_CANDLES.map((c) => c.vol || 1));

    // Demand zone band anchored at sweep displacement (bars 12..14)
    const dLow = yOf(BASE_CANDLES[12].o), dHigh = yOf(BASE_CANDLES[13].c);
    ctx.fillStyle = 'rgba(16,217,152,0.055)';
    ctx.fillRect(padL + 12 * step, Math.min(dHigh, dLow), pw * 0.52, Math.max(8, Math.abs(dLow - dHigh)));
    ctx.fillStyle = 'rgba(16,217,152,0.72)';
    ctx.font = '600 9px "IBM Plex Mono", monospace';
    ctx.fillText('DEMAND / FVG', padL + 15 * step + 4, Math.max(dHigh, dLow) + 12);

    // Subtle BOS dashed marker above early high
    const bosBar = BASE_CANDLES[19];
    const bosY = Math.round(yOf(bosBar.h)) + 0.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(56,189,248,0.45)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(padL + 18 * step, bosY); ctx.lineTo(padL + 31 * step, bosY); ctx.stroke();
    ctx.fillStyle = '#38BDF8';
    ctx.font = '600 9px "IBM Plex Mono", monospace';
    ctx.fillText('BOS', padL + 20 * step, bosY - 12);
    ctx.restore();

    // Volume histogram along bottom of chart pane
    BASE_CANDLES.forEach((c, i) => {
      const x = padL + i * step + step / 2;
      const vh = ((c.vol || 0.6) / maxV) * 44;
      ctx.fillStyle = c.c >= c.o ? 'rgba(16,217,152,0.16)' : 'rgba(244,63,94,0.16)';
      ctx.fillRect(Math.round(x - bw / 2) + 0.5, h - padB - vh, Math.max(2, Math.round(bw) - 1), vh);
    });

    // Dual EMA Ribbon fill (EMA 20 vs EMA 50)
    const closes = BASE_CANDLES.map((c) => c.c);
    const e20 = ema(closes, 10), e50 = ema(closes, 22);
    ctx.beginPath();
    e20.forEach((v, i) => { const x = padL + i * step + step / 2; if (i === 0) ctx.moveTo(x, yOf(v)); else ctx.lineTo(x, yOf(v)); });
    for (let i = e50.length - 1; i >= 0; i--) { const x = padL + i * step + step / 2; ctx.lineTo(x, yOf(e50[i])); }
    ctx.closePath();
    ctx.fillStyle = 'rgba(56,189,248,0.06)';
    ctx.fill();

    // Institutional Candlesticks
    BASE_CANDLES.forEach((c, i) => {
      const x = padL + i * step + step / 2;
      drawProCandle(ctx, x, bw, c.o, c.h, c.l, c.c, yOf, false, false);
    });

    const drawE = (arr, col) => { ctx.beginPath(); arr.forEach((v, i) => { const x = padL + i * step + step / 2; if (i === 0) ctx.moveTo(x, yOf(v)); else ctx.lineTo(x, yOf(v)); }); ctx.strokeStyle = col; ctx.lineWidth = 1.45; ctx.stroke(); };
    drawE(e20, '#38BDF8');
    drawE(e50, '#F5B742');

    const units = pl.lots * 100000, comm = pl.lots * 7;
    const tpUsd = Math.max(0, Math.abs(pl.tp - pl.entry) * units - comm);
    const slUsd = Math.abs(pl.entry - pl.sl) * units + comm;
    const tag = (price, col, text) => {
      const y = Math.round(yOf(price)) + 0.5;
      ctx.save(); ctx.setLineDash([5, 4]); ctx.strokeStyle = col; ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.restore();
      ctx.fillStyle = col; ctx.fillRect(w - padR, y - 12, padR - 4, 24);
      ctx.fillStyle = '#04070C'; ctx.font = '600 10px "IBM Plex Mono", monospace';
      ctx.fillText(text, w - padR + 7, y + 3);
    };
    tag(pl.tp, '#10D998', `TP +$${tpUsd.toFixed(2)}`);
    tag(pl.entry, '#38BDF8', `${pl.dir === 'long' ? 'BUY' : 'SELL'} ${pl.entry.toFixed(4)}`);
    tag(pl.sl, '#F43F5E', `SL −$${slUsd.toFixed(2)}`);
  }

  /* ── Real 10 Video Guides ────────────────────────────── */
  let vidFilter = 'all';
  function renderVideos() {
    const list = VIDEOS.filter((v) => vidFilter === 'all' || v.kind === vidFilter);
    $('#libCount').textContent = `Showing ${list.length} of ${VIDEOS.length}`;
    $('#videoGrid').innerHTML = list.map((v) => {
      const idx = VIDEOS.indexOf(v);
      return `<button type="button" class="vid-card spot-card" data-vid="${idx}"><div class="vid-poster"><img src="${v.poster}" alt="${v.title}" loading="lazy"><div class="vid-play" aria-hidden="true"><span>▶</span></div><span class="vid-dur mono">${v.dur}</span></div><div class="vid-body"><span class="vid-cat mono">${v.cat}</span><h3>${v.title}</h3><p>${v.desc}</p><span class="vid-go">Watch demonstration →</span></div></button>`;
    }).join('');
    $$('.vid-poster img').forEach((img) => img.addEventListener('error', () => { img.style.opacity = '0'; }));
  }

  function openVideoModal(idx) {
    const v = VIDEOS[idx]; if (!v) return;
    lastFocus = document.activeElement;
    $('#vmCategory').textContent = v.cat; $('#vmTitle').textContent = v.title;
    $('#vmDesc').textContent = v.desc; $('#vmDur').textContent = `${v.dur} demonstration`;
    const p = $('#vmPlayer');
    p.querySelectorAll('track').forEach((t) => t.remove());
    if (v.captions) {
      const tr = document.createElement('track');
      tr.kind = 'captions';
      tr.srclang = 'en';
      tr.label = 'English';
      tr.src = v.captions;
      tr.default = true;
      p.appendChild(tr);
    }
    p.poster = v.poster; p.src = v.mp4; p.load();
    $('#videoModal').hidden = false; setTimeout(() => $('#closeVideoModalBtn').focus(), 20);
  }
  function closeVideoModal() {
    const p = $('#vmPlayer');
    p.pause();
    p.querySelectorAll('track').forEach((t) => t.remove());
    p.removeAttribute('src');
    p.load();
    $('#videoModal').hidden = true; if (lastFocus) lastFocus.focus();
  }

  const openWorkflowModal = () => { lastFocus = document.activeElement; $('#workflowModal').hidden = false; setTimeout(() => $('#closeWorkflowBtn').focus(), 20); };
  const closeWorkflowModal = () => { $('#workflowModal').hidden = true; if (lastFocus) lastFocus.focus(); };
  const openEnrollModal = () => { lastFocus = document.activeElement; $('#enrollModal').hidden = false; setTimeout(() => $('#closeEnrollBtn').focus(), 20); };
  const closeEnrollModal = () => { $('#enrollModal').hidden = true; if (lastFocus) lastFocus.focus(); };

  function updateAccountLinks(user) {
    const desk = $('#account-link');
    const mob = $('#accountLinkMobile');
    if (user) {
      if (desk) { desk.textContent = 'My account'; desk.href = '/classroom#account'; }
      if (mob) { mob.textContent = 'My account'; mob.href = '/classroom#account'; }
    } else {
      if (desk) { desk.textContent = 'Sign in'; desk.href = '/classroom#login'; }
      if (mob) { mob.textContent = 'Sign in to Classroom'; mob.href = '/classroom#login'; }
    }
  }

  function hydrateSession() {
    fetch('/api/session', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        sessionState.user = data.user || null;
        if (data.policy && data.policy.version) sessionState.policyVersion = data.policy.version;
        if (typeof data.enrollmentOpen === 'boolean') sessionState.enrollmentOpen = data.enrollmentOpen;
        if (data.appUrl) sessionState.appUrl = data.appUrl;
        if (data.telegram && typeof data.telegram === 'object') {
          sessionState.telegram = data.telegram;
          ['community', 'updates', 'support'].forEach((k) => {
            const url = data.telegram[k];
            if (typeof url === 'string' && url.startsWith('https://')) {
              $$(`[data-tg="${k}"]`).forEach((a) => { a.href = url; });
            }
          });
        }
        updateAccountLinks(sessionState.user);
        const statusEl = $('#enrollStatus');
        const submitBtn = $('#enrollSubmitBtn');
        if (!sessionState.enrollmentOpen && submitBtn && statusEl) {
          submitBtn.disabled = true;
          statusEl.textContent = 'Applications are temporarily paused. Explore the guides or ask Alex for help.';
        }
      })
      .catch(() => {});
  }

  function tick() {
    if (motionPaused || document.hidden) return;
    TICKER.forEach((m) => {
      m.price = Math.max(m.step, m.price + (Math.random() - 0.495) * m.step);
      const chg = ((m.price - m.base) / m.base) * 100, up = chg >= 0;
      $$(`[data-tp="${m.code}"]`).forEach((el) => { el.textContent = m.price.toFixed(m.digits); });
      $$(`[data-tc="${m.code}"]`).forEach((el) => { el.textContent = `${up ? '↑ +' : '↓ '}${chg.toFixed(2)}%`; el.className = `mono ${up ? 'dir-up' : 'dir-down'}`; });
    });
    syncHeroLiveTickerPill();
  }

  /* ── Real Full Trade Journal Showcase ── */
  const JNL_VIEWS = {
    calendar: {
      src: `/v3/assets/workspace/journal_calendar.jpg?v=${V3_VER}`,
      badge: 'REAL APP · CALENDAR',
      alt: 'Real Pro Trader Journal — December 2026 P&L Calendar and daily review',
      cap: 'Monthly P&L calendar with $ / R toggle, equity curve, daily notes, and automatic rule-break tracking.',
    },
    stats: {
      src: `/v3/assets/workspace/journal_stats.jpg?v=${V3_VER}`,
      badge: 'REAL APP · STATS',
      alt: 'Real Pro Trader Journal — Stats, profit factor, running total, and ARIA breakdown',
      cap: 'Net P&L, win rate, profit factor, deepest dip, running total curve, and performance broken down by ARIA score.',
    },
    playbooks: {
      src: `/v3/assets/workspace/journal_playbooks.jpg?v=${V3_VER}`,
      badge: 'REAL APP · PLAYBOOKS',
      alt: 'Real Pro Trader Journal — Playbooks, starter templates, and Missed Trades tracker',
      cap: 'Structured setup playbooks (FVG Retest, BOS + Order Block, Liquidity Sweep) plus a Missed Trades hesitation log.',
    },
    habits: {
      src: `/v3/assets/workspace/journal_habits.jpg?v=${V3_VER}`,
      badge: 'REAL APP · HABITS & DNA',
      alt: 'Real Pro Trader Journal — Decision DNA 12-rule behavioral checks',
      cap: 'Decision DNA checks 12 costly habits across closed trades and prices their R and dollar cost once 20+ trades log.',
    },
    coach: {
      src: `/v3/assets/workspace/journal_coach.jpg?v=${V3_VER}`,
      badge: 'REAL APP · COACH',
      alt: 'Real Pro Trader Journal — Weekly review, pre-trade warning simulator, and Earned vs Lucky',
      cap: 'Weekly process review, pre-trade warning simulator grounded in your own history, and Earned vs. Lucky win split.',
    },
  };

  function initJournalShowcase() {
    const imgA = $('#jnlImgA');
    const imgB = $('#jnlImgB');
    const badge = $('#jnlBadge');
    const cap = $('#jnlCaption');
    if (!imgA || !imgB) return;

    Object.values(JNL_VIEWS).forEach((v) => { const p = new Image(); p.src = v.src; });
    let front = imgA, back = imgB;

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-jnltab]');
      if (!btn) return;
      const key = btn.dataset.jnltab;
      const v = JNL_VIEWS[key];
      if (!v) return;
      const cardKey = key === 'coach' ? 'habits' : key;
      $$('.jnl-tab[data-jnltab]').forEach((b) => {
        const on = b.dataset.jnltab === key;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      $$('.jnl-pill-card[data-jnltab]').forEach((b) => {
        const on = b.dataset.jnltab === cardKey;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      if (front.getAttribute('src') !== v.src) {
        back.src = v.src;
        back.alt = v.alt;
        back.classList.remove('is-back');
        back.classList.add('is-front');
        front.classList.remove('is-front');
        front.classList.add('is-back');
        const tmp = front; front = back; back = tmp;
      }
      if (badge) badge.textContent = v.badge;
      if (cap) cap.textContent = v.cap;
    });
  }

  function init() {
    renderTicker(); initHeroRealWorkspace(); initWorkspace3DShowcase();
    renderChapters(); renderQuiz(); syncIntelTabCues(); renderIntel(); initIntelCoreCanvas(); updatePlanner(); initJournalShowcase(); renderVideos();

    // Sync hover from right inspector rows to the holographic canvas
    const insp = $('#intelInspector');
    insp.addEventListener('pointerover', (e) => {
      const gr = e.target.closest('[data-gate]');
      if (gr) {
        const idx = Number(gr.dataset.gate);
        hoveredGate = idx;
        const g = (snapMode === 'aligned' ? ARIA_GATES_ALIGNED : ARIA_GATES_MIXED)[idx];
        if (g) setIntelStream(`[GATE ${String(idx + 1).padStart(2, '0')} · ${g.name}] ${g.ok ? 'PASS' : 'UNMET'} · ${g.val} — ${g.law}`);
        return;
      }
      const ol = e.target.closest('[data-olayer]');
      if (ol) {
        const idx = Number(ol.dataset.olayer);
        hoveredLayer = idx;
        const l = ORACLE_DATA[snapMode].layers[idx];
        if (l) setIntelStream(`[ORACLE ${l.tf} · ${l.role}] ${l.status} — ${l.desc}`);
      }
    });
    insp.addEventListener('pointerleave', () => { hoveredGate = -1; hoveredLayer = -1; });
    const scanBtn = $('#runDiagScanBtn');
    if (scanBtn) scanBtn.addEventListener('click', runDiagnosticScan);

    $('#sessionList').innerHTML = SESSIONS.map(([n, t, d]) => `<li class="sess-item spot-card"><div class="sess-left"><span class="sess-n">${n}</span><div><strong>${t}</strong><span>${d}</span></div></div><button type="button" class="btn btn-ghost btn-sm" data-sess-go>Explore →</button></li>`).join('');
    $('#faqList').innerHTML = FAQS.map(([q, a], i) => `<div class="faq-item"><button type="button" class="faq-q" aria-expanded="${i === 0}" data-faq="${i}"><span>${q}</span><span class="mono text-emerald">${i === 0 ? '−' : '+'}</span></button><div class="faq-a" ${i === 0 ? '' : 'hidden'}>${a}</div></div>`).join('');
    $('#journalBody').innerHTML = JOURNAL.context;
    $$('[data-youtube-link]').forEach((a) => { a.href = YOUTUBE_URL; });

    // Draggable handles
    const pc = $('#plannerCanvas');
    pc.addEventListener('pointerdown', (e) => {
      const r = pc.getBoundingClientRect(), y = e.clientY - r.top, { yOf } = geom();
      const d = [['tp', Math.abs(y - yOf(pl.tp))], ['entry', Math.abs(y - yOf(pl.entry))], ['sl', Math.abs(y - yOf(pl.sl))]].sort((a, b) => a[1] - b[1]);
      if (d[0][1] < 24) { pl.dragging = d[0][0]; pc.setPointerCapture(e.pointerId); }
    });
    pc.addEventListener('pointermove', (e) => {
      if (!pl.dragging) return;
      const r = pc.getBoundingClientRect(), { pOf } = geom();
      pl[pl.dragging] = Number(Math.min(P_HI - 0.0002, Math.max(P_LO + 0.0002, pOf(e.clientY - r.top))).toFixed(5));
      updatePlanner();
    });
    const endDrag = () => { pl.dragging = null; };
    pc.addEventListener('pointerup', endDrag); pc.addEventListener('pointercancel', endDrag);

    // Planner controls
    ['plLots', 'plEntry', 'plSL', 'plTP'].forEach((id) => $('#' + id).addEventListener('input', () => {
      const v = parseFloat($('#' + id).value); if (Number.isNaN(v)) return;
      if (id === 'plLots') pl.lots = Math.max(0.01, Math.min(20, v));
      if (id === 'plEntry') pl.entry = v; if (id === 'plSL') pl.sl = v; if (id === 'plTP') pl.tp = v;
      updatePlanner();
    }));
    $('#plLongBtn').addEventListener('click', () => { pl.dir = 'long'; pl.entry = 1.08840; pl.sl = 1.08640; pl.tp = 1.09240; $('#plLongBtn').classList.add('is-active', 'is-buy'); $('#plShortBtn').classList.remove('is-active', 'is-sell'); updatePlanner(); });
    $('#plShortBtn').addEventListener('click', () => { pl.dir = 'short'; pl.entry = 1.08840; pl.sl = 1.09040; pl.tp = 1.08440; $('#plShortBtn').classList.add('is-active', 'is-sell'); $('#plLongBtn').classList.remove('is-active', 'is-buy'); updatePlanner(); });
    $('#plannerResetBtn').addEventListener('click', () => { pl.dir = 'long'; pl.lots = 0.48; pl.entry = 1.08840; pl.sl = 1.08640; pl.tp = 1.09240; $('#plLongBtn').classList.add('is-active', 'is-buy'); $('#plShortBtn').classList.remove('is-active', 'is-sell'); updatePlanner(); toast('Reset to 0.48 lots EUR/USD'); });

    // Scroll progress & mobile menu
    window.addEventListener('scroll', () => { const h = document.documentElement.scrollHeight - window.innerHeight; $('#scrollProgressBar').style.width = `${h > 0 ? Math.min(100, (window.scrollY / h) * 100) : 0}%`; }, { passive: true });
    const mBtn = $('#menuToggleBtn'), mDr = $('#mobileDrawer');
    mBtn.addEventListener('click', () => { const open = mDr.hidden; mDr.hidden = !open; mBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); });
    mDr.addEventListener('click', (e) => { if (e.target.closest('a')) { mDr.hidden = true; mBtn.setAttribute('aria-expanded', 'false'); } });

    document.addEventListener('click', (e) => {
      const ch = e.target.closest('[data-ch]'); if (ch) { activeCh = Number(ch.dataset.ch); renderChapters(); return; }
      const qo = e.target.closest('[data-qopt]'); if (qo) { qAns.push(qo.dataset.qopt); qIdx++; renderQuiz(); return; }
      const im = e.target.closest('[data-intel]'); if (im) { switchIntelMode(im.dataset.intel); return; }
      const ji = e.target.closest('[data-jump-intel]'); if (ji) { switchIntelMode(ji.dataset.jumpIntel); return; }
      if (e.target.closest('[data-jump-scan]')) { runDiagnosticScan(); return; }
      const sn = e.target.closest('[data-snap]'); if (sn) { snapMode = sn.dataset.snap; $$('[data-snap]').forEach((b) => b.classList.toggle('is-active', b === sn)); renderIntel(); return; }
      const sr = e.target.closest('[data-srow]'); if (sr) { selS = Number(sr.dataset.srow); renderIntel(); return; }
      const ol = e.target.closest('[data-olayer]'); if (ol) { if (scanState.active) stopDiagnosticScan(true); selectedOracleLayer = Number(ol.dataset.olayer); hoveredLayer = selectedOracleLayer; renderIntel(); return; }
      const ft = e.target.closest('[data-kind]'); if (ft) { vidFilter = ft.dataset.kind; $$('[data-kind]').forEach((b) => b.classList.toggle('is-active', b === ft)); renderVideos(); return; }
      const vc = e.target.closest('[data-vid]'); if (vc) { openVideoModal(Number(vc.dataset.vid)); return; }
      const jt = e.target.closest('[data-jtab]'); if (jt) { $$('[data-jtab]').forEach((b) => b.classList.toggle('is-active', b === jt)); $('#journalBody').innerHTML = JOURNAL[jt.dataset.jtab]; return; }
      const fq = e.target.closest('[data-faq]'); if (fq) { const pan = fq.nextElementSibling, open = pan.hidden; pan.hidden = !open; fq.setAttribute('aria-expanded', open ? 'true' : 'false'); fq.querySelector('span:last-child').textContent = open ? '−' : '+'; return; }
      if (e.target.closest('[data-sess-go]')) { openEnrollModal(); return; }
    });

    ['openEnrollHeaderBtn', 'openEnrollMobileBtn', 'heroStartBtn', 'classesApplyBtn', 'planFreeBtn', 'finalStartBtn', 'footerEnrollBtn', 'mobileStickyBtn', 'qrActionBtn', 'vmApplyBtn', 'wfStartBtn', 'channelsEnrollBtn'].forEach((id) => {
      const el = $('#' + id); if (el) el.addEventListener('click', () => { mDr.hidden = true; $('#videoModal').hidden = true; $('#workflowModal').hidden = true; openEnrollModal(); });
    });
    $('#quizResetBtn').addEventListener('click', () => { qIdx = 0; qAns.length = 0; renderQuiz(); });
    $('#openWorkflowBtn').addEventListener('click', openWorkflowModal);
    ['closeWorkflowBtn', 'wfCloseBtn'].forEach((id) => $('#' + id).addEventListener('click', closeWorkflowModal));
    $('#workflowModal').addEventListener('click', (e) => { if (e.target === $('#workflowModal')) closeWorkflowModal(); });
    $('#closeEnrollBtn').addEventListener('click', closeEnrollModal);
    $('#enrollModal').addEventListener('click', (e) => { if (e.target === $('#enrollModal')) closeEnrollModal(); });

    // Password visibility toggle inside real 18+ intake modal
    const pwToggle = $('#toggleEnrollPw');
    const pwInput = $('#enrollPassword');
    if (pwToggle && pwInput) {
      pwToggle.addEventListener('click', () => {
        const show = pwInput.type === 'password';
        pwInput.type = show ? 'text' : 'password';
        pwToggle.textContent = show ? 'Hide' : 'Show';
        pwToggle.setAttribute('aria-pressed', show ? 'true' : 'false');
      });
    }

    // Real 18+ Enrollment submission -> POST /api/register
    $('#enrollForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const statusEl = $('#enrollStatus');
      const submitBtn = $('#enrollSubmitBtn');
      const nextWrap = $('#enrollNextLink');
      const fd = new FormData(form);
      const payload = {
        name: String(fd.get('name') || '').trim(),
        email: String(fd.get('email') || '').trim().toLowerCase(),
        password: String(fd.get('password') || ''),
        experience: String(fd.get('experience') || '').trim(),
        difficulty: String(fd.get('difficulty') || '').trim(),
        goal: String(fd.get('goal') || '').trim(),
        adult: fd.get('adult') === 'on',
        consent: fd.get('terms') === 'on',
        terms: fd.get('terms') === 'on',
        policyVersion: sessionState.policyVersion,
      };
      if (nextWrap) nextWrap.hidden = true;
      statusEl.className = 'enroll-status muted';
      statusEl.textContent = 'Submitting your application…';
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await fetch('/api/register', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          statusEl.className = 'enroll-status is-err';
          statusEl.textContent = data.error || 'Could not submit your application. Please review your entries.';
          return;
        }
        statusEl.className = 'enroll-status is-ok';
        statusEl.textContent = data.message || 'Application saved. Your instructor will review and verify it.';
        form.reset();
        if (nextWrap) nextWrap.hidden = false;
        toast('Application submitted');
        hydrateSession();
      } catch (_) {
        statusEl.className = 'enroll-status is-err';
        statusEl.textContent = 'Connection error. Please try again or apply directly in the classroom portal.';
      } finally {
        if (submitBtn && sessionState.enrollmentOpen) submitBtn.disabled = false;
      }
    });

    $('#closeVideoModalBtn').addEventListener('click', closeVideoModal);
    $('#videoModal').addEventListener('click', (e) => { if (e.target === $('#videoModal')) closeVideoModal(); });
    ['openAlexFaqBtn', 'footerAlexBtn', 'openAlexMobileBtn'].forEach((id) => {
      const btn = $('#' + id);
      if (btn) btn.addEventListener('click', () => { mDr.hidden = true; openAlexSupport('text'); });
    });

    const mt = $('#motionToggleBtn');
    const syncM = () => { document.body.classList.toggle('motion-paused', motionPaused); mt.setAttribute('aria-pressed', motionPaused ? 'true' : 'false'); mt.textContent = motionPaused ? 'Resume motion' : 'Pause motion'; };
    mt.addEventListener('click', () => { motionPaused = !motionPaused; syncM(); }); syncM();

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('#videoModal').hidden) closeVideoModal();
        if (!$('#workflowModal').hidden) closeWorkflowModal();
        if (!$('#enrollModal').hidden) closeEnrollModal();
      }
    });
    window.addEventListener('resize', () => { drawPlanner(); });
    hydrateSession();
    ensureAlexSupport();
    setInterval(tick, 1400);
  }

  init();
})();
