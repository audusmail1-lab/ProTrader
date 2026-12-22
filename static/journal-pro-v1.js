/* PROTrader Journal Pro Engine & UI (window.JPRO)
   - Edge Score (0–100, 5-axis SVG Radar + weakest-pillar prescription)
   - True Candle-Reconstructed MAE / MFE + Exit Efficiency Scatter + Giveback
   - Interactive What-If Equity Simulator
   - Custom Playbooks (templates, scorecards, A+ vs Off-Plan split) + Missed Trades
   - Academy Mentor Mode (cohort dashboard, read-only inspection, inline feedback)
   - Universal MT4 / MT5 / cTrader / CSV Statement Importer (server + guest fallback)
   Security: zero inline onclick handlers; every interpolated string is escaped. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.JPRO = api;
}(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const PB_KEY = 'protrader.jpro.playbooks.v1';
  const MS_KEY = 'protrader.jpro.missed.v1';
  const IMP_KEY = 'protrader.jpro.imports.v1';
  const EXC_KEY = 'protrader.jpro.excursions.v1';
  const TK_KEY = 'protrader.jpro.ticketpb.v1';

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const rTxt = (r, dp = 2) => r == null || !Number.isFinite(r) ? '—' : (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r).toFixed(dp) + 'R';
  const money = c => {
    const a = Math.abs(Math.round(c || 0));
    const s = Math.floor(a / 100).toLocaleString('en-US') + '.' + String(a % 100).padStart(2, '0');
    return (c > 0 ? '+$' : c < 0 ? '−$' : '$') + s;
  };
  const lsGet = (k, fb) => {
    try { if (typeof localStorage === 'undefined') return fb; const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? fb : v; } catch (_) { return fb; }
  };
  const lsSet = (k, v) => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(k, JSON.stringify(v)); } catch (_) {}
  };

  /* ── Built-in Starter Playbook Templates ────────────────────────────────── */
  const TEMPLATES = [
    {
      id: 'tpl_ict_fvg',
      name: 'ICT London FVG Retest',
      description: 'HTF liquidity sweep followed by displacement and entry on the 5M/15M Fair Value Gap retest during London session.',
      timeframe: '15M',
      markets: ['EUR/USD', 'GBP/USD', 'XAU/USD'],
      sessions: ['London'],
      minRR: 2.0,
      color: 'emerald',
      rules: [
        { id: 'r1', text: 'HTF bias aligned (1H / 4H structure)', required: true },
        { id: 'r2', text: 'Asian session high or low swept', required: true },
        { id: 'r3', text: 'Displacement candle closed with FVG', required: true },
        { id: 'r4', text: 'Risk <= 1% & no red-folder news in 15m', required: true },
        { id: 'r5', text: 'Target >= 2R at opposing liquidity pool', required: true },
      ],
    },
    {
      id: 'tpl_bos_ob',
      name: 'BOS + Order Block Continuation',
      description: 'Clean Break of Structure with pullback into the unmitigated origin Order Block in discount/premium.',
      timeframe: '1H',
      markets: ['XAU/USD', 'BTC/USD', 'US Tech 100'],
      sessions: ['London', 'New York'],
      minRR: 2.5,
      color: 'blue',
      rules: [
        { id: 'r1', text: 'Confirmed BOS by candle close', required: true },
        { id: 'r2', text: 'Entry inside 50–79% OTE discount/premium', required: true },
        { id: 'r3', text: 'Origin Order Block unmitigated', required: true },
        { id: 'r4', text: 'Stop placed beyond OB invalidation wick', required: true },
        { id: 'r5', text: 'Planned R:R at least 2.5:1', required: true },
      ],
    },
    {
      id: 'tpl_liq_sweep',
      name: 'HTF Liquidity Sweep Reversal',
      description: 'Fade stop-runs above/below equal highs/lows or PDH/PDL after a lower-TF CHoCH confirmation.',
      timeframe: '5M',
      markets: ['XAU/USD', 'EUR/USD', 'GBP/JPY'],
      sessions: ['New York'],
      minRR: 2.0,
      color: 'amber',
      rules: [
        { id: 'r1', text: 'Equal highs/lows or PDH/PDL swept', required: true },
        { id: 'r2', text: 'Lower-TF CHoCH confirms rejection', required: true },
        { id: 'r3', text: 'Spread <= 10% of stop distance', required: true },
        { id: 'r4', text: 'Entry taken without chasing candle', required: true },
      ],
    },
  ];

  const MISSED_REASONS = ['Hesitated', 'Away from screen', 'Missed limit', 'Spread / news', 'Distracted', 'Early cancel', 'Other'];
  const GRADES = ['A+', 'A', 'B', 'C', 'F'];
  const RATINGS = ['Excellent', 'Good', 'Needs work', 'Rule breach', 'Note'];

  /* ── 1. Edge Score (0–100) + 5-Axis Radar ───────────────────────────────── */
  function computeEdgeScore(list, habits) {
    const arr = Array.isArray(list) ? list : [];
    const n = arr.length;
    if (!n) {
      return {
        score: 0, grade: '—', n: 0,
        axes: [
          { key: 'winRate', label: 'Win Rate', value: 0, detail: 'No trades yet' },
          { key: 'pf', label: 'Profit Factor', value: 0, detail: 'No trades yet' },
          { key: 'expectancy', label: 'Expectancy', value: 0, detail: 'No trades yet' },
          { key: 'discipline', label: 'Rule Discipline', value: 0, detail: 'No trades yet' },
          { key: 'efficiency', label: 'Exit Efficiency', value: 0, detail: 'No trades yet' },
        ],
        weakest: null,
        prescription: 'Close at least 5 trades (or import a broker statement) to unlock your Edge Score.',
      };
    }
    const wins = arr.filter(p => p.c > 0);
    const losses = arr.filter(p => p.c < 0);
    const winPct = (wins.length / n) * 100;
    const winScore = Math.round(clamp((winPct / 65) * 100, 0, 100));

    const grossW = wins.reduce((s, p) => s + p.c, 0);
    const grossL = Math.abs(losses.reduce((s, p) => s + p.c, 0));
    const pf = grossL > 0 ? grossW / grossL : (grossW > 0 ? 3.5 : 0);
    const pfScore = Math.round(clamp((pf / 2.5) * 100, 0, 100));

    const withR = arr.filter(p => p.r != null && Number.isFinite(p.r));
    const avgR = withR.length ? withR.reduce((s, p) => s + p.r, 0) / withR.length : (grossW - grossL) / Math.max(100, n * 100);
    const expScore = Math.round(clamp(((avgR + 0.5) / 1.3) * 100, 0, 100));

    const RULE_IDS = ['revenge', 'sizeup', 'repeat', 'overcap', 'outside', 'nostop', 'widen'];
    const cleanTrades = arr.filter(p => !p.flags || !RULE_IDS.some(id => p.flags.has ? p.flags.has(id) : (Array.isArray(p.flags) && p.flags.includes(id))));
    const discPct = (cleanTrades.length / n) * 100;
    const discScore = Math.round(clamp(discPct, 0, 100));

    const eff = computeExitEfficiency(arr);
    let effScore = 50;
    if (eff.covered > 0 && eff.avgCapturePct != null) {
      effScore = Math.round(clamp(eff.avgCapturePct, 0, 100));
    } else if (withR.length) {
      const wR = withR.filter(p => p.r > 0);
      const lR = withR.filter(p => p.r < 0);
      const avgWR = wR.length ? wR.reduce((s, p) => s + p.r, 0) / wR.length : 0;
      const avgLR = lR.length ? Math.abs(lR.reduce((s, p) => s + p.r, 0) / lR.length) : 1;
      effScore = Math.round(clamp((avgWR / Math.max(0.5, avgLR)) * 45, 0, 100));
    }

    const total = Math.round(
      winScore * 0.18 +
      pfScore * 0.24 +
      expScore * 0.22 +
      discScore * 0.22 +
      effScore * 0.14
    );
    const grade = total >= 88 ? 'A+' : total >= 78 ? 'A' : total >= 65 ? 'B' : total >= 50 ? 'C' : 'D';
    const axes = [
      { key: 'winRate', label: 'Win Rate', value: winScore, detail: `${Math.round(winPct)}% (${wins.length}/${n})` },
      { key: 'pf', label: 'Profit Factor', value: pfScore, detail: grossL > 0 ? pf.toFixed(2) : (grossW > 0 ? '∞' : '0.00') },
      { key: 'expectancy', label: 'Expectancy', value: expScore, detail: withR.length ? rTxt(avgR, 2) + ' / trade' : money((grossW - grossL) / n) + ' / trade' },
      { key: 'discipline', label: 'Rule Discipline', value: discScore, detail: `${cleanTrades.length}/${n} clean` },
      { key: 'efficiency', label: 'Exit Efficiency', value: effScore, detail: eff.avgCapturePct != null ? `${eff.avgCapturePct}% captured` : 'Hydrate candles for MAE/MFE' },
    ];
    const weakest = axes.slice().sort((a, b) => a.value - b.value)[0];
    const RX = {
      winRate: 'Tighten entry selectivity — take only setups hitting ≥80% of your Playbook rules.',
      pf: 'Cut losers strictly at 1R and stop closing winners before 1.5R.',
      expectancy: 'Check your worst 2-hour block & pairs in Stats and drop negative-expectancy setups.',
      discipline: 'Focus on eliminating your #1 flagged habit in Habits (revenge re-entry, no-stop, or over-risk).',
      efficiency: 'Run "Reconstruct MAE/MFE" below to see whether early exits or wide stops are leaking R.',
    };
    const costlyHabit = Array.isArray(habits) ? habits.find(h => h && h.status === 'Likely real' && h.rNet < 0) : null;
    const prescription = costlyHabit && weakest.key === 'discipline'
      ? `Your #1 leak is "${costlyHabit.id}" (${rTxt(costlyHabit.rNet, 1)}). Fixing it lifts your Edge Score fastest.`
      : RX[weakest.key];
    return { score: total, grade, n, axes, weakest, prescription, pf: grossL > 0 ? +pf.toFixed(2) : null, avgR: withR.length ? +avgR.toFixed(2) : null };
  }

  function radarSVG(edge) {
    const cx = 100, cy = 100, R = 68, axes = edge.axes;
    const pt = (i, frac) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
      return [cx + Math.cos(a) * R * frac, cy + Math.sin(a) * R * frac];
    };
    const poly = frac => axes.map((_, i) => pt(i, frac).map(n => n.toFixed(1)).join(',')).join(' ');
    const dataPoly = axes.map((ax, i) => pt(i, clamp(ax.value / 100, 0.06, 1)).map(n => n.toFixed(1)).join(',')).join(' ');
    let s = '<svg viewBox="0 0 200 200" role="img" aria-label="Edge Score 5-axis radar">';
    [0.25, 0.5, 0.75, 1].forEach(f => {
      s += `<polygon points="${poly(f)}" fill="none" stroke="rgba(21,33,30,.12)" stroke-width="1"/>`;
    });
    axes.forEach((ax, i) => {
      const [x, y] = pt(i, 1);
      const [lx, ly] = pt(i, 1.24);
      const anchor = Math.abs(lx - cx) < 10 ? 'middle' : lx > cx ? 'start' : 'end';
      s += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(21,33,30,.12)" stroke-width="1"/>`;
      s += `<text x="${lx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" text-anchor="${anchor}" font-size="9.5" font-weight="700" fill="#15211e">${esc(ax.label.split(' ')[0])}</text>`;
    });
    s += `<polygon points="${dataPoly}" fill="rgba(8,153,129,.22)" stroke="#089981" stroke-width="2.2"/>`;
    axes.forEach((ax, i) => {
      const [dx, dy] = pt(i, clamp(ax.value / 100, 0.06, 1));
      s += `<circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="3.4" fill="#05443a"/>`;
    });
    return s + '</svg>';
  }

  /* ── 2. MAE / MFE & Exit Efficiency ─────────────────────────────────────── */
  function computeExitEfficiency(list) {
    const arr = Array.isArray(list) ? list : [];
    const cov = arr.filter(p => p.mfeR != null && Number.isFinite(p.mfeR) && p.maeR != null && Number.isFinite(p.maeR));
    if (!cov.length) {
      return {
        covered: 0, total: arr.length,
        avgMfeR: null, avgMaeR: null, avgCapturePct: null,
        avgGivebackR: null, totalGivebackUsd: 0, stopStressPct: null,
        earlyMissedTp: 0, points: [],
        insight: 'Tap "Reconstruct MAE/MFE" to compute exact peak profit and heat for every closed trade from candles.',
      };
    }
    const avgMfeR = cov.reduce((s, p) => s + Math.max(0, p.mfeR), 0) / cov.length;
    const avgMaeR = cov.reduce((s, p) => s + Math.min(0, p.maeR), 0) / cov.length;
    const wins = cov.filter(p => p.r != null && p.r > 0 && p.mfeR > 0.05);
    const avgCapturePct = wins.length
      ? Math.round(clamp((wins.reduce((s, p) => s + clamp(p.r / Math.max(0.05, p.mfeR), 0, 1.15), 0) / wins.length) * 100, 0, 100))
      : null;
    const avgGivebackR = wins.length ? wins.reduce((s, p) => s + Math.max(0, p.mfeR - p.r), 0) / wins.length : null;
    const totalGivebackUsd = wins.reduce((s, p) => {
      const gb = Math.max(0, p.mfeR - p.r);
      return s + (p.risk0 ? gb * p.risk0 : 0);
    }, 0);
    const stopStressPct = Math.round(Math.abs(avgMaeR) * 100);
    const earlyMissedTp = cov.filter(p => p.r != null && p.sl0 != null && p.tp0 != null && p.mfeR >= (Math.abs(p.tp0 - p.entry) / Math.max(1e-9, Math.abs(p.entry - p.sl0))) * 0.95 && p.r < (Math.abs(p.tp0 - p.entry) / Math.max(1e-9, Math.abs(p.entry - p.sl0))) * 0.7).length;
    let insight = `Winners capture ${avgCapturePct != null ? avgCapturePct + '%' : '—'} of their peak favourable move.`;
    if (avgCapturePct != null && avgCapturePct < 55) insight = `Exits are leaving money on the table (${rTxt(avgGivebackR, 2)} avg giveback on winners). Consider trailing behind structure or scaling 50% at 1.5R.`;
    else if (stopStressPct > 75) insight = `Avg drawdown inside trades is ${stopStressPct}% of 1R — entries are taking heavy heat; wait for confirmation or tighten entry zone.`;
    else if (wins.length && avgMfeR > 2.0 && avgCapturePct >= 65) insight = `Strong exit timing: capturing ${avgCapturePct}% of peak moves with controlled heat (${stopStressPct}% of 1R).`;
    return {
      covered: cov.length,
      total: arr.length,
      avgMfeR: +avgMfeR.toFixed(2),
      avgMaeR: +avgMaeR.toFixed(2),
      avgCapturePct,
      avgGivebackR: avgGivebackR != null ? +avgGivebackR.toFixed(2) : null,
      totalGivebackUsd: Math.round(totalGivebackUsd * 100),
      stopStressPct,
      earlyMissedTp,
      points: cov.map(p => ({ key: p.key, pair: p.pair, maeR: p.maeR, mfeR: p.mfeR, r: p.r, win: p.c > 0 })),
      insight,
    };
  }

  function scatterSVG(eff) {
    const W = 320, H = 180, L = 34, R = 12, T = 12, B = 24;
    if (!eff.points.length) {
      return `<svg viewBox="0 0 ${W} ${H}"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-size="11.5" fill="#5d6b67">No MAE/MFE data yet — tap Reconstruct</text></svg>`;
    }
    const maxMae = Math.max(1.2, ...eff.points.map(p => Math.abs(Math.min(0, p.maeR))));
    const maxMfe = Math.max(2.0, ...eff.points.map(p => Math.max(0, p.mfeR)));
    const x = mae => L + (clamp(Math.abs(Math.min(0, mae)), 0, maxMae) / maxMae) * (W - L - R);
    const y = mfe => T + (1 - clamp(Math.max(0, mfe), 0, maxMfe) / maxMfe) * (H - T - B);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="MAE vs MFE scatter plot">`;
    // 1R vertical heat line
    const x1 = x(-1);
    s += `<line x1="${x1.toFixed(1)}" x2="${x1.toFixed(1)}" y1="${T}" y2="${H - B}" stroke="rgba(242,54,69,.35)" stroke-dasharray="3 3"/>`;
    s += `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="rgba(21,33,30,.22)"/>`;
    s += `<line x1="${L}" x2="${L}" y1="${T}" y2="${H - B}" stroke="rgba(21,33,30,.22)"/>`;
    // 1R/2R reference lines
    [1, 2].forEach(rv => {
      if (rv <= maxMfe) {
        const yv = y(rv);
        s += `<line x1="${L}" x2="${W - R}" y1="${yv.toFixed(1)}" y2="${yv.toFixed(1)}" stroke="rgba(8,153,129,.18)" stroke-dasharray="3 3"/>`;
        s += `<text x="${L - 5}" y="${(yv + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#5d6b67">+${rv}R</text>`;
      }
    });
    s += `<text x="${W / 2}" y="${H - 5}" text-anchor="middle" font-size="9.5" fill="#5d6b67">MAE (Heat against position, −R)</text>`;
    s += `<text x="${x1.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="8.5" fill="#f23645">−1R</text>`;
    eff.points.forEach(p => {
      const col = p.win ? '#089981' : '#f23645';
      s += `<circle cx="${x(p.maeR).toFixed(1)}" cy="${y(p.mfeR).toFixed(1)}" r="4.2" fill="${col}" fill-opacity="0.72" stroke="#fff" stroke-width="0.9"><title>${esc(p.pair)}: MAE ${rTxt(p.maeR, 2)}, MFE ${rTxt(p.mfeR, 2)}, Final ${rTxt(p.r, 2)}</title></circle>`;
    });
    return s + '</svg>';
  }

  /* ── 3. Interactive What-If Simulator ───────────────────────────────────── */
  function simulateWhatIf(list, opts) {
    const o = Object.assign({ maxLossR: null, maxDailyLosses: null, stripHabits: false, onlyAPlus: false, fixedTargetR: null }, opts || {});
    const sorted = (Array.isArray(list) ? list : []).slice().sort((a, b) => a.closeTime - b.closeTime);
    const RULE_IDS = ['revenge', 'sizeup', 'repeat', 'overcap', 'outside', 'nostop', 'widen'];
    const dayLossCount = new Map();
    const dayKeyOf = ms => {
      const d = new Date(ms || 0);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    };
    let actualC = 0, simC = 0, actualR = 0, simR = 0, affected = 0, skipped = 0;
    const actualCurve = [0], simCurve = [0];
    sorted.forEach(p => {
      const c = p.c || 0;
      const r = p.r != null && Number.isFinite(p.r) ? p.r : null;
      actualC += c;
      if (r != null) actualR += r;
      actualCurve.push(actualC);

      const dk = dayKeyOf(p.closeTime);
      const prevLoss = dayLossCount.get(dk) || 0;
      let sc = c, sr = r, skip = false, changed = false;

      if (o.maxDailyLosses != null && prevLoss >= o.maxDailyLosses) {
        skip = true; changed = true;
      }
      if (!skip && o.stripHabits && p.flags) {
        const has = RULE_IDS.some(id => p.flags.has ? p.flags.has(id) : (Array.isArray(p.flags) && p.flags.includes(id)));
        if (has) { skip = true; changed = true; }
      }
      if (!skip && o.onlyAPlus) {
        const comp = p._compliancePct;
        const okGrade = p.grade === 'A+' || p.grade === 'A' || (comp != null && comp >= 80);
        if (!okGrade) { skip = true; changed = true; }
      }
      if (!skip && o.fixedTargetR != null && p.mfeR != null && Number.isFinite(p.mfeR)) {
        const tgt = Number(o.fixedTargetR);
        if (p.mfeR >= tgt && (sr == null || sr < tgt)) {
          sr = tgt;
          sc = p.risk0 ? Math.round(tgt * p.risk0 * 100) : Math.max(sc, Math.round(Math.abs(c) * (tgt / Math.max(0.5, Math.abs(r || 1)))));
          changed = true;
        }
      }
      if (!skip && o.maxLossR != null && sr != null && sr < -Number(o.maxLossR)) {
        const cap = -Number(o.maxLossR);
        sr = cap;
        sc = p.risk0 ? Math.round(cap * p.risk0 * 100) : Math.round(c * (cap / r));
        changed = true;
      }
      if (skip) { sc = 0; sr = null; skipped++; }
      else {
        if (sc < 0) dayLossCount.set(dk, prevLoss + 1);
      }
      if (changed) affected++;
      simC += sc;
      if (sr != null) simR += sr;
      simCurve.push(simC);
    });
    return {
      actualC, simC, deltaC: simC - actualC,
      actualR: +actualR.toFixed(2), simR: +simR.toFixed(2), deltaR: +(simR - actualR).toFixed(2),
      actualCurve, simCurve, affected, skipped, n: sorted.length,
    };
  }

  function whatIfSVG(sim) {
    const W = 440, H = 170, L = 52, R = 14, T = 12, B = 20;
    const all = sim.actualCurve.concat(sim.simCurve);
    const lo = Math.min(0, ...all), hi = Math.max(0, ...all), span = (hi - lo) || 100;
    const N = Math.max(1, sim.actualCurve.length - 1);
    const x = i => L + (i / N) * (W - L - R);
    const y = c => T + ((hi - c) / span) * (H - T - B);
    const path = arr => arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="What-If equity comparison">`;
    s += `<line x1="${L}" x2="${W - R}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="rgba(21,33,30,.2)" stroke-dasharray="3 3"/>`;
    [hi, 0, lo].forEach(v => {
      s += `<text x="${L - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#5d6b67">${money(v).replace('+', '').replace(/\.00$/, '')}</text>`;
    });
    s += `<path d="${path(sim.actualCurve)}" fill="none" stroke="#8fa09b" stroke-width="2" stroke-dasharray="4 3"/>`;
    s += `<path d="${path(sim.simCurve)}" fill="none" stroke="${sim.deltaC >= 0 ? '#089981' : '#f23645'}" stroke-width="2.6"/>`;
    return s + '</svg>';
  }

  /* ── 4. Candle-Reconstructed MAE / MFE Hydration ────────────────────────── */
  function excursionFromCandles(p, candles) {
    if (!p || !Array.isArray(candles) || !candles.length) return null;
    const openS = Math.floor(p.openTime / 1000), closeS = Math.ceil(p.closeTime / 1000);
    const gran = p.gran || 60;
    const inside = candles.filter(c => c.time >= openS - gran && c.time <= closeS + gran);
    if (!inside.length) return null;
    const hi = Math.max(p.entry, p.exit, ...inside.map(c => +c.high));
    const lo = Math.min(p.entry, p.exit, ...inside.map(c => +c.low));
    const up = p.side === 'buy';
    const d0 = p.sl0 != null ? Math.abs(p.entry - p.sl0) : 0;
    if (!d0) return null;
    const mfeR = (up ? hi - p.entry : p.entry - lo) / d0;
    const maeR = (up ? lo - p.entry : p.entry - hi) / d0;
    return { mx: hi, mn: lo, mfeR: +mfeR.toFixed(3), maeR: +maeR.toFixed(3), src: 'reconstructed from candles' };
  }

  function applyCachedExcursions(list) {
    const cache = lsGet(EXC_KEY, {});
    (list || []).forEach(p => {
      if (p.mfeR == null && cache[p.key] && Number.isFinite(cache[p.key].mfeR)) {
        p.mfeR = cache[p.key].mfeR;
        p.maeR = cache[p.key].maeR;
        p.mx = cache[p.key].mx;
        p.mn = cache[p.key].mn;
        p.mfeSrc = cache[p.key].src || 'cached candles';
      }
    });
  }

  async function hydrateExcursions(list, fetchCandlesFn, onProgress) {
    const cache = lsGet(EXC_KEY, {});
    const todo = (list || []).filter(p => p.mfeR == null && p.sl0 != null && p.openTime && p.closeTime);
    let done = 0, updated = 0;
    const workers = [0, 1].map(async () => {
      while (todo.length) {
        const p = todo.shift();
        try {
          const cs = p.candles !== undefined ? p.candles : await fetchCandlesFn(p);
          if (cs && cs.length) {
            p.candles = cs;
            const ex = excursionFromCandles(p, cs);
            if (ex) {
              p.mfeR = ex.mfeR; p.maeR = ex.maeR; p.mx = ex.mx; p.mn = ex.mn; p.mfeSrc = ex.src;
              cache[p.key] = ex;
              updated++;
            }
          }
        } catch (_) {}
        done++;
        if (typeof onProgress === 'function') onProgress(done, updated);
      }
    });
    await Promise.all(workers);
    // Keep cache bounded to 1000 trades
    const keys = Object.keys(cache);
    if (keys.length > 1000) keys.slice(0, keys.length - 1000).forEach(k => delete cache[k]);
    lsSet(EXC_KEY, cache);
    return { updated, done };
  }

  /* ── 5. Playbooks Scorecard & Compliance ────────────────────────────────── */
  function complianceOf(p, pbMap) {
    if (!p || !p.playbookId || !pbMap[p.playbookId]) return null;
    const pb = pbMap[p.playbookId];
    const req = (pb.rules || []).filter(r => r.required !== false);
    if (!req.length) return 100;
    const checked = new Set(Array.isArray(p.checkedRules) ? p.checkedRules : []);
    const hit = req.filter(r => checked.has(r.id)).length;
    return Math.round((hit / req.length) * 100);
  }

  function scorePlaybooks(playbooks, positions, missed) {
    const pbs = Array.isArray(playbooks) ? playbooks : [];
    const pos = Array.isArray(positions) ? positions : [];
    const ms = Array.isArray(missed) ? missed : [];
    const pbMap = Object.fromEntries(pbs.map(p => [p.id, p]));
    pos.forEach(p => { p._compliancePct = complianceOf(p, pbMap); });
    return pbs.map(pb => {
      const trades = pos.filter(p => p.playbookId === pb.id);
      const wins = trades.filter(p => p.c > 0);
      const losses = trades.filter(p => p.c < 0);
      const gw = wins.reduce((s, p) => s + p.c, 0);
      const gl = Math.abs(losses.reduce((s, p) => s + p.c, 0));
      const withR = trades.filter(p => p.r != null);
      const avgR = withR.length ? withR.reduce((s, p) => s + p.r, 0) / withR.length : null;
      const comps = trades.map(p => complianceOf(p, pbMap)).filter(v => v != null);
      const avgComp = comps.length ? Math.round(comps.reduce((a, b) => a + b, 0) / comps.length) : null;
      const aPlus = trades.filter(p => (complianceOf(p, pbMap) || 0) >= 80);
      const offPlan = trades.filter(p => (complianceOf(p, pbMap) || 0) < 80);
      const myMissed = ms.filter(m => m.playbookId === pb.id);
      const missedR = myMissed.reduce((s, m) => s + (Number.isFinite(+m.estimatedR) ? +m.estimatedR : 0), 0);
      return {
        pb,
        count: trades.length,
        wins: wins.length,
        losses: losses.length,
        winRate: trades.length ? Math.round((wins.length / trades.length) * 100) : null,
        pf: gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : null),
        avgR: avgR != null ? +avgR.toFixed(2) : null,
        netC: trades.reduce((s, p) => s + p.c, 0),
        avgCompliance: avgComp,
        aPlusCount: aPlus.length,
        aPlusNetC: aPlus.reduce((s, p) => s + p.c, 0),
        offPlanCount: offPlan.length,
        offPlanNetC: offPlan.reduce((s, p) => s + p.c, 0),
        missedCount: myMissed.length,
        missedR: +missedR.toFixed(2),
      };
    });
  }

  /* ── 6. Client-side CSV / HTML fallback parser for Guest imports ────────── */
  function parseClientImport(filename, content) {
    const text = String(content || '').trim();
    if (!text) return { format: 'unknown', trades: [] };
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return { format: 'csv', trades: [] };
    const delim = lines[0].includes(';') ? ';' : lines[0].includes('\t') ? '\t' : ',';
    const split = line => {
      const out = []; let cur = '', q = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') { q = !q; continue; }
        if (ch === delim && !q) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
      }
      out.push(cur.trim());
      return out;
    };
    const headers = split(lines[0]).map(h => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
    const idx = (...keys) => {
      for (const k of keys) { const i = headers.findIndex(h => h === k || h.includes(k)); if (i >= 0) return i; }
      return -1;
    };
    const cSym = idx('symbol', 'pair', 'instrument', 'market');
    const cSide = idx('opening direction', 'direction', 'side', 'type');
    const cVol = idx('volume', 'lots', 'quantity', 'size');
    const cEntry = idx('entry price', 'open price', 'entry');
    const cExit = idx('closing price', 'close price', 'exit price', 'exit');
    const cPnl = idx('net usd', 'net profit', 'profit', 'pnl', 'net');
    const cOpen = idx('open time', 'opening time', 'entry time');
    const cClose = idx('close time', 'closing time', 'exit time', 'time', 'date');
    const cSl = idx('stop loss', 'sl');
    const cTp = idx('take profit', 'tp');
    if (cSym < 0 || cSide < 0 || cEntry < 0 || cExit < 0) return { format: 'csv', trades: [] };
    const parseTs = s => { const t = Date.parse(String(s || '').replace(/\./g, '-').replace(' ', 'T') + (/[Z+-]/.test(s) ? '' : 'Z')); return Number.isFinite(t) ? t : Date.now(); };
    const trades = [];
    for (let i = 1; i < lines.length; i++) {
      const r = split(lines[i]);
      const sideS = (r[cSide] || '').toLowerCase();
      if (!sideS.startsWith('b') && !sideS.startsWith('s') && !sideS.startsWith('l')) continue;
      const entry = parseFloat(r[cEntry]), exit = parseFloat(r[cExit]);
      const vol = cVol >= 0 ? parseFloat(r[cVol]) : 0.01;
      const pnl = cPnl >= 0 ? parseFloat(String(r[cPnl]).replace(/[$,\s]/g, '')) : 0;
      if (!Number.isFinite(entry) || !Number.isFinite(exit) || !Number.isFinite(vol)) continue;
      const symRaw = (r[cSym] || 'UNKNOWN').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const closeTime = parseTs(r[cClose] || r[cOpen]);
      const openTime = cOpen >= 0 ? parseTs(r[cOpen]) : closeTime;
      trades.push({
        id: 'imp_' + i + '_' + closeTime,
        sym: symRaw.length === 6 ? 'frx' + symRaw : symRaw,
        pair: symRaw.length === 6 ? symRaw.slice(0, 3) + '/' + symRaw.slice(3) : r[cSym],
        type: sideS.startsWith('s') ? 'sell' : 'buy',
        volume: vol, entry, exit, pnl: Number.isFinite(pnl) ? pnl : 0,
        sl0: cSl >= 0 && Number.isFinite(parseFloat(r[cSl])) ? parseFloat(r[cSl]) : undefined,
        tp0: cTp >= 0 && Number.isFinite(parseFloat(r[cTp])) ? parseFloat(r[cTp]) : undefined,
        openTime, closeTime, reason: 'Manual', final: true, mode: 'guided', fromImport: true,
      });
    }
    return { format: headers.some(h => h.includes('closing')) ? 'ctrader_csv' : 'csv', trades };
  }

  /* ── 7. Render Helpers for journal-v3.js ────────────────────────────────── */
  function renderStatsSuite(list, habits, wiOpts, hydratingTxt) {
    const edge = computeEdgeScore(list, habits);
    const eff = computeExitEfficiency(list);
    const sim = simulateWhatIf(list, wiOpts);
    const barCls = v => v >= 70 ? '' : v >= 45 ? 'mid' : 'low';
    const o = Object.assign({ maxLossR: null, maxDailyLosses: null, stripHabits: false, onlyAPlus: false, fixedTargetR: null }, wiOpts || {});
    return `<div class="jpro-suite" id="jproStatsSuite">
      <div class="jpro-card" id="jproEdgeCard">
        <div class="jpro-card-hd">
          <div><h4>PROTrader Edge Score</h4><span class="sub">Composite health across 5 trading pillars (0–100)</span></div>
          <span class="jpro-score-grade">Grade ${esc(edge.grade)}</span>
        </div>
        <div class="jpro-edge-grid">
          <div class="jpro-radar-wrap">
            ${radarSVG(edge)}
            <div class="jpro-score-row"><span class="jpro-score-big" data-k="edge-score">${edge.score}</span><span style="font-size:12px;color:#5d6b67;font-weight:700">/ 100</span></div>
          </div>
          <div>
            <div class="jpro-axes">${edge.axes.map(ax => `<div class="jpro-axis">
              <div class="jpro-axis-top"><span>${esc(ax.label)} · <span style="font-weight:600;color:#5d6b67">${esc(ax.detail)}</span></span><span>${ax.value}</span></div>
              <div class="jpro-axis-bar"><i class="${barCls(ax.value)}" style="width:${ax.value}%"></i></div>
            </div>`).join('')}</div>
            <div class="jpro-rx"><b>#1 Focus:</b> ${esc(edge.prescription)}</div>
          </div>
        </div>
      </div>

      <div class="jpro-card" id="jproExitCard">
        <div class="jpro-card-hd">
          <div><h4>Exit Efficiency · MAE / MFE</h4><span class="sub">${eff.covered} of ${eff.total} trades covered</span></div>
          <button type="button" class="jpro-hydrate-btn" data-jpro="hydrate" ${hydratingTxt ? 'disabled' : ''}>${hydratingTxt ? esc(hydratingTxt) : 'Reconstruct MAE/MFE'}</button>
        </div>
        <div class="jpro-scatter-grid">
          <div class="jpro-scatter">${scatterSVG(eff)}</div>
          <div class="jpro-kpi-mini">
            <div><span>Avg Peak Move (MFE)</span><b class="pos">${rTxt(eff.avgMfeR, 2)}</b><small>favourable excursion</small></div>
            <div><span>Avg Heat (MAE)</span><b class="neg">${rTxt(eff.avgMaeR, 2)}</b><small>${eff.stopStressPct != null ? eff.stopStressPct + '% of 1R stress' : 'needs candles'}</small></div>
            <div><span>Winner Capture</span><b>${eff.avgCapturePct != null ? eff.avgCapturePct + '%' : '—'}</b><small>${eff.avgGivebackR != null ? rTxt(eff.avgGivebackR, 2) + ' avg giveback' : 'actual ÷ peak'}</small></div>
            <div><span>Left on Table</span><b class="neg">${eff.totalGivebackUsd ? money(-eff.totalGivebackUsd) : '—'}</b><small>${eff.earlyMissedTp} early exits hit TP</small></div>
          </div>
        </div>
        <div class="jpro-rx" style="margin-top:8px">${esc(eff.insight)}</div>
      </div>

      <div class="jpro-card" id="jproWhatIfCard">
        <div class="jpro-card-hd">
          <div><h4>What-If Equity Simulator</h4><span class="sub">Test discipline rules directly on your closed history</span></div>
          <button type="button" class="btn sm" data-jpro="wi-reset">Reset</button>
        </div>
        <div class="jpro-wi-controls">
          <select class="jpro-wi-sel" data-jpro-wi="maxLossR" aria-label="Cap losing trades">
            <option value="" ${o.maxLossR == null ? 'selected' : ''}>Loss cap: Off</option>
            <option value="0.5" ${o.maxLossR === 0.5 ? 'selected' : ''}>Cap losses at −0.5R</option>
            <option value="1" ${o.maxLossR === 1 ? 'selected' : ''}>Cap losses at −1.0R</option>
            <option value="1.5" ${o.maxLossR === 1.5 ? 'selected' : ''}>Cap losses at −1.5R</option>
          </select>
          <select class="jpro-wi-sel" data-jpro-wi="maxDailyLosses" aria-label="Stop after daily losses">
            <option value="" ${o.maxDailyLosses == null ? 'selected' : ''}>Daily stop: Off</option>
            <option value="1" ${o.maxDailyLosses === 1 ? 'selected' : ''}>Stop after 1 loss/day</option>
            <option value="2" ${o.maxDailyLosses === 2 ? 'selected' : ''}>Stop after 2 losses/day</option>
            <option value="3" ${o.maxDailyLosses === 3 ? 'selected' : ''}>Stop after 3 losses/day</option>
          </select>
          <select class="jpro-wi-sel" data-jpro-wi="fixedTargetR" aria-label="Fixed target R">
            <option value="" ${o.fixedTargetR == null ? 'selected' : ''}>Fixed target: Off</option>
            <option value="1.5" ${o.fixedTargetR === 1.5 ? 'selected' : ''}>Exit at +1.5R (MFE)</option>
            <option value="2" ${o.fixedTargetR === 2 ? 'selected' : ''}>Exit at +2.0R (MFE)</option>
            <option value="2.5" ${o.fixedTargetR === 2.5 ? 'selected' : ''}>Exit at +2.5R (MFE)</option>
            <option value="3" ${o.fixedTargetR === 3 ? 'selected' : ''}>Exit at +3.0R (MFE)</option>
          </select>
          <button type="button" class="jpro-wi-chip" data-jpro-witog="stripHabits" aria-pressed="${o.stripHabits ? 'true' : 'false'}">Remove flagged habits</button>
          <button type="button" class="jpro-wi-chip" data-jpro-witog="onlyAPlus" aria-pressed="${o.onlyAPlus ? 'true' : 'false'}">Only A+/A Playbook trades</button>
        </div>
        <div class="jpro-wi-stats">
          <div><span>Actual Net</span><b>${money(sim.actualC)}</b></div>
          <div><span>Simulated Net</span><b class="${sim.simC >= 0 ? 'pos' : 'neg'}">${money(sim.simC)}</b></div>
          <div><span>Improvement</span><b class="${sim.deltaC > 0 ? 'pos' : sim.deltaC < 0 ? 'neg' : ''}" data-k="wi-delta">${money(sim.deltaC)}</b></div>
        </div>
        <div class="jpro-wi-chart">${whatIfSVG(sim)}</div>
        <div class="jpro-legend">
          <span><i style="background:#8fa09b"></i>Actual (${rTxt(sim.actualR, 1)})</span>
          <span><i style="background:${sim.deltaC >= 0 ? '#089981' : '#f23645'}"></i>Simulated (${rTxt(sim.simR, 1)})</span>
          <span>${sim.affected} trade${sim.affected === 1 ? '' : 's'} changed · ${sim.skipped} skipped</span>
        </div>
      </div>
    </div>`;
  }

  function renderPlaybooksTab(playbooks, positions, missed, readOnly) {
    const cards = scorePlaybooks(playbooks, positions, missed);
    const pbMap = Object.fromEntries((playbooks || []).map(p => [p.id, p]));
    let h = `<div class="jpro-mentor-hd">
      <div><h2 style="margin:0;font-size:19px">Playbooks &amp; Missed Trades</h2><p class="hint" style="margin:4px 0 0">Define your exact setups, tick rules on entry or review, and see which setups truly print money.</p></div>
      ${readOnly ? '' : `<div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" class="btn sm" data-jpro="missed-new">+ Log missed trade</button><button type="button" class="btn pri sm" data-jpro="pb-new">+ New Playbook</button></div>`}
    </div>`;
    if (cards.length) {
      h += `<div class="jpro-pb-grid">${cards.map(sc => {
        const pb = sc.pb;
        return `<article class="jpro-pb-card">
          <div class="jpro-pb-top">
            <div>
              <span class="chip pb-${esc(pb.color || 'emerald')}">${esc(pb.timeframe || 'Any TF')} · min ${pb.minRR || 2}R</span>
              <h3 style="margin-top:5px">${esc(pb.name)}</h3>
            </div>
            ${readOnly ? '' : `<div style="display:flex;gap:4px"><button type="button" class="btn sm" data-jpro-pbedit="${esc(pb.id)}">Edit</button><button type="button" class="btn sm" data-jpro-pbdel="${esc(pb.id)}" aria-label="Delete playbook">✕</button></div>`}
          </div>
          ${pb.description ? `<p class="jpro-pb-desc">${esc(pb.description)}</p>` : ''}
          <div class="jpro-pb-kpis">
            <div><span>Trades</span><b>${sc.count}</b></div>
            <div><span>Win Rate</span><b>${sc.winRate != null ? sc.winRate + '%' : '—'}</b></div>
            <div><span>Avg R</span><b>${rTxt(sc.avgR, 2)}</b></div>
            <div><span>Net</span><b class="${sc.netC > 0 ? 'pos' : sc.netC < 0 ? 'neg' : ''}">${money(sc.netC)}</b></div>
          </div>
          <div class="jpro-pb-split">
            <span>Adherence: <b>${sc.avgCompliance != null ? sc.avgCompliance + '%' : '—'}</b></span>
            <span>A+ (≥80%): <b>${sc.aPlusCount}</b> (${money(sc.aPlusNetC)})</span>
            <span>Off-plan: <b>${sc.offPlanCount}</b> (${money(sc.offPlanNetC)})</span>
            ${sc.missedCount ? `<span>Missed: <b>${sc.missedCount}</b> (${rTxt(sc.missedR, 1)})</span>` : ''}
          </div>
          <ul class="jpro-pb-rules">${(pb.rules || []).slice(0, 6).map(r => `<li>${esc(r.text)}</li>`).join('')}</ul>
        </article>`;
      }).join('')}</div>`;
    } else {
      h += `<div class="jpro-card" style="margin-top:10px"><p class="empty" style="padding:8px 0">No custom playbooks yet. Create your own or adopt a proven template below in one tap.</p></div>`;
    }
    if (!readOnly) {
      h += `<div style="margin-top:14px"><h4 style="margin:0 0 4px;font-size:13.5px">Starter Templates</h4><div class="jpro-tpl-row">${TEMPLATES.map(t => `<div class="jpro-tpl">
        <div><b>${esc(t.name)}</b><br><small>${esc(t.description)}</small></div>
        <button type="button" class="btn sm" data-jpro-pbadopt="${esc(t.id)}">+ Adopt template</button>
      </div>`).join('')}</div></div>`;
    }
    const msArr = Array.isArray(missed) ? missed : [];
    const totalMissR = msArr.reduce((s, m) => s + (Number.isFinite(+m.estimatedR) ? +m.estimatedR : 0), 0);
    h += `<div class="jpro-missed-sec">
      <div class="jpro-card-hd">
        <div><h4>Missed Trades (${msArr.length})</h4><span class="sub">Valid setups you didn't execute — estimated opportunity: <b>${rTxt(totalMissR, 1)}</b></span></div>
        ${readOnly ? '' : `<button type="button" class="btn sm" data-jpro="missed-new">+ Log missed</button>`}
      </div>
      ${msArr.length ? `<div class="jpro-missed-list">${msArr.map(m => `<div class="jpro-missed-row">
        <div>
          <b>${esc(m.pair)}</b> <span class="side-b ${esc(m.side)}">${esc(m.side)}</span>
          ${m.tf ? `<span class="chip">${esc(m.tf)}</span>` : ''}
          ${m.playbookId && pbMap[m.playbookId] ? `<span class="chip pb-${esc(pbMap[m.playbookId].color || 'emerald')}">${esc(pbMap[m.playbookId].name)}</span>` : ''}
          <div class="meta">${esc(m.reason)}${m.note ? ' · ' + esc(m.note) : ''}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <span class="r-est">${m.estimatedR != null ? rTxt(+m.estimatedR, 1) : '—'}</span>
          ${readOnly ? '' : `<button type="button" class="btn sm" data-jpro-msdel="${esc(m.id)}" aria-label="Remove missed trade">✕</button>`}
        </div>
      </div>`).join('')}</div>` : '<p class="hint">No missed trades logged yet. Logging hesitation reveals as much edge as logging fills.</p>'}
    </div>`;
    return h;
  }

  function renderTradeExtras(p, playbooks, feedback, opts) {
    const o = Object.assign({ isTeacher: false, inspecting: false, readOnly: false }, opts || {});
    const pbs = Array.isArray(playbooks) ? playbooks : [];
    const pb = p.playbookId ? pbs.find(x => x.id === p.playbookId) : null;
    const checked = new Set(Array.isArray(p.checkedRules) ? p.checkedRules : []);
    const comp = pb ? complianceOf(p, { [pb.id]: pb }) : null;
    const gradeCls = g => g === 'A+' || g === 'A' ? 'grade-a' : g === 'B' ? 'grade-b' : g === 'C' ? 'grade-c' : 'grade-f';
    let h = `<div class="jpro-td-box">
      <h4><span>Playbook &amp; Grade</span>${comp != null ? `<span class="chip pb-emerald">${comp}% rules met</span>` : ''}</h4>
      <select class="jpro-td-sel" data-jpro-tpb="${esc(p.key)}" ${o.readOnly ? 'disabled' : ''} aria-label="Assign Playbook">
        <option value="">No playbook assigned</option>
        ${pbs.map(x => `<option value="${esc(x.id)}" ${p.playbookId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
      </select>
      ${pb ? `<div class="jpro-chk-list">${(pb.rules || []).map(r => `<label class="jpro-chk"><input type="checkbox" data-jpro-trule="${esc(r.id)}" ${checked.has(r.id) ? 'checked' : ''} ${o.readOnly ? 'disabled' : ''}><span>${esc(r.text)}</span></label>`).join('')}</div>` : ''}
      <div class="jpro-grades">${GRADES.map(g => `<button type="button" data-jpro-tgrade="${esc(g)}" aria-pressed="${p.grade === g ? 'true' : 'false'}" ${o.readOnly ? 'disabled' : ''} class="${p.grade === g ? gradeCls(g) : ''}">${esc(g)}</button>`).join('')}</div>
    </div>`;

    const myFb = (Array.isArray(feedback) ? feedback : []).filter(f => f.trade_key === p.key);
    if (myFb.length || o.inspecting || o.isTeacher) {
      h += `<div class="jpro-td-box" id="jproMentorThread">
        <h4><span>Academy Mentor Feedback</span><span class="chip">${myFb.length}</span></h4>
        ${myFb.length ? `<div class="jpro-fb-list">${myFb.map(f => `<div class="jpro-fb-item ${f.author_role === 'teacher' ? 'teacher' : ''}">
          <div class="jpro-fb-meta"><b>${esc(f.author_name)}</b><span>${f.author_role === 'teacher' ? 'Instructor' : 'Student'}</span>${f.rating ? `<span class="chip pb-emerald">${esc(f.rating)}</span>` : ''}</div>
          <div>${esc(f.comment)}</div>
        </div>`).join('')}</div>` : '<p class="hint" style="margin:0">No mentor notes on this trade yet.</p>'}
        ${(o.inspecting || myFb.length) ? `<form class="jpro-fb-form" data-jpro-fbform="${esc(p.key)}">
          ${o.isTeacher ? `<select name="rating" class="jpro-td-sel" aria-label="Mentor rating">${RATINGS.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</select>` : ''}
          <textarea name="comment" placeholder="${o.isTeacher ? 'Leave coaching feedback on entry, SL/TP, or rule discipline…' : 'Reply to your instructor…'}" required></textarea>
          <button type="submit" class="btn pri sm">Post feedback</button>
        </form>` : ''}
      </div>`;
    }
    return h;
  }

  function renderMentorTab(opts) {
    const o = Object.assign({ isTeacher: false, students: [], feedback: [], shareEnabled: true, query: '' }, opts || {});
    if (!o.isTeacher) {
      const fb = Array.isArray(o.feedback) ? o.feedback : [];
      return `<div>
        <h2 style="margin:0;font-size:19px">Coach Feedback &amp; Sharing</h2>
        <p class="hint">Your Academy instructors can review your synced journal and leave coaching notes directly on your trades. You control access at any time.</p>
        <div class="jpro-share-row">
          <div><b>Share journal with Academy instructors</b><div class="meta">${o.shareEnabled ? 'ON — instructors can view your journal and leave trade feedback.' : 'OFF — your journal is completely private.'}</div></div>
          <button type="button" class="btn ${o.shareEnabled ? '' : 'pri'} sm" data-jpro="toggle-share">${o.shareEnabled ? 'Pause sharing' : 'Enable sharing'}</button>
        </div>
        ${fb.length ? `<div class="jpro-fb-list">${fb.slice().reverse().map(f => `<div class="jpro-fb-item ${f.author_role === 'teacher' ? 'teacher' : ''}">
          <div class="jpro-fb-meta"><b>${esc(f.author_name)}</b>${f.rating ? `<span class="chip pb-emerald">${esc(f.rating)}</span>` : ''}<span class="chip">${esc(f.trade_key)}</span></div>
          <div>${esc(f.comment)}</div>
        </div>`).join('')}</div>` : '<p class="empty">No instructor comments yet. Keep trading and journaling — your coach can annotate any trade right here.</p>'}
      </div>`;
    }
    const q = String(o.query || '').trim().toLowerCase();
    const list = (Array.isArray(o.students) ? o.students : []).filter(s => !q || String(s.name || '').toLowerCase().includes(q) || String(s.email || '').toLowerCase().includes(q));
    return `<div>
      <div class="jpro-mentor-hd">
        <div><h2 style="margin:0;font-size:19px">Academy Mentor Mode</h2><p class="hint" style="margin:3px 0 0">Live view of accepted students sharing their journals. Inspect any student and comment directly on their trades.</p></div>
        <input type="search" class="jpro-search" data-jpro-msearch="1" value="${esc(o.query || '')}" placeholder="Search students…" aria-label="Search students">
      </div>
      ${list.length ? `<div class="scroll"><table class="jpro-stu-table"><thead><tr><th>Student</th><th>Trades</th><th>Win %</th><th>Net P&amp;L</th><th>Alerts</th><th></th></tr></thead><tbody>
        ${list.map(s => `<tr>
          <td><b>${esc(s.name)}</b><div class="meta" style="font-size:11.5px;color:#5d6b67">${esc(s.email)}</div></td>
          <td>${s.trades || 0}</td>
          <td>${s.trades ? s.winRate + '%' : '—'}</td>
          <td class="${s.netPnl > 0 ? 'pos' : s.netPnl < 0 ? 'neg' : ''}" style="font-weight:700">${money(Math.round((s.netPnl || 0) * 100))}</td>
          <td>${(s.alerts || []).length ? s.alerts.map(a => `<span class="jpro-alert-pill">${esc(a)}</span>`).join('') : '<span class="chip pb-emerald">Clear</span>'}</td>
          <td style="text-align:right"><button type="button" class="btn pri sm" data-jpro-inspect="${esc(s.id)}">Inspect →</button></td>
        </tr>`).join('')}
      </tbody></table></div>` : `<p class="empty">${q ? 'No students match that search.' : 'No students sharing their journals yet.'}</p>`}
    </div>`;
  }

  /* ── 8. Modals: Playbook Editor, Missed Trade, Universal Importer ───────── */
  function openPlaybookModal(mountRoot, existing, onSave) {
    mountRoot.querySelectorAll('.jpro-modal-bg').forEach(x => x.remove());
    const pb = existing || { name: '', description: '', timeframe: '15M', minRR: 2, color: 'emerald', rules: [{ id: 'r1', text: '' }, { id: 'r2', text: '' }] };
    const bg = document.createElement('div');
    bg.className = 'jpro-modal-bg';
    bg.innerHTML = `<div class="jpro-modal" role="dialog" aria-modal="true" aria-label="${existing ? 'Edit playbook' : 'New playbook'}">
      <div class="jpro-modal-hd"><h3>${existing ? 'Edit Playbook' : 'New Playbook'}</h3><button type="button" class="btn sm" data-mclose="1">✕</button></div>
      <div class="jpro-field"><label for="jpbName">Playbook name</label><input id="jpbName" value="${esc(pb.name)}" placeholder="e.g. London FVG Retest" maxlength="64"></div>
      <div class="jpro-field"><label for="jpbDesc">Criteria / notes</label><textarea id="jpbDesc" rows="2" placeholder="When does this setup qualify?">${esc(pb.description || '')}</textarea></div>
      <div class="jpro-field-row">
        <div class="jpro-field"><label for="jpbTf">Timeframe</label><select id="jpbTf">${['1M', '5M', '15M', '30M', '1H', '4H', '1D', 'Any TF'].map(t => `<option ${pb.timeframe === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="jpro-field"><label for="jpbRr">Min R:R</label><input id="jpbRr" type="number" step="0.1" min="0.5" max="15" value="${esc(pb.minRR || 2)}"></div>
      </div>
      <div class="jpro-field"><label for="jpbColor">Badge color</label><select id="jpbColor">${['emerald', 'blue', 'amber', 'violet', 'rose'].map(c => `<option value="${c}" ${pb.color === c ? 'selected' : ''}>${c[0].toUpperCase() + c.slice(1)}</option>`).join('')}</select></div>
      <div class="jpro-field"><label for="jpbRules">Checklist rules (one per line)</label><textarea id="jpbRules" rows="5" placeholder="HTF bias aligned&#10;Liquidity swept&#10;FVG displacement confirmed">${esc((pb.rules || []).map(r => r.text).filter(Boolean).join('\n'))}</textarea></div>
      <div class="jpro-err" id="jpbErr" role="alert"></div>
      <div class="jpro-modal-ft"><button type="button" class="btn" data-mclose="1">Cancel</button><button type="button" class="btn pri" id="jpbSaveBtn">Save Playbook</button></div>
    </div>`;
    mountRoot.appendChild(bg);
    bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-mclose]')) bg.remove(); });
    bg.querySelector('#jpbSaveBtn').addEventListener('click', async () => {
      const name = bg.querySelector('#jpbName').value.trim();
      const lines = bg.querySelector('#jpbRules').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const err = bg.querySelector('#jpbErr');
      if (!name) { err.textContent = 'Enter a playbook name.'; return; }
      if (!lines.length) { err.textContent = 'Add at least one checklist rule.'; return; }
      const payload = {
        id: existing ? existing.id : 'pb_' + Date.now().toString(36),
        name,
        description: bg.querySelector('#jpbDesc').value.trim(),
        timeframe: bg.querySelector('#jpbTf').value,
        minRR: parseFloat(bg.querySelector('#jpbRr').value) || 2,
        color: bg.querySelector('#jpbColor').value,
        rules: lines.slice(0, 20).map((t, i) => ({ id: 'r' + (i + 1), text: t, required: true })),
      };
      bg.querySelector('#jpbSaveBtn').disabled = true;
      try {
        await onSave(payload);
        bg.remove();
      } catch (ex) {
        err.textContent = ex && ex.message ? ex.message : 'Could not save playbook.';
        bg.querySelector('#jpbSaveBtn').disabled = false;
      }
    });
  }

  function openMissedModal(mountRoot, playbooks, defaults, onSave) {
    mountRoot.querySelectorAll('.jpro-modal-bg').forEach(x => x.remove());
    const d = defaults || {};
    const bg = document.createElement('div');
    bg.className = 'jpro-modal-bg';
    bg.innerHTML = `<div class="jpro-modal" role="dialog" aria-modal="true" aria-label="Log missed trade">
      <div class="jpro-modal-hd"><h3>Log Missed Trade</h3><button type="button" class="btn sm" data-mclose="1">✕</button></div>
      <div class="jpro-field-row">
        <div class="jpro-field"><label for="jmsPair">Pair / Market</label><input id="jmsPair" value="${esc(d.pair || 'XAU/USD')}" placeholder="EUR/USD"></div>
        <div class="jpro-field"><label for="jmsSide">Direction</label><select id="jmsSide"><option value="buy">Buy</option><option value="sell">Sell</option></select></div>
      </div>
      <div class="jpro-field-row">
        <div class="jpro-field"><label for="jmsTf">Timeframe</label><select id="jmsTf">${['1M', '5M', '15M', '30M', '1H', '4H', '1D'].map(t => `<option ${String(d.tf || '15M').toUpperCase() === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="jpro-field"><label for="jmsEstR">Estimated outcome (R)</label><input id="jmsEstR" type="number" step="0.1" value="2.0" placeholder="e.g. 2.5"></div>
      </div>
      <div class="jpro-field-row">
        <div class="jpro-field"><label for="jmsReason">Why missed?</label><select id="jmsReason">${MISSED_REASONS.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</select></div>
        <div class="jpro-field"><label for="jmsPb">Playbook</label><select id="jmsPb"><option value="">None</option>${(playbooks || []).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></div>
      </div>
      <div class="jpro-field"><label for="jmsNote">Lesson / note</label><textarea id="jmsNote" rows="2" placeholder="What would help you execute it next time?"></textarea></div>
      <div class="jpro-err" id="jmsErr" role="alert"></div>
      <div class="jpro-modal-ft"><button type="button" class="btn" data-mclose="1">Cancel</button><button type="button" class="btn pri" id="jmsSaveBtn">Save missed trade</button></div>
    </div>`;
    mountRoot.appendChild(bg);
    bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-mclose]')) bg.remove(); });
    bg.querySelector('#jmsSaveBtn').addEventListener('click', async () => {
      const pair = bg.querySelector('#jmsPair').value.trim();
      if (!pair) { bg.querySelector('#jmsErr').textContent = 'Enter a market pair.'; return; }
      const payload = {
        id: 'ms_' + Date.now().toString(36),
        ts: Date.now(),
        sym: pair,
        pair,
        side: bg.querySelector('#jmsSide').value,
        tf: bg.querySelector('#jmsTf').value,
        estimatedR: parseFloat(bg.querySelector('#jmsEstR').value),
        reason: bg.querySelector('#jmsReason').value,
        playbookId: bg.querySelector('#jmsPb').value || null,
        note: bg.querySelector('#jmsNote').value.trim(),
      };
      bg.querySelector('#jmsSaveBtn').disabled = true;
      try { await onSave(payload); bg.remove(); } catch (ex) { bg.querySelector('#jmsErr').textContent = ex.message || 'Could not save.'; bg.querySelector('#jmsSaveBtn').disabled = false; }
    });
  }

  function openImportModal(mountRoot, signedIn, existingImports, handlers) {
    mountRoot.querySelectorAll('.jpro-modal-bg').forEach(x => x.remove());
    let fileName = '', fileText = '', preview = null;
    const bg = document.createElement('div');
    bg.className = 'jpro-modal-bg';
    bg.innerHTML = `<div class="jpro-modal" role="dialog" aria-modal="true" aria-label="Import broker statement">
      <div class="jpro-modal-hd"><h3>Import Broker Statement</h3><button type="button" class="btn sm" data-mclose="1">✕</button></div>
      <div class="jpro-field"><label for="jimpLabel">Account label</label><input id="jimpLabel" value="Imported Broker" placeholder="e.g. FTMO MT5 #12345"></div>
      <label class="jpro-drop" id="jimpDrop">
        <b>Drop MT4 HTML, MT5 Report, cTrader CSV, or generic CSV</b>
        <small>Duplicates are skipped automatically · max 2 MB · read-only history</small>
        <input type="file" id="jimpFile" accept=".csv,.htm,.html,.txt" style="display:none">
      </label>
      <div id="jimpStatus" class="hint" style="margin:0"></div>
      <div id="jimpPreview"></div>
      ${(existingImports || []).length ? `<div class="jpro-td-box"><h4>Imported Accounts</h4>${existingImports.map(a => `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12.5px"><span><b>${esc(a.label)}</b> · ${a.count} fills</span><button type="button" class="btn sm" data-jimp-del="${esc(a.slug)}">Remove</button></div>`).join('')}</div>` : ''}
      <div class="jpro-err" id="jimpErr" role="alert"></div>
      <div class="jpro-modal-ft"><button type="button" class="btn" data-mclose="1">Close</button><button type="button" class="btn pri" id="jimpCommit" disabled>Import trades</button></div>
    </div>`;
    mountRoot.appendChild(bg);
    const errEl = bg.querySelector('#jimpErr'), stEl = bg.querySelector('#jimpStatus'), pvEl = bg.querySelector('#jimpPreview'), commitBtn = bg.querySelector('#jimpCommit');
    bg.addEventListener('click', async e => {
      if (e.target === bg || e.target.closest('[data-mclose]')) { bg.remove(); return; }
      const delBtn = e.target.closest('[data-jimp-del]');
      if (delBtn && handlers.onDelete) {
        await handlers.onDelete(delBtn.dataset.jimpDel);
        bg.remove();
      }
    });
    const runPreview = async () => {
      errEl.textContent = ''; pvEl.innerHTML = ''; commitBtn.disabled = true;
      const acctLabel = bg.querySelector('#jimpLabel').value.trim() || 'Imported Broker';
      stEl.textContent = `Scanning ${fileName}…`;
      try {
        if (signedIn && handlers.onPreview) {
          preview = await handlers.onPreview({ filename: fileName, content: fileText, accountLabel: acctLabel });
        } else {
          const parsed = parseClientImport(fileName, fileText);
          preview = { format: parsed.format, total: parsed.trades.length, newCount: parsed.trades.length, duplicates: 0, sample: parsed.trades.slice(0, 8), _trades: parsed.trades };
        }
        if (!preview || !preview.total) {
          errEl.textContent = 'No closed trades recognized. Export Closed Transactions (MT4), Positions HTML (MT5), or History CSV (cTrader).';
          stEl.textContent = '';
          return;
        }
        stEl.textContent = `Detected ${preview.format.toUpperCase()} · ${preview.newCount} new trade${preview.newCount === 1 ? '' : 's'} (${preview.duplicates} duplicate${preview.duplicates === 1 ? '' : 's'} skipped).`;
        pvEl.innerHTML = `<div class="scroll" style="max-height:190px"><table class="jpro-stu-table" style="font-size:12px"><thead><tr><th>Pair</th><th>Side</th><th>Lots</th><th>Entry</th><th>Exit</th><th>Net</th></tr></thead><tbody>
          ${(preview.sample || []).map(t => `<tr><td>${esc(t.pair)}</td><td>${esc(t.type)}</td><td>${esc(t.volume)}</td><td>${esc(t.entry)}</td><td>${esc(t.exit)}</td><td class="${t.pnl >= 0 ? 'pos' : 'neg'}">${money(Math.round((t.pnl || 0) * 100))}</td></tr>`).join('')}
        </tbody></table></div>`;
        commitBtn.disabled = preview.newCount === 0;
      } catch (ex) {
        errEl.textContent = ex.message || 'Preview failed.';
        stEl.textContent = '';
      }
    };
    const handleFile = f => {
      if (!f) return;
      fileName = f.name;
      const r = new FileReader();
      r.onload = () => { fileText = String(r.result || ''); runPreview(); };
      r.readAsText(f);
    };
    const drop = bg.querySelector('#jimpDrop'), fileInp = bg.querySelector('#jimpFile');
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); handleFile(e.dataTransfer.files[0]); });
    fileInp.addEventListener('change', () => handleFile(fileInp.files[0]));
    commitBtn.addEventListener('click', async () => {
      if (!preview) return;
      commitBtn.disabled = true;
      try {
        const acctLabel = bg.querySelector('#jimpLabel').value.trim() || 'Imported Broker';
        await handlers.onCommit({ filename: fileName, content: fileText, accountLabel: acctLabel, format: preview.format, trades: preview._trades || null });
        bg.remove();
      } catch (ex) {
        errEl.textContent = ex.message || 'Import failed.';
        commitBtn.disabled = false;
      }
    });
  }

  /* ── 9. Order Ticket Playbook Bridge (pre-trade rule ticking) ───────────── */
  function getPlaybooksLocal() { return lsGet(PB_KEY, []); }
  function savePlaybooksLocal(pbs) { lsSet(PB_KEY, Array.isArray(pbs) ? pbs : []); }
  function getMissedLocal() { return lsGet(MS_KEY, []); }
  function saveMissedLocal(ms) { lsSet(MS_KEY, Array.isArray(ms) ? ms : []); }
  function getImportsLocal() { return lsGet(IMP_KEY, { accounts: [], fillsByAccount: {} }); }
  function saveImportsLocal(d) { lsSet(IMP_KEY, d || { accounts: [], fillsByAccount: {} }); }

  function getTicketSelection() {
    const sel = lsGet(TK_KEY, null);
    return sel && sel.playbookId ? sel : null;
  }
  function clearTicketSelection() { lsSet(TK_KEY, null); }
  function setTicketSelection(sel) { lsSet(TK_KEY, sel || null); }

  function renderTicketPlaybook(container) {
    const box = container || (typeof document !== 'undefined' ? document.getElementById('otPlaybookBox') : null);
    if (!box) return;
    const pbs = getPlaybooksLocal();
    if (!pbs.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    const cur = getTicketSelection() || { playbookId: '', checkedRules: [] };
    const pb = cur.playbookId ? pbs.find(x => x.id === cur.playbookId) : null;
    const checked = new Set(Array.isArray(cur.checkedRules) ? cur.checkedRules : []);
    const req = pb ? (pb.rules || []).filter(r => r.required !== false) : [];
    const hit = req.filter(r => checked.has(r.id)).length;
    const pct = req.length ? Math.round((hit / req.length) * 100) : null;
    box.innerHTML = `<div class="ot-pb-hd"><b>Playbook</b>${pct != null ? `<span class="ot-pb-pct">${pct}% (${hit}/${req.length})</span>` : ''}</div>
      <select class="ot-pb-sel" data-otpb-sel="1" aria-label="Select trading playbook">
        <option value="">None selected</option>
        ${pbs.map(x => `<option value="${esc(x.id)}" ${cur.playbookId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
      </select>
      ${pb ? `<div class="ot-pb-rules">${(pb.rules || []).map(r => `<label><input type="checkbox" data-otpb-rule="${esc(r.id)}" ${checked.has(r.id) ? 'checked' : ''}><span>${esc(r.text)}</span></label>`).join('')}</div>` : ''}`;
    if (!box._jproBound) {
      box._jproBound = true;
      box.addEventListener('change', e => {
        if (e.target.matches('[data-otpb-sel]')) {
          setTicketSelection(e.target.value ? { playbookId: e.target.value, checkedRules: [] } : null);
          renderTicketPlaybook(box);
        } else if (e.target.matches('[data-otpb-rule]')) {
          const prev = getTicketSelection() || { playbookId: '', checkedRules: [] };
          const set = new Set(prev.checkedRules || []);
          if (e.target.checked) set.add(e.target.dataset.otpbRule); else set.delete(e.target.dataset.otpbRule);
          setTicketSelection({ playbookId: prev.playbookId, checkedRules: [...set] });
          renderTicketPlaybook(box);
        }
      });
    }
  }

  return {
    TEMPLATES, MISSED_REASONS, GRADES, RATINGS,
    PB_KEY, MS_KEY, IMP_KEY, EXC_KEY, TK_KEY,
    computeEdgeScore, radarSVG,
    computeExitEfficiency, scatterSVG,
    simulateWhatIf, whatIfSVG,
    excursionFromCandles, applyCachedExcursions, hydrateExcursions,
    complianceOf, scorePlaybooks,
    parseClientImport,
    renderStatsSuite, renderPlaybooksTab, renderTradeExtras, renderMentorTab,
    openPlaybookModal, openMissedModal, openImportModal,
    getPlaybooksLocal, savePlaybooksLocal,
    getMissedLocal, saveMissedLocal,
    getImportsLocal, saveImportsLocal,
    getTicketSelection, setTicketSelection, clearTicketSelection, renderTicketPlaybook,
  };
}));
