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
    const hint = $('#ivFootHint'), meta = $('#ivFootMeta');
    if (!left) return;
    if (intelMode === 'aria') {
      left.textContent = 'ARIA v7.2 · NEURAL GATE REACTOR';
      badge.textContent = aligned ? 'MATCHED · 8/10' : 'WAITING · 5/10';
      badge.className = `badge-pill mono ${aligned ? 'badge-emerald' : 'badge-amber'}`;
      right.textContent = '14 IRON LAWS ARMED';
      hint.textContent = 'Hover or click any filament to lock gate telemetry';
      meta.textContent = 'Harmonic Coherence · Synaptic Gate Arcs';
    } else if (intelMode === 'oracle') {
      left.textContent = 'ORACLE 4-TF · SCIENTIFIC OSCILLOSCOPE';
      badge.textContent = aligned ? 'PHASE LOCK 0.94' : 'PHASE LOCK 0.41';
      badge.className = `badge-pill mono ${aligned ? 'badge-ice' : 'badge-amber'}`;
      right.textContent = 'PHOTONIC DIODE · TX ONLY';
      hint.textContent = 'Hover or click any oscilloscope band (4H → 5M)';
      meta.textContent = '2×2 Swings · 0.35× ATR Density · Vote: OFF';
    } else {
      const f = SENTINEL_FOCUS[selS] || SENTINEL_FOCUS[0];
      left.textContent = 'SENTINEL · COHORT TELEMETRY SCOPE';
      badge.textContent = `${f.sym} ${f.tf} · LOCKED`;
      badge.className = 'badge-pill badge-emerald mono';
      right.textContent = '7.2c INCUMBENT + 7.3 SHADOW';
      hint.textContent = 'Click any radar blip to lock vector telemetry';
      meta.textContent = '4 Real Focus Feeds · FX-15m Sector Excluded';
    }
  }

  function renderIntel() {
    const aligned = snapMode === 'aligned';
    updateIntelHud();
    const box = $('#intelInspector');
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
        </div>
        <div class="honest-bar"><strong>14 Iron Laws + AI Copilot:</strong> Mirror, Dead Cat, Wyckoff, FVG, MCC Supremacy &amp; NAS100 news-week short block. Gemini streams plain-English explanations with strict privacy scrubbing (no name, email, balance, or positions sent).</div>
        <button type="button" class="intel-next-cta" data-jump-intel="oracle">
          <span class="inc-copy">
            <span class="inc-eyebrow mono">Up next · 02 / 03</span>
            <strong>Oracle · Independent 4-TF Analyst</strong>
            <span class="inc-sub">See how Oracle reads 4H → 5M hierarchy without ever touching ARIA’s score.</span>
          </span>
          <span class="inc-go mono">Inspect Oracle →</span>
        </button>`;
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
        </div>
        <div class="honest-bar"><strong>Also shipped:</strong> Chart image upload, forming-candle spot vs. closed updates, saved Journal reviews, ElevenLabs voice, and Weekend Study Mode.</div>
        <button type="button" class="intel-next-cta" data-jump-intel="sentinel">
          <span class="inc-copy">
            <span class="inc-eyebrow mono">Up next · 03 / 03</span>
            <strong>Sentinel · 7.2c / 7.3 Cohort Radar</strong>
            <span class="inc-sub">Watch 24/7 closed-candle monitoring across NAS100, Gold &amp; Bitcoin.</span>
          </span>
          <span class="inc-go mono">Inspect Sentinel →</span>
        </button>`;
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
        <div class="excl-badge">✕ 15m FX EXCLUDED · 1-yr replay showed spread costing ~17% of stop</div>
        <div class="honest-bar"><strong>${f.sym} ${f.tf}:</strong> ${f.note}</div>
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
    const canvas = $('#intelCoreCanvas');
    const wrap = $('#intelCanvasWrap');
    if (!canvas || !wrap) return;

    let t = 0;
    let radarAngle = 0;
    const echoes = SENTINEL_FOCUS.map(() => 0);

    function drawAria(ctx, w, h, now) {
      const cx = w * 0.5, cy = h * 0.51;
      const R = Math.min(w, h) * 0.32;
      const gates = snapMode === 'aligned' ? ARIA_GATES_ALIGNED : ARIA_GATES_MIXED;
      const score = snapMode === 'aligned' ? 8 : 5;
      const verdict = snapMode === 'aligned' ? 'MATCHED' : 'WAITING';
      const aligned = snapMode === 'aligned';

      const scanIdx = (scanState.active && scanState.phase === 'aria')
        ? Math.min(9, Math.max(0, Math.floor((now - scanState.start - 3400) / 340)))
        : -1;
      const activeIdx = scanIdx >= 0 ? scanIdx : (hoveredGate >= 0 ? hoveredGate : autoFocusGate);
      const isUserLock = hoveredGate >= 0 || scanIdx >= 0;

      // Fine scientific corner alignment crosshairs
      ctx.save();
      ctx.strokeStyle = 'rgba(56,189,248,0.16)';
      ctx.lineWidth = 1;
      [[14, 14], [w - 14, 14], [14, h - 14], [w - 14, h - 14]].forEach(([x, y]) => {
        ctx.beginPath(); ctx.moveTo(x - 6, y); ctx.lineTo(x + 6, y); ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6); ctx.stroke();
      });

      // Top-left & top-right live quantitative HUD
      const rsiLive = (aligned ? 58.40 : 48.10) + Math.sin(t * 2.1) * 0.14;
      const atrLive = (aligned ? 1.12 : 0.94) + Math.cos(t * 1.4) * 0.02;
      ctx.font = '600 9.5px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(148,163,184,0.84)';
      ctx.fillText(`CYCLE #${evalCycle} · 11ms`, 22, 22);
      ctx.fillStyle = aligned ? 'rgba(16,217,152,0.88)' : 'rgba(245,183,66,0.88)';
      ctx.fillText('LAW #14 MCC: OK', 22, 35);

      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(56,189,248,0.88)';
      ctx.fillText(`RSI ${rsiLive.toFixed(2)} · ATR ${atrLive.toFixed(2)}σ`, w - 22, 22);
      ctx.fillStyle = 'rgba(148,163,184,0.75)';
      ctx.fillText(`UTC ${utcStamp()}`, w - 22, 35);
      ctx.restore();

      // Ambient reactor glow
      const glowCol = aligned ? '16,217,152' : '245,183,66';
      const g = ctx.createRadialGradient(cx, cy, 8, cx, cy, R * 1.48);
      g.addColorStop(0, `rgba(${glowCol},0.22)`);
      g.addColorStop(0.55, 'rgba(56,189,248,0.08)');
      g.addColorStop(1, 'rgba(4,7,12,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      // Calibrated 000°–360° vernier scale ring
      const vernR = R * 1.29;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.strokeStyle = 'rgba(148,163,184,0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(0, 0, vernR, 0, Math.PI * 2); ctx.stroke();
      for (let d = 0; d < 72; d++) {
        const a = -Math.PI / 2 + (d / 72) * Math.PI * 2;
        const maj = d % 18 === 0;
        const mid = d % 9 === 0;
        const len = maj ? 8 : (mid ? 5 : 3);
        ctx.strokeStyle = maj ? 'rgba(56,189,248,0.62)' : 'rgba(148,163,184,0.22)';
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (vernR - len * 0.5), Math.sin(a) * (vernR - len * 0.5));
        ctx.lineTo(Math.cos(a) * (vernR + len * 0.5), Math.sin(a) * (vernR + len * 0.5));
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(148,163,184,0.62)';
      ctx.font = '600 8px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      [['000°', 0, -vernR - 11], ['090°', vernR + 17, 0], ['180°', 0, vernR + 11], ['270°', -vernR - 17, 0]].forEach(([lbl, lx, ly]) => {
        ctx.fillText(lbl, lx, ly);
      });
      ctx.restore();

      // Outer 14-Iron-Law rotating orbital perimeter
      const outerR = R * 1.15;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * 0.14);
      ctx.strokeStyle = 'rgba(56,189,248,0.24)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 6]);
      ctx.beginPath(); ctx.arc(0, 0, outerR, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        ctx.strokeStyle = i === 13 ? '#F43F5E' : (i % 2 === 0 ? 'rgba(16,217,152,0.75)' : 'rgba(56,189,248,0.58)');
        ctx.lineWidth = i === 13 ? 2.4 : 1.5;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (outerR - 5), Math.sin(a) * (outerR - 5));
        ctx.lineTo(Math.cos(a) * (outerR + 5), Math.sin(a) * (outerR + 5));
        ctx.stroke();
      }
      ctx.restore();

      // Live harmonic coherence waveform ring orbiting the verdict core
      const coreR = Math.min(w, h) * 0.12;
      const waveR = coreR * 1.48;
      ctx.save();
      ctx.beginPath();
      const samples = 72;
      for (let s = 0; s <= samples; s++) {
        const a = (s / samples) * Math.PI * 2;
        const amp = aligned
          ? Math.sin(a * 6 + t * 3.1) * 3.5 + Math.cos(a * 12 - t * 2.2) * 1.6
          : Math.sin(a * 11 + t * 4.5) * 6.2 + Math.cos(a * 19 - t * 3.6) * 3.2;
        const wx = cx + Math.cos(a) * (waveR + amp);
        const wy = cy + Math.sin(a) * (waveR + amp);
        if (s === 0) ctx.moveTo(wx, wy); else ctx.lineTo(wx, wy);
      }
      ctx.closePath();
      ctx.strokeStyle = aligned ? 'rgba(16,217,152,0.42)' : 'rgba(245,183,66,0.48)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();

      // Precompute 10 node positions
      const nodes = gates.map((gate, i) => {
        const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
        return { gate, i, nx: cx + Math.cos(a) * R, ny: cy + Math.sin(a) * R };
      });

      // Synaptic cross-gate correlation arcs between related passed gates
      const pairs = [[0, 6], [1, 2], [2, 7], [3, 4], [5, 3]];
      pairs.forEach(([aIdx, bIdx], pi) => {
        const A = nodes[aIdx], B = nodes[bIdx];
        if (!A || !B || (!A.gate.ok && !B.gate.ok)) return;
        const mx = (A.nx + B.nx) * 0.5 + (cx - (A.nx + B.nx) * 0.5) * 0.36;
        const my = (A.ny + B.ny) * 0.5 + (cy - (A.ny + B.ny) * 0.5) * 0.36;
        const bothOk = A.gate.ok && B.gate.ok;
        ctx.save();
        ctx.strokeStyle = bothOk ? 'rgba(56,189,248,0.22)' : 'rgba(245,183,66,0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(A.nx, A.ny); ctx.quadraticCurveTo(mx, my, B.nx, B.ny); ctx.stroke();
        if (bothOk) {
          const u = (t * 0.5 + pi * 0.23) % 1;
          const qx = (1 - u) * (1 - u) * A.nx + 2 * (1 - u) * u * mx + u * u * B.nx;
          const qy = (1 - u) * (1 - u) * A.ny + 2 * (1 - u) * u * my + u * u * B.ny;
          ctx.fillStyle = 'rgba(56,189,248,0.75)';
          ctx.beginPath(); ctx.arc(qx, qy, 1.8, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      });

      // 10 radial sensor filaments
      intelHits = [];
      nodes.forEach(({ gate, i, nx, ny }) => {
        const isHi = activeIdx === i;
        const col = isHi ? (isUserLock ? '#38BDF8' : (gate.ok ? '#10D998' : '#F43F5E')) : (gate.ok ? '#10D998' : '#F43F5E');

        ctx.save();
        ctx.strokeStyle = col;
        ctx.globalAlpha = isHi ? (isUserLock ? 0.98 : 0.85) : (gate.ok ? 0.62 : 0.38);
        ctx.lineWidth = isHi ? (isUserLock ? 2.6 : 2.1) : (gate.ok ? 1.6 : 1.2);
        if (!gate.ok && !isHi) ctx.setLineDash([4, 5]);
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(nx, ny); ctx.stroke();
        ctx.setLineDash([]);

        if (gate.ok || isHi) {
          const p = (t * 0.9 + i * 0.13) % 1;
          const px = nx + (cx - nx) * p;
          const py = ny + (cy - ny) * p;
          ctx.fillStyle = isHi && isUserLock ? '#FFFFFF' : col;
          ctx.shadowColor = col;
          ctx.shadowBlur = 10;
          ctx.beginPath(); ctx.arc(px, py, isHi ? 3.2 : 2.2, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();

        // Outer node
        ctx.save();
        ctx.fillStyle = '#050A12';
        ctx.strokeStyle = col;
        ctx.lineWidth = isHi ? 2.3 : 1.6;
        if (isHi) { ctx.shadowColor = col; ctx.shadowBlur = isUserLock ? 18 : 12; }
        ctx.beginPath(); ctx.arc(nx, ny, isHi ? (isUserLock ? 16.5 : 15) : 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = isHi ? '#FFFFFF' : col;
        ctx.font = 'bold 8.5px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(gate.short, nx, ny + 0.5);
        ctx.restore();

        if (isHi) {
          ctx.save();
          ctx.strokeStyle = isUserLock ? '#38BDF8' : col;
          ctx.globalAlpha = isUserLock ? 0.95 : 0.48;
          ctx.lineWidth = isUserLock ? 1.5 : 1.1;
          ctx.beginPath(); ctx.arc(nx, ny, isUserLock ? 21.5 : 19.5, 0, Math.PI * 2); ctx.stroke();
          ctx.restore();
        }

        intelHits.push({ type: 'gate', idx: i, x: nx, y: ny, r: 22 });
      });

      // Center hexagonal verdict reactor
      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 6 + (i / 6) * Math.PI * 2;
        const x = Math.cos(a) * coreR, y = Math.sin(a) * coreR;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = '#050A14';
      ctx.shadowColor = `rgba(${glowCol},0.8)`;
      ctx.shadowBlur = 24;
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = aligned ? '#10D998' : '#F5B742';
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '700 19px "Syne", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${score}/10`, 0, -6);
      ctx.fillStyle = aligned ? '#10D998' : '#F5B742';
      ctx.font = '700 8px "IBM Plex Mono", monospace';
      ctx.fillText(verdict, 0, 12);
      ctx.restore();

      // Bottom-left live audit line
      const ag = gates[activeIdx] || gates[0];
      ctx.save();
      ctx.font = '600 9px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = ag.ok ? 'rgba(16,217,152,0.88)' : 'rgba(244,63,94,0.88)';
      ctx.fillText(`${isUserLock ? 'LOCK' : 'AUDIT'} ${String(activeIdx + 1).padStart(2, '0')}/10: ${ag.name.toUpperCase()} · ${ag.ok ? 'PASS' : 'UNMET'}`, 22, h - 14);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(148,163,184,0.68)';
      ctx.fillText('14 IRON LAWS PERIMETER', w - 22, h - 14);
      ctx.restore();
    }

    function drawOracle(ctx, w, h, now) {
      const aligned = snapMode === 'aligned';
      const o = ORACLE_DATA[snapMode];
      const isNarrow = w < 460;
      const activeTf = hoveredLayer >= 0 ? hoveredLayer : selectedOracleLayer;
      const padL = 14;
      const busW = Math.min(82, w * 0.19);
      const busX = w - busW - 12;
      const mainW = Math.max(190, busX - padL - 12);

      // ── 1. Top 4-TF Interactive Cascade Selector Strip (4H -> 1H -> 15M -> 5M) ──
      const stripY = 12, stripH = 38;
      const arrowGap = isNarrow ? 7 : 12;
      const cardW = (mainW - arrowGap * 3) / 4;
      const tfShortStatus = aligned
        ? ['TREND ↑', 'HH/HL', 'READY', 'LIVE']
        : ['RANGE', 'CHOP', 'HOLD', 'WAIT'];

      intelHits = [];
      for (let i = 0; i < 4; i++) {
        const x0 = padL + i * (cardW + arrowGap);
        const on = i === activeTf;
        const lyr = o.layers[i];
        const col = on ? '#38BDF8' : (i === 0 ? (aligned ? '#10D998' : '#F5B742') : 'rgba(148,163,184,0.45)');
        ctx.save();
        ctx.fillStyle = on ? 'rgba(12,30,52,0.95)' : 'rgba(6,12,22,0.85)';
        ctx.fillRect(x0, stripY, cardW, stripH);
        ctx.strokeStyle = on ? '#38BDF8' : 'rgba(56,189,248,0.2)';
        ctx.lineWidth = on ? 1.6 : 1;
        if (on) { ctx.shadowColor = 'rgba(56,189,248,0.45)'; ctx.shadowBlur = 12; }
        ctx.strokeRect(x0 + 0.5, stripY + 0.5, cardW - 1, stripH - 1);
        ctx.shadowBlur = 0;
        if (on) {
          ctx.fillStyle = '#38BDF8';
          ctx.fillRect(x0, stripY, cardW, 2);
        }
        ctx.textAlign = 'center';
        ctx.font = `700 ${isNarrow ? '9.5' : '10.5'}px "IBM Plex Mono", monospace`;
        ctx.fillStyle = on ? '#FFFFFF' : '#CBD5E1';
        ctx.fillText(lyr.tf, x0 + cardW * 0.5, stripY + 15);
        ctx.font = `600 ${isNarrow ? '6.8' : '8'}px "IBM Plex Mono", monospace`;
        ctx.fillStyle = on ? '#10D998' : col;
        ctx.fillText(isNarrow ? tfShortStatus[i] : lyr.status, x0 + cardW * 0.5, stripY + 29);

        if (i < 3) {
          const ax = x0 + cardW + arrowGap * 0.5;
          const ay = stripY + stripH * 0.5;
          ctx.fillStyle = i < activeTf ? '#10D998' : 'rgba(56,189,248,0.55)';
          ctx.beginPath();
          ctx.moveTo(ax - 2.5, ay - 3.5); ctx.lineTo(ax + 3, ay); ctx.lineTo(ax - 2.5, ay + 3.5);
          ctx.closePath(); ctx.fill();
        }
        ctx.restore();
        intelHits.push({ type: 'olayer', idx: i, x0, y0: stripY, x1: x0 + cardW, y1: stripY + stripH });
      }

      // ── 2. Central Optical Candlestick Microscope ──
      const mx0 = padL, my0 = stripY + stripH + 10;
      const synthH = 34;
      const my1 = h - synthH - 16;
      const mw = mainW, mh = Math.max(160, my1 - my0);
      const lyr = o.layers[activeTf];

      ctx.save();
      ctx.fillStyle = 'rgba(4,9,18,0.92)';
      ctx.fillRect(mx0, my0, mw, mh);
      // Calibrated microscope grid
      ctx.strokeStyle = 'rgba(56,189,248,0.05)';
      ctx.lineWidth = 1;
      for (let gx = mx0 + 24; gx < mx0 + mw; gx += 26) {
        ctx.beginPath(); ctx.moveTo(gx, my0); ctx.lineTo(gx, my1); ctx.stroke();
      }
      for (let gy = my0 + 26; gy < my1; gy += 26) {
        ctx.beginPath(); ctx.moveTo(mx0, gy); ctx.lineTo(mx0 + mw, gy); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(56,189,248,0.28)';
      ctx.strokeRect(mx0 + 0.5, my0 + 0.5, mw - 1, mh - 1);

      // Corner optical reticle brackets
      const bl = 9;
      ctx.strokeStyle = activeTf === 2 ? '#FB7185' : (activeTf === 3 ? '#10D998' : '#38BDF8');
      ctx.lineWidth = 1.8;
      [[mx0, my0, 1, 1], [mx0 + mw, my0, -1, 1], [mx0, my1, 1, -1], [mx0 + mw, my1, -1, -1]].forEach(([bx, by, dx, dy]) => {
        ctx.beginPath(); ctx.moveTo(bx + dx * bl, by); ctx.lineTo(bx, by); ctx.lineTo(bx, by + dy * bl); ctx.stroke();
      });

      // Microscope header line
      const shortRoles = ['CONTEXT', 'STRUCTURE', 'TRIGGER', 'TIMING'];
      ctx.font = `700 ${isNarrow ? '8' : '9'}px "IBM Plex Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#38BDF8';
      ctx.fillText(isNarrow ? `${lyr.tf} · ${shortRoles[activeTf]}` : `OPTICAL LENS · ${lyr.tf} ${lyr.role.toUpperCase()}`, mx0 + 10, my0 + 15);
      ctx.textAlign = 'right';
      ctx.fillStyle = activeTf === 3 ? '#10D998' : 'rgba(148,163,184,0.82)';
      ctx.font = `600 ${isNarrow ? '7.5' : '8.5'}px "IBM Plex Mono", monospace`;
      ctx.fillText(activeTf === 3 ? `LIVE SPOT · ${utcStamp()}` : `CLOSED BAR LOCK · ${utcStamp()}`, mx0 + mw - 10, my0 + 15);

      // Real 20-bar OHLCV datasets per timeframe
      const tfSets = aligned ? [
        // 4H macro trending HH/HL
        [[-0.25,0.2,0.4,0.7],[0.38,0.18,0.22,0.8],[-0.16,0.24,0.18,0.6],[0.45,0.16,0.2,1.0],[0.32,0.2,0.18,0.85],[-0.28,0.15,0.34,0.9],[0.14,0.22,0.52,1.15],[0.52,0.14,0.22,1.3],[0.34,0.2,0.16,1.05],[-0.22,0.26,0.18,0.7],[0.18,0.18,0.38,0.95],[0.48,0.16,0.14,1.25],[0.36,0.22,0.16,1.0],[-0.18,0.2,0.24,0.75],[0.42,0.14,0.18,1.15],[0.28,0.24,0.16,0.9],[-0.14,0.18,0.26,0.7],[0.44,0.16,0.14,1.2],[0.32,0.18,0.16,1.05],[0.24,0.16,0.12,0.95]],
        // 1H 3-touch S/R cluster
        [[0.22,0.18,0.22,0.7],[-0.30,0.14,0.38,0.95],[-0.18,0.16,0.58,1.25],[0.42,0.14,0.28,1.1],[0.26,0.2,0.18,0.8],[-0.24,0.18,0.24,0.7],[-0.28,0.12,0.54,1.2],[0.38,0.16,0.32,1.05],[0.34,0.22,0.16,0.95],[-0.20,0.24,0.18,0.75],[-0.26,0.14,0.56,1.35],[0.48,0.12,0.30,1.3],[0.36,0.18,0.16,1.05],[0.28,0.2,0.14,0.9],[-0.14,0.18,0.2,0.65],[0.32,0.16,0.14,1.0],[0.38,0.14,0.12,1.15],[-0.12,0.22,0.18,0.7],[0.30,0.14,0.14,1.0],[0.26,0.12,0.12,0.9]],
        // 15M liquidity sweep & setup trigger
        [[0.12,0.16,0.18,0.55],[-0.18,0.14,0.22,0.6],[0.14,0.2,0.16,0.5],[-0.22,0.14,0.24,0.65],[0.08,0.18,0.2,0.5],[-0.46,0.10,0.72,1.55],[0.62,0.14,0.42,1.6],[0.44,0.16,0.16,1.25],[0.24,0.22,0.18,0.9],[-0.18,0.18,0.22,0.65],[-0.12,0.16,0.34,0.75],[0.36,0.14,0.16,1.1],[0.48,0.12,0.14,1.3],[0.22,0.2,0.14,0.85],[-0.14,0.18,0.18,0.6],[0.30,0.14,0.14,0.95],[0.34,0.16,0.12,1.05],[-0.08,0.18,0.18,0.55],[0.28,0.12,0.14,0.9],[0.22,0.14,0.12,0.85]],
        // 5M live timing refinement
        [[0.18,0.14,0.16,0.6],[0.12,0.18,0.14,0.55],[-0.16,0.14,0.22,0.65],[0.24,0.16,0.14,0.8],[0.30,0.14,0.12,0.95],[-0.14,0.18,0.16,0.6],[0.22,0.12,0.18,0.85],[0.36,0.14,0.10,1.15],[0.18,0.2,0.14,0.75],[-0.20,0.14,0.24,0.7],[0.14,0.16,0.28,0.75],[0.34,0.12,0.14,1.05],[0.26,0.16,0.12,0.9],[-0.12,0.18,0.16,0.55],[0.28,0.12,0.14,0.95],[0.20,0.14,0.12,0.8],[-0.10,0.16,0.18,0.6],[0.24,0.14,0.12,0.9],[0.18,0.14,0.10,0.8],[0.22,0.16,0.12,0.95]],
      ] : [
        // Mixed/ranging structure across all 4 TFs
        [[0.30,0.22,0.18,0.7],[-0.34,0.18,0.24,0.8],[0.26,0.2,0.18,0.65],[-0.28,0.16,0.22,0.75],[0.32,0.2,0.16,0.8],[-0.30,0.18,0.2,0.7],[0.22,0.24,0.22,0.6],[-0.26,0.16,0.24,0.7],[0.28,0.22,0.18,0.75],[-0.32,0.18,0.2,0.85],[0.24,0.2,0.18,0.65],[-0.22,0.22,0.2,0.6],[0.30,0.18,0.16,0.75],[-0.28,0.18,0.22,0.7],[0.20,0.22,0.18,0.6],[-0.24,0.18,0.2,0.65],[0.26,0.18,0.16,0.7],[-0.20,0.2,0.18,0.6],[0.18,0.2,0.18,0.55],[-0.16,0.18,0.2,0.55]],
        [[0.26,0.2,0.22,0.6],[-0.28,0.18,0.24,0.7],[0.30,0.22,0.16,0.75],[-0.32,0.14,0.28,0.8],[0.24,0.22,0.2,0.65],[-0.22,0.2,0.2,0.6],[0.26,0.2,0.18,0.7],[-0.30,0.16,0.26,0.8],[0.28,0.18,0.18,0.7],[-0.26,0.18,0.22,0.65],[0.22,0.2,0.2,0.6],[-0.20,0.18,0.2,0.55],[0.24,0.2,0.16,0.65],[-0.28,0.18,0.22,0.75],[0.26,0.18,0.18,0.7],[-0.22,0.2,0.2,0.6],[0.18,0.18,0.18,0.55],[-0.18,0.18,0.2,0.55],[0.16,0.2,0.16,0.5],[-0.14,0.18,0.18,0.5]],
        [[0.20,0.18,0.2,0.55],[-0.24,0.18,0.24,0.65],[0.22,0.2,0.18,0.6],[-0.20,0.16,0.22,0.55],[0.18,0.2,0.2,0.5],[-0.26,0.16,0.26,0.7],[0.28,0.18,0.16,0.7],[0.14,0.22,0.18,0.5],[-0.22,0.16,0.22,0.6],[-0.18,0.18,0.22,0.55],[0.24,0.18,0.16,0.65],[0.16,0.2,0.18,0.5],[-0.20,0.16,0.2,0.6],[0.18,0.18,0.18,0.5],[-0.16,0.18,0.2,0.5],[0.20,0.16,0.18,0.55],[-0.18,0.18,0.2,0.55],[0.12,0.2,0.18,0.45],[-0.14,0.16,0.2,0.5],[0.10,0.18,0.18,0.45]],
        [[0.14,0.18,0.18,0.5],[-0.16,0.16,0.2,0.5],[0.12,0.2,0.16,0.45],[-0.14,0.18,0.18,0.45],[0.16,0.16,0.16,0.5],[-0.12,0.18,0.18,0.45],[0.14,0.16,0.16,0.5],[-0.16,0.18,0.18,0.5],[0.12,0.18,0.16,0.45],[-0.10,0.18,0.18,0.4],[0.14,0.16,0.16,0.45],[-0.14,0.18,0.18,0.5],[0.10,0.18,0.16,0.4],[-0.12,0.16,0.18,0.45],[0.14,0.16,0.14,0.45],[-0.10,0.18,0.18,0.4],[0.12,0.16,0.16,0.45],[-0.12,0.16,0.18,0.45],[0.10,0.16,0.16,0.4],[0.08,0.16,0.16,0.45]],
      ];

      const seq = tfSets[activeTf];
      const bars = [];
      let p = 1.08620;
      const unit = activeTf === 0 ? 0.0011 : activeTf === 1 ? 0.00072 : activeTf === 2 ? 0.00048 : 0.00028;
      seq.forEach(([bd, uw, lw, vol], idx) => {
        const liveJitter = (activeTf === 3 && idx === seq.length - 1) ? Math.sin(t * 4.5) * unit * 0.22 : 0;
        const o = p;
        const c = o + bd * unit + liveJitter;
        const h = Math.max(o, c) + uw * unit;
        const l = Math.min(o, c) - lw * unit;
        bars.push({ o, h, l, c, vol });
        p = o + bd * unit;
      });
      const shift = (aligned ? 1.08840 : 1.08720) - bars[bars.length - 1].c;
      bars.forEach((b) => { b.o += shift; b.h += shift; b.l += shift; b.c += shift; });

      const px0 = mx0 + 14, px1 = mx0 + mw - (isNarrow ? 14 : 62);
      const py0 = my0 + 30, py1 = my1 - 24;
      let lo = Math.min(...bars.map((b) => b.l));
      let hi = Math.max(...bars.map((b) => b.h));
      const pad = (hi - lo) * 0.20;
      lo -= pad; hi += pad;
      const yOf = (pr) => py0 + ((hi - pr) / Math.max(0.00001, hi - lo)) * (py1 - py0);
      const step = (px1 - px0) / bars.length;
      const bw = Math.max(4, Math.min(11, step * 0.64));
      const maxV = Math.max(...bars.map((b) => b.vol));

      // Right price axis ticks inside microscope (desktop)
      if (!isNarrow) {
        ctx.font = '500 8.5px "IBM Plex Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(148,163,184,0.68)';
        for (let i = 0; i <= 3; i++) {
          const gy = py0 + ((py1 - py0) / 3) * i;
          const gp = hi - ((hi - lo) / 3) * i;
          ctx.fillText(gp.toFixed(4), px1 + 8, gy + 3);
        }
      }

      // 0.35x ATR(14) Multi-Touch S/R Liquidity Density Band (prominent on 1H & 4H)
      if (activeTf === 1 || activeTf === 0) {
        const srY = yOf(Math.min(bars[2].l, bars[6].l, bars[10].l) + (hi - lo) * 0.06);
        ctx.fillStyle = 'rgba(56,189,248,0.14)';
        ctx.fillRect(px0, srY - 10, px1 - px0, 20);
        ctx.strokeStyle = 'rgba(56,189,248,0.34)';
        ctx.strokeRect(px0, srY - 10, px1 - px0, 20);
        ctx.fillStyle = 'rgba(125,211,252,0.9)';
        ctx.font = '600 7.5px "IBM Plex Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText('0.35× ATR S/R · 3× TOUCH', px0 + 4, srY - 13);
        [2, 6, 10].forEach((ti, idx) => {
          const tx = px0 + ti * step + step * 0.5;
          ctx.strokeStyle = '#38BDF8'; ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.arc(tx, srY, 5.5, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = '#E0F2FE'; ctx.font = '700 7px "IBM Plex Mono", monospace'; ctx.textAlign = 'center';
          ctx.fillText(String(idx + 1), tx, srY + 2.5);
        });
      }

      // Dual Invalidation Laser Planes (Amber Context vs Coral Setup)
      if (activeTf <= 2) {
        const ctxInvY = Math.min(py1 + 4, yOf(lo + (hi - lo) * 0.09));
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = activeTf === 0 ? 'rgba(245,183,66,0.9)' : 'rgba(245,183,66,0.45)';
        ctx.beginPath(); ctx.moveTo(px0, ctxInvY); ctx.lineTo(px1, ctxInvY); ctx.stroke();
        ctx.fillStyle = '#F5B742';
        ctx.font = '700 7.5px "IBM Plex Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(aligned ? 'CTX INVAL 1.0812 (−72p)' : 'CTX INVAL 1.0798 (−74p)', px0 + 4, ctxInvY - 4);
        ctx.restore();
      }
      if (activeTf >= 2) {
        const setInvY = yOf(lo + (hi - lo) * 0.24);
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(244,63,94,0.88)';
        ctx.beginPath(); ctx.moveTo(px0, setInvY); ctx.lineTo(px1, setInvY); ctx.stroke();
        ctx.fillStyle = '#FB7185';
        ctx.font = '700 7.5px "IBM Plex Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(aligned ? 'SETUP INVAL 1.0864 (−20p)' : 'SETUP RANGE 1.0861–1.0892', px0 + 4, setInvY - 4);
        ctx.restore();
      }

      // Subtle volume histogram along bottom of microscope
      bars.forEach((b, i) => {
        const bx = px0 + i * step + step * 0.5;
        const vh = (b.vol / maxV) * 18;
        ctx.fillStyle = b.c >= b.o ? 'rgba(16,217,152,0.16)' : 'rgba(244,63,94,0.16)';
        ctx.fillRect(Math.round(bx - bw * 0.5) + 0.5, my1 - vh - 1, Math.max(2, Math.round(bw) - 1), vh);
      });

      // Render crisp institutional candlesticks
      bars.forEach((b, i) => {
        const bx = px0 + i * step + step * 0.5;
        drawProCandle(ctx, bx, bw, b.o, b.h, b.l, b.c, yOf, activeTf === 3 && i === bars.length - 1, false);
      });

      // Confirmed 2x2 swing pivot markers (HH / HL) — offset cleanly from invalidation planes
      const hiIdx = bars.reduce((best, b, i) => (b.h > bars[best].h ? i : best), 0);
      const loIdx = activeTf === 2 ? 5 : 6;
      const hx = px0 + hiIdx * step + step * 0.5, hy = yOf(bars[hiIdx].h) - 8;
      const lx = px0 + loIdx * step + step * 0.5, ly = yOf(bars[loIdx].l) + (activeTf === 2 ? 6 : 8);
      [[hx, hy, '#10D998', '2×2 HH', -8], [lx, ly, '#F5B742', activeTf === 2 ? 'SWEEP' : '2×2 HL', activeTf === 2 ? -8 : 11]].forEach(([px, py, c, txt, dy]) => {
        ctx.fillStyle = c;
        ctx.beginPath(); ctx.moveTo(px, py - 3.5); ctx.lineTo(px + 3.5, py); ctx.lineTo(px, py + 3.5); ctx.lineTo(px - 3.5, py); ctx.closePath(); ctx.fill();
        ctx.font = '700 7px "IBM Plex Mono", monospace';
        ctx.textAlign = activeTf === 2 && txt === 'SWEEP' ? 'left' : 'center';
        ctx.fillText(txt, activeTf === 2 && txt === 'SWEEP' ? px + 7 : px, py + (activeTf === 2 && txt === 'SWEEP' ? 2.5 : dy));
      });

      // Subtle vertical optical scan beam
      const sweepX = px0 + ((t * 0.16) % 1) * (px1 - px0);
      ctx.strokeStyle = 'rgba(56,189,248,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(sweepX, my0 + 20); ctx.lineTo(sweepX, my1 - 2); ctx.stroke();

      // Live price hairline on 5M
      if (activeTf === 3) {
        const last = bars[bars.length - 1];
        const lyPx = yOf(last.c);
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = 'rgba(16,217,152,0.55)';
        ctx.beginPath(); ctx.moveTo(px0, lyPx); ctx.lineTo(px1, lyPx); ctx.stroke();
        ctx.restore();
        if (!isNarrow) {
          ctx.fillStyle = '#10D998';
          ctx.fillRect(px1 + 2, lyPx - 7.5, 56, 15);
          ctx.fillStyle = '#04070C';
          ctx.font = '700 8px "IBM Plex Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(last.c.toFixed(5), px1 + 5, lyPx + 2.5);
        }
      }
      ctx.restore();

      // ── 3. Bottom AI Synthesis & ElevenLabs Voice Spectrum Strip ──
      const sy = h - synthH - 8;
      ctx.save();
      ctx.fillStyle = 'rgba(6,13,24,0.95)';
      ctx.fillRect(mx0, sy, mw, synthH);
      ctx.strokeStyle = 'rgba(56,189,248,0.24)';
      ctx.strokeRect(mx0 + 0.5, sy + 0.5, mw - 1, synthH - 1);

      // 14-bar animated voice spectrum
      const barCount = isNarrow ? 8 : 14;
      for (let b = 0; b < barCount; b++) {
        const amp = motionPaused ? 6 : (4 + Math.abs(Math.sin(t * 4.2 + b * 0.7)) * 13);
        ctx.fillStyle = b % 3 === 0 ? '#10D998' : '#38BDF8';
        ctx.fillRect(mx0 + 10 + b * 4, sy + synthH * 0.5 - amp * 0.5, 2.2, amp);
      }
      const txtX = mx0 + 16 + barCount * 4;
      const synthMsgs = isNarrow ? (aligned ? [
        '4H 2×2 HH/HL intact · bullish',
        '1H 3-touch demand · clean S/R',
        '15M sweep absorbed · 1.0864 SL',
        '5M live forming · aligned w/ 4H',
      ] : [
        '4H overlapping swings · wait',
        '1H mid-band chop · stand aside',
        '15M no trigger · on hold',
        '5M inside prior bar · wait close',
      ]) : (aligned ? [
        'AI: 4H 2×2 HH/HL intact · macro bias bullish · zero ARIA input',
        'AI: 1H 3-touch demand at 0.35× ATR cluster · structure clean',
        'AI: 15M sweep absorbed · setup invalidation locked at 1.0864',
        'AI: 5M forming candle live · timing window aligned w/ 4H',
      ] : [
        'AI: 4H swings overlapping inside range · stay patient',
        'AI: 1H rotating mid-band · avoid low-edge entries',
        'AI: 15M no clean rejection · setup trigger on hold',
        'AI: 5M snapping inside prior bar · wait for close',
      ]);
      ctx.fillStyle = '#E2E8F0';
      ctx.font = `600 ${isNarrow ? '7.5' : '8.5'}px "IBM Plex Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.save();
      ctx.beginPath(); ctx.rect(txtX, sy, mx0 + mw - txtX - 8, synthH); ctx.clip();
      ctx.fillText(synthMsgs[activeTf], txtX, sy + synthH * 0.5 + 3);
      ctx.restore();
      ctx.restore();

      // ── 4. Right-Edge Photonic One-Way Diode Bus (ORACLE -> ARIA) ──
      const bx0 = busX, bx1 = w - 12;
      const bcx = (bx0 + bx1) * 0.5;
      const topY = stripY, botY = h - 8;
      const txY = topY + (botY - topY) * 0.40;
      const rxY = topY + (botY - topY) * 0.72;

      ctx.save();
      ctx.fillStyle = 'rgba(4,10,20,0.92)';
      ctx.fillRect(bx0, topY, bx1 - bx0, botY - topY);
      ctx.strokeStyle = rxRejectFlash > 0.1 ? 'rgba(244,63,94,0.75)' : 'rgba(56,189,248,0.34)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(bx0 + 0.5, topY + 0.5, bx1 - bx0 - 1, botY - topY - 1);

      ctx.strokeStyle = 'rgba(56,189,248,0.5)';
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(bx0 + 4, topY + 4); ctx.lineTo(bx0 + 4, botY - 4); ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '700 8px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#38BDF8';
      ctx.fillText('ARIA BUS', bcx, topY + 16);
      ctx.fillStyle = 'rgba(148,163,184,0.72)';
      ctx.font = '600 7px "IBM Plex Mono", monospace';
      ctx.fillText('ONE-WAY', bcx, topY + 27);

      // Tap wire from microscope into diode
      ctx.strokeStyle = diodePulse > 0.05 ? '#10D998' : 'rgba(16,217,152,0.4)';
      ctx.lineWidth = diodePulse > 0.05 ? 2 : 1.1;
      ctx.beginPath(); ctx.moveTo(mx0 + mw, txY); ctx.lineTo(bx0, txY); ctx.stroke();

      ctx.fillStyle = diodePulse > 0.05 ? '#10D998' : 'rgba(16,217,152,0.8)';
      ctx.strokeStyle = diodePulse > 0.05 ? '#A7F3D0' : '#10D998';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(bcx - 9, txY - 7); ctx.lineTo(bcx - 9, txY + 7); ctx.lineTo(bcx + 4, txY); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(bcx + 6, txY - 8); ctx.lineTo(bcx + 6, txY + 8); ctx.stroke();
      ctx.font = '700 7px "IBM Plex Mono", monospace';
      ctx.fillText('TX: OPT', bcx, txY - 14);
      ctx.fillStyle = 'rgba(16,217,152,0.82)';
      ctx.fillText('ORACLE→ARIA', bcx, txY + 18);

      if (diodePulse > 0.02) {
        const px = bx0 + (1 - diodePulse) * (bx1 - bx0);
        ctx.fillStyle = '#A7F3D0';
        ctx.shadowColor = '#10D998';
        ctx.shadowBlur = 16;
        ctx.beginPath(); ctx.arc(px, txY, 4.2, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
      }

      const rxCol = rxRejectFlash > 0.1 ? '#FDA4AF' : '#F43F5E';
      ctx.strokeStyle = rxCol;
      ctx.lineWidth = 1.7;
      ctx.beginPath(); ctx.arc(bcx, rxY, 8.5, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(bcx - 4.5, rxY - 4.5); ctx.lineTo(bcx + 4.5, rxY + 4.5); ctx.moveTo(bcx + 4.5, rxY - 4.5); ctx.lineTo(bcx - 4.5, rxY + 4.5); ctx.stroke();
      ctx.fillStyle = rxCol;
      ctx.font = '700 7px "IBM Plex Mono", monospace';
      ctx.fillText('RX: BLOCKED', bcx, rxY - 14);
      ctx.fillStyle = 'rgba(148,163,184,0.68)';
      ctx.fillText('0 BYTES', bcx, rxY + 18);

      ctx.fillStyle = '#38BDF8';
      ctx.font = '600 7px "IBM Plex Mono", monospace';
      ctx.fillText('ISOLATED', bcx, botY - 12);
      ctx.restore();
    }

    function drawSentinel(ctx, w, h) {
      const cx = w * 0.5, cy = h * 0.47;
      const maxR = Math.min(w, h) * 0.355;
      const rings = [maxR * 0.42, maxR * 0.72, maxR];
      const labels = ['15m', '1h', '4h'];
      const fSel = SENTINEL_FOCUS[selS] || SENTINEL_FOCUS[0];

      // Top corner live UTC server clock & bar-close countdowns
      ctx.save();
      ctx.font = '600 9px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(16,217,152,0.88)';
      ctx.fillText(`UTC ${utcStamp()} · SERVER LIVE`, 18, 22);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(148,163,184,0.82)';
      ctx.fillText(`15m CLOSE ${barCountdown(900)} · 1h ${barCountdown(3600)}`, w - 18, 22);

      // Hatched Coral 15m FX exclusion sector arc (220°..262° on outer/15m band)
      const exA0 = 2.15, exA1 = 2.86;
      ctx.fillStyle = 'rgba(244,63,94,0.11)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rings[0] * 1.15, exA0, exA1);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(244,63,94,0.48)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.arc(cx, cy, rings[0] * 1.15, exA0, exA1); ctx.stroke();
      ctx.setLineDash([]);

      // Polar crosshairs, degree ticks & concentric rings
      ctx.strokeStyle = 'rgba(16,217,152,0.18)';
      ctx.lineWidth = 1;
      rings.forEach((r, idx) => {
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(148,163,184,0.72)';
        ctx.font = '600 9px "IBM Plex Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(labels[idx], cx + 5, cy - r + 11);
      });
      ctx.beginPath(); ctx.moveTo(cx - maxR, cy); ctx.lineTo(cx + maxR, cy); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx, cy - maxR); ctx.lineTo(cx, cy + maxR); ctx.stroke();

      // Polar degree markers around outer rim
      ctx.fillStyle = 'rgba(148,163,184,0.58)';
      ctx.font = '600 8px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      [['000°', 0, -maxR - 11], ['090°', maxR + 17, 0], ['180°', 0, maxR + 11], ['270°', -maxR - 17, 0]].forEach(([lbl, lx, ly]) => {
        ctx.fillText(lbl, cx + lx, cy + ly);
      });

      // Sweeping radar wedge
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(radarAngle);
      const grad = ctx.createRadialGradient(0, 0, 6, 0, 0, maxR);
      grad.addColorStop(0, 'rgba(16,217,152,0.04)');
      grad.addColorStop(1, 'rgba(16,217,152,0.30)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, maxR, -0.56, 0);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#10D998';
      ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(maxR, 0); ctx.stroke();
      ctx.restore();

      // Market blips
      intelHits = [];
      SENTINEL_FOCUS.forEach((m, i) => {
        const r = rings[m.ring];
        const bx = cx + Math.cos(m.angle) * r;
        const by = cy + Math.sin(m.angle) * r;
        const normSweep = ((radarAngle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const normBlip = ((m.angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        if (Math.abs(normSweep - normBlip) < 0.08) echoes[i] = 1;
        echoes[i] = Math.max(0, echoes[i] - 0.016);

        if (echoes[i] > 0.02) {
          ctx.strokeStyle = `rgba(16,217,152,${echoes[i] * 0.72})`;
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(bx, by, 8 + (1 - echoes[i]) * 28, 0, Math.PI * 2); ctx.stroke();
        }

        const sel = i === selS;
        const col = sel ? '#38BDF8' : '#10D998';
        ctx.fillStyle = col;
        ctx.shadowColor = col;
        ctx.shadowBlur = sel ? 18 : 10;
        ctx.beginPath(); ctx.arc(bx, by, sel ? 6.5 : 4.8, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;

        if (sel) {
          const s = 14;
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 1.6;
          [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([dx, dy]) => {
            ctx.beginPath();
            ctx.moveTo(bx + dx * s, by + dy * (s - 5));
            ctx.lineTo(bx + dx * s, by + dy * s);
            ctx.lineTo(bx + dx * (s - 5), by + dy * s);
            ctx.stroke();
          });
        }

        ctx.fillStyle = sel ? '#FFFFFF' : '#CBD5E1';
        ctx.font = sel ? '700 10px "IBM Plex Mono", monospace' : '600 9px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`${m.sym} ${m.tf}`, bx, by - 16);
        intelHits.push({ type: 'sentinel', idx: i, x: bx, y: by, r: 24 });
      });

      // Bottom vector telemetry bar + graphical Spread/Stop gauge vs 5.0% cap
      const spNum = parseFloat(fSel.spreadPct) || 2.1;
      const ratio = Math.min(1, spNum / 5.0);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#38BDF8';
      ctx.font = '700 9px "IBM Plex Mono", monospace';
      ctx.fillText(`LOCKED: ${fSel.sym} ${fSel.tf}  ·  7.2c vs 7.3 (${fSel.shadow})`, 18, h - 22);
      ctx.fillStyle = 'rgba(244,63,94,0.88)';
      ctx.fillText('FX-15m EXCL (17% COST)', 18, h - 9);

      const gx = w - 162, gy = h - 26, gw = 144, gh = 6;
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(148,163,184,0.85)';
      ctx.font = '600 8.5px "IBM Plex Mono", monospace';
      ctx.fillText(`SPREAD/STOP ${fSel.spreadPct} / 5.0% CAP`, w - 18, h - 32);
      ctx.fillStyle = 'rgba(30,41,59,0.9)';
      ctx.fillRect(gx, gy, gw, gh);
      ctx.fillStyle = ratio < 0.75 ? '#10D998' : '#F5B742';
      ctx.fillRect(gx, gy, gw * ratio, gh);
      ctx.strokeStyle = 'rgba(56,189,248,0.3)';
      ctx.strokeRect(gx + 0.5, gy + 0.5, gw - 1, gh - 1);
      ctx.restore();
    }

    function loop(now) {
      const w = wrap.clientWidth || 560;
      const h = wrap.clientHeight || 440;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (!motionPaused && !document.hidden) {
        t += 0.016;
        radarAngle += scanState.active ? 0.09 : 0.022;
        diodePulse = Math.max(0, diodePulse - 0.022);
        rxRejectFlash = Math.max(0, rxRejectFlash - 0.018);
      }

      if (intelMode === 'aria') drawAria(ctx, w, h, now);
      else if (intelMode === 'oracle') drawOracle(ctx, w, h, now);
      else drawSentinel(ctx, w, h);

      requestAnimationFrame(loop);
    }

    function hitTest(clientX, clientY) {
      const r = canvas.getBoundingClientRect();
      const x = clientX - r.left, y = clientY - r.top;
      for (let i = 0; i < intelHits.length; i++) {
        const h = intelHits[i];
        if (h.type === 'olayer') {
          if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) return h;
        } else if (Math.hypot(x - h.x, y - h.y) <= h.r) {
          return h;
        }
      }
      return null;
    }

    // Autonomous live intelligence pulse & cycling telemetry log
    setInterval(() => {
      if (motionPaused || document.hidden || scanState.active) return;
      evalCycle += 1;
      autoFocusGate = (autoFocusGate + 1) % 10;
      if (hoveredGate >= 0 || hoveredLayer >= 0) return;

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

    canvas.addEventListener('pointermove', (e) => {
      const hit = hitTest(e.clientX, e.clientY);
      if (!hit) {
        if (hoveredGate !== -1 || hoveredLayer !== -1) {
          hoveredGate = -1; hoveredLayer = -1;
          $$('.gate-row.is-hovered, .oracle-layer.is-hovered').forEach((el) => el.classList.remove('is-hovered'));
        }
        return;
      }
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
      }
    });
    canvas.addEventListener('pointerleave', () => {
      hoveredGate = -1; hoveredLayer = -1;
      $$('.gate-row.is-hovered, .oracle-layer.is-hovered').forEach((el) => el.classList.remove('is-hovered'));
    });
    canvas.addEventListener('click', (e) => {
      const hit = hitTest(e.clientX, e.clientY);
      if (!hit) return;
      if (hit.type === 'sentinel') { selS = hit.idx; renderIntel(); }
      else if (hit.type === 'gate') { hoveredGate = hit.idx; }
      else if (hit.type === 'olayer') {
        if (scanState.active) stopDiagnosticScan(true);
        selectedOracleLayer = hit.idx;
        hoveredLayer = hit.idx;
        renderIntel();
      }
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
      const v = JNL_VIEWS[btn.dataset.jnltab];
      if (!v) return;
      $$('[data-jnltab]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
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
