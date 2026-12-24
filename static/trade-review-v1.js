/* PROTrader trade review (window.TREV): one screen for a closed trade. What happened on the left, the
   replay on a real chart, and a short numbered review that saves as you tap. The sums are in
   replay-core.js. Read-only with respect to trading: nothing here places, changes or closes an order. */
(function () {
  'use strict';
  if (window.TREV) return;
  const R = window.REPLAYCORE;
  if (!R) return;
  const LS = 'protrader.review.v1';
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const safe = (f, d) => { try { const v = f(); return v === undefined ? d : v; } catch (_) { return d; } };
  const pref = () => safe(() => JSON.parse(localStorage.getItem(LS)), null) || {};
  const setPref = o => { try { localStorage.setItem(LS, JSON.stringify(Object.assign(pref(), o))); } catch (_) {} };
  const narrow = () => matchMedia('(max-width:820px),(max-height:520px) and (pointer:coarse)').matches;
  const isCtr = p => String(p.account || '').startsWith('ctrader:');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const MINUS = '−';

  const dpOf = p => { const d = [p.entry, p.sl0, p.tp0].filter(v => v != null).map(v => (String(+v).split('.')[1] || '').length); return Math.min(6, Math.max(safe(() => PAIR_MAP[p.sym] ? otSpec(p.sym).dp : 0, 0) || 0, ...d, 1)); };
  const px = (p, v) => v == null || !Number.isFinite(+v) ? '' : (+v).toLocaleString('en-US', {minimumFractionDigits: dpOf(p), maximumFractionDigits: dpOf(p)});
  const rTxt = r => r == null ? '' : (r > 0.004 ? '+' : r < -0.004 ? MINUS : '') + Math.abs(r).toFixed(2) + 'R';
  const tone = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  const money = c => safe(() => window.JV3.dayEngine().money(c), (c < 0 ? MINUS : '+') + '$' + (Math.abs(c) / 100).toFixed(2));
  const held = ms => { const m = Math.round(ms / 60000); return ms < 90000 ? Math.max(1, Math.round(ms / 1000)) + 's' : m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + m % 60 + 'm' : '') : Math.floor(m / 1440) + 'd ' + Math.floor(m % 1440 / 60) + 'h'; };
  const parts = ms => TZ.parts(ms / 1000), day = ms => { const q = parts(ms); return `${new Intl.DateTimeFormat('en-GB', {weekday: 'short', timeZone: TZ.zone()}).format(ms)} ${q.day} ${q.mon}`; };
  const flags = p => safe(() => pairIcon(PAIR_MAP[p.sym] || {label: /^[A-Z]{6}$/.test(p.pair) ? p.pair.slice(0, 3) + '/' + p.pair.slice(3) : p.pair}), '');
  const alpha = (col, a) => { const m = /^#([0-9a-f]{6})/i.exec(col); if (!m) return col; const n = parseInt(m[1], 16); return `rgba(${n >> 16},${n >> 8 & 255},${n & 255},${a})`; };

  /* ── prices: Deriv's own ticks and candles, or the broker's candles for a cTrader trade ── */
  const CACHE = new Map();
  async function deriv(sym, start, end, base) {
    const d = safe(() => PAIR_MAP[sym] && derivSym(sym), null); if (!d || typeof FEEDX === 'undefined') return [];
    let rows = [], to = end;
    for (let i = 0; i < 12; i++) {                                   // one reply holds 2,000 rows, so a longer stretch comes in parts
      let page;
      try {
        const m = await FEEDX.request({ticks_history: d, start, end: String(to), count: 5000, ...(base ? {style: 'candles', granularity: base} : {style: 'ticks'})}, 15000, 2);
        page = base ? (m.candles || []).map(c => ({t: +c.epoch, o: +c.open, h: +c.high, l: +c.low, c: +c.close})) : ((m.history || {}).times || []).map((t, n) => { const v = +m.history.prices[n]; return {t: +t, o: v, h: v, l: v, c: v}; });
      } catch (e) { if (rows.length) break; throw e; }
      page = page.filter(x => x.t >= start && x.t <= to && Number.isFinite(x.c));
      if (!page.length) { to -= to % 86400 + 1; if (to <= start) break; continue; }        // a closed market (a Sunday) answers with nothing: look at the day before
      const first = page[0].t; rows = page.concat(page[page.length - 1].t === to ? rows.filter(x => x.t > to) : rows);
      if (first <= start + Math.max(2 * base, 6) || (!base && first === to)) break;
      to = base ? first - 1 : first;                                 // ticks can share a second, so that second is read again whole
    }
    return rows;
  }
  async function broker(p, start, end, base) {
    if (typeof CTR === 'undefined' || !CTR.enabled) return [];
    const j = await CTR.api(`/bars?account=${encodeURIComponent(p.account.slice(8))}&symbol=${encodeURIComponent(p.pair)}&gran=${base}&start=${start}&end=${end}`);
    return j.bars || [];
  }
  const covers = (rows, p, base) => rows.length > 1 && rows[0].t <= p.openTime / 1000 + base && rows[rows.length - 1].t + base + Math.max(120, base) >= p.closeTime / 1000;
  /* The finest prices that hold the whole trade, for one timeframe. */
  const BUSY = new Map();
  async function prices(p, tf, only) {
    const n = R.need(p, tf, Date.now(), narrow()), key = [p.key, n.base, n.start, n.end, only || ''].join('|');
    if (!CACHE.has(key) && !BUSY.has(key)) BUSY.set(key, fetchFor(p, tf, only, n, key).finally(() => BUSY.delete(key)));
    const got = CACHE.get(key) || await BUSY.get(key);
    return got && Object.assign({}, got, {tf: Math.max(tf, got.base)});
  }
  async function fetchFor(p, tf, only, n, key) {
    const steps = b => [b, 60, 300, 900, 3600].filter((x, i, a) => x >= b && a.indexOf(x) === i), tries = [];
    if (isCtr(p) && tf >= 60 && only !== 'deriv') steps(Math.max(60, n.base)).slice(0, 2).forEach(b => tries.push(['broker', b]));
    steps(n.base).forEach(b => tries.push(['deriv', b]));
    let err = null;
    for (const [src, base] of tries) {
      let rows = [];
      try { rows = src === 'broker' ? await broker(p, n.start, n.end, base) : await deriv(p.sym, n.start, n.end, base); } catch (e) { err = e; continue; }
      if (!covers(rows, p, base)) continue;
      const out = {rows, base, src, start: n.start, end: n.end, gap: R.gap(rows, p, base)};
      if (n.end * 1000 < Date.now() - 60000) { CACHE.set(key, out); if (CACHE.size > 40) CACHE.delete(CACHE.keys().next().value); }
      return out;
    }
    if (err) throw err;
    return null;
  }
  const near = p => Math.max(R.risk(p) ? R.risk(p) * 0.1 : 0, p.entry * 0.00006);
  /* The prices to show. A cTrader fill and Deriv's price can sit apart: then the broker's own one-minute candles are the true picture. */
  async function best(p, tf) {
    const d = await prices(p, tf); if (!d || !isCtr(p) || d.src !== 'deriv' || Math.abs(d.gap || 0) <= near(p)) return d;
    const b = await prices(p, Math.max(60, tf)).catch(() => null);
    return b && b.src === 'broker' ? b : d;
  }
  /* What the review says about a trade: the numbers, then a sentence or two. */
  async function facts(p) {
    if (p._facts) return p._facts;
    const l = R.later(p, Date.now()), after = async () => {
      let rows = []; if (l.end - l.start < 60) return null;
      if (isCtr(p)) rows = await broker(p, l.start, l.end, l.base).catch(() => []);
      if (!rows.length) rows = await deriv(p.sym, l.start, l.end, l.base).catch(() => []);
      return R.after(rows.filter(x => x.t + l.base <= Date.now() / 1000), p, l.base);
    };
    const [d, af] = await Promise.all([best(p, R.frames(p, narrow()).pick), after()]);
    if (!d) return null;
    const ex = R.excursion(d.rows, p, d.base), out = {ex, af, src: d.src, story: R.story(p, ex, af)};
    if (Date.now() > l.end * 1000 + 6e4) p._facts = out;              // soon after a close there is more to come: ask again later
    return out;
  }

  /* ── the chart ── */
  class Marks {                                                      // everything drawn on the candles, placed by time inside the candle
    constructor(v) { this.v = v; const pane = (z, f) => ({zOrder: () => z, renderer: () => ({draw: t => t.useMediaCoordinateSpace(s => { if (v.bars.length) f.call(this, s.context, s.mediaSize); })})}); this.views = [pane('bottom', this.zones), pane('top', this.lines)]; }
    attached(a) { this.a = a; } detached() { this.a = null; }
    paneViews() { return this.views; } updateAllViews() {}
    redraw() { if (this.a) this.a.requestUpdate(); }
    x(ms) {
      const {bars, tf} = this.v, t = ms / 1000; let lo = 0, hi = bars.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (bars[m].time <= t) lo = m + 1; else hi = m; }
      const i = Math.max(0, lo - 1), f = Math.max(0, Math.min(1, (t - bars[i].time) / tf)), ts = this.a.chart.timeScale(), at = ts.logicalToCoordinate(i);      // whole bars only: a fraction answers 0
      return at + (f - 0.5) * (ts.logicalToCoordinate(i + 1) - at);
    }
    y(v) { return this.a.series.priceToCoordinate(v); }
    zones(c, size) {
      const {p, pal, now} = this.v; if (now < p.openTime) return;
      const a = this.x(p.openTime), b = this.x(Math.min(now, p.closeTime)), e = this.y(p.entry), w = Math.max(2, b - a);
      const box = (v, col) => { if (v == null) return; const y = this.y(v); if (y == null) return; c.fillStyle = alpha(col, 0.13); c.fillRect(a, Math.min(y, e), w, Math.abs(y - e)); c.fillStyle = alpha(col, 0.75); c.fillRect(a, y - 0.5, w, 1); };
      box(p.tp0, pal.positionTarget); box(p.sl0, pal.positionStop);
      if (now > p.closeTime) { c.fillStyle = alpha(pal.text, 0.055); c.fillRect(b, 0, size.width - b, size.height); }
    }
    lines(c, size) {
      const {p, pal, now, full, peak, bg} = this.v; if (now < p.openTime) return;
      const ax = this.x(p.openTime), ay = this.y(p.entry), done = now >= p.closeTime, last = p.fills[p.fills.length - 1], out = (R.rOf(p) ?? p.c) >= 0 ? pal.buy : pal.sell;
      const dash = (x1, y1, x2, y2, col, d, w) => { c.save(); c.strokeStyle = col; c.lineWidth = w || 1; c.setLineDash(d); c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke(); c.restore(); };
      const dot = (x, y, col, r) => { c.beginPath(); c.arc(x, y, r + 2, 0, 7); c.fillStyle = bg; c.fill(); c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = col; c.fill(); };
      dash(ax, ay, size.width, ay, alpha(pal.entry, 0.85), [2, 3]);
      p.fills.slice(0, -1).forEach(f => { if (now >= f.closeTime) dot(this.x(f.closeTime), this.y(f.exit), pal.entry, 3.5); });
      if (done) {
        const bx = this.x(p.closeTime), by = this.y(last.exit);
        dash(bx, by, size.width, by, alpha(out, 0.85), [2, 3]); dash(ax, ay, bx, by, out, [6, 4], 1.75);
        if (full && peak.best && Math.abs(this.y(peak.best.price) - by) > 16 && Math.abs(this.y(peak.best.price) - ay) > 16) { const x = this.x(peak.best.t), y = this.y(peak.best.price), up = p.side === 'buy'; c.font = "600 11px 'Geist',system-ui,sans-serif"; c.textAlign = 'center'; c.fillStyle = pal.text; c.fillText('best', Math.max(16, Math.min(size.width - 16, x)), y + (up ? -7 : 15)); }
        dot(bx, by, out, 5);
      }
      const s = p.side === 'buy' ? 1 : -1;                           // the arrow's tip is the fill itself
      c.save(); c.beginPath(); c.moveTo(ax, ay); c.lineTo(ax - 7, ay + s * 12); c.lineTo(ax + 7, ay + s * 12); c.closePath(); c.lineWidth = 3; c.lineJoin = 'round'; c.strokeStyle = bg; c.stroke(); c.fillStyle = pal.entry; c.fill(); c.restore();
    }
  }
  const ICO = {eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>', shut: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16M9.9 5.8A9.6 9.6 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 01-3 3.7M6.2 7.8A16.6 16.6 0 002.5 12S6 18.5 12 18.5a9 9 0 003.7-.8M9.9 9.9a3 3 0 004.2 4.2"/></svg>', play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/></svg>', pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13M16 5.5v13" stroke-width="3.2"/></svg>',
    full: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>', back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>', fwd: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>', x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'};
  const SPEED = [0.5, 1, 2, 4];

  /* One replay player in `host`. o: {theme, compact, onFacts}. */
  class Player {
    constructor(host, p, o) {
      Object.assign(this, {host, p, o: o || {}, bars: [], rows: [], tf: 60, now: Infinity, n: 0, full: true, peak: {}, speed: 1, playing: false, dead: false});
      const theme = this.o.theme || CHART_THEME.name(), green = theme === 'forest';                  // the green theme draws its charts on white paper
      this.pal = CHART_THEME.get(green ? 'light' : theme); this.bg = green || theme === 'light' ? '#ffffff' : this.pal.canvasBg || '#0C1018';
      host.classList.toggle('paper', green);
      const f = R.frames(p, narrow()); this.list = f.list; this.want = f.pick;
      host.classList.add('trp'); if (this.o.compact) host.classList.add('sm');
      host.innerHTML = `<div class="trp-hd"><div class="grow"><h3>Trade replay</h3><span class="trp-src" data-rp="src">Loading prices…</span></div><div class="trp-tf" role="group" aria-label="Candle size"></div><button type="button" class="trp-ic" data-rp="full" aria-label="Full screen" title="Full screen">${ICO.full}</button></div>
        <div class="trp-cv"><div class="trp-lwc"></div><div class="trp-live" hidden aria-live="off"></div><div class="trp-wait"><i></i></div></div>
        <div class="trp-ctl"><button type="button" class="trp-play" data-rp="play" aria-label="Play the replay" disabled>${ICO.play}<span>Play</span></button><div class="trp-bar"><i></i><b></b><b></b><input type="range" min="1" max="1" value="1" step="1" aria-label="Replay position" disabled></div><button type="button" class="trp-jump" data-rp="in" disabled>Entry</button><button type="button" class="trp-jump" data-rp="out" disabled>Exit</button><button type="button" class="trp-jump sp" data-rp="speed" aria-label="Speed" disabled>1×</button></div>`;
      this.$ = s => host.querySelector(s);
      host.addEventListener('click', this.tap = e => { const b = e.target.closest('[data-rp],[data-tf]'); if (!b) return; if (b.dataset.tf) this.load(+b.dataset.tf); else if (this['do_' + b.dataset.rp]) this['do_' + b.dataset.rp](); });
      this.$('input').addEventListener('input', e => { this.pause(); this.seek(+e.target.value); });
      ['pointerdown', 'wheel'].forEach(k => this.$('.trp-lwc').addEventListener(k, () => { this.touched = true; }, {passive: true}));
      this.build(); this.load(this.want);
    }
    build() {
      const c = this.pal, p = this.p, el = this.$('.trp-lwc');
      this.chart = LWC.createChart(el, {
        autoSize: true, layout: {background: {type: 'solid', color: 'transparent'}, textColor: c.text, fontFamily: "'Geist',system-ui,sans-serif", fontSize: 12, attributionLogo: false},
        grid: {vertLines: {visible: false}, horzLines: {color: c.grid}},
        rightPriceScale: {borderVisible: false, scaleMargins: {top: 0.1, bottom: 0.08}},
        timeScale: {borderVisible: false, timeVisible: true, secondsVisible: true, rightOffset: 1, minBarSpacing: 0.5, tickMarkFormatter: (t, k) => TZ.tick(t, k)},
        crosshair: {mode: LWC.CrosshairMode.Normal, vertLine: {color: c.crosshair, style: LWC.LineStyle.Dashed, width: 1, labelBackgroundColor: c.crosshairLabelBg}, horzLine: {color: c.crosshair, style: LWC.LineStyle.Dashed, width: 1, labelBackgroundColor: c.crosshairLabelBg}},
        localization: {priceFormatter: v => px(p, v), timeFormatter: t => { const q = TZ.parts(t); return this.tf < 60 ? `${q.day} ${q.mon} ${q.sec}` : q.full; }},
        handleScroll: {mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false}, handleScale: {mouseWheel: true, pinch: true, axisPressedMouseMove: true},
      });
      this.candle = this.chart.addSeries(LWC.CandlestickSeries, {upColor: c.up, downColor: c.down, wickUpColor: c.wickUp, wickDownColor: c.wickDown, borderVisible: !!c.borderVisible, borderUpColor: c.borderUp, borderDownColor: c.borderDown,
        priceFormat: {type: 'price', precision: dpOf(p), minMove: Math.pow(10, -dpOf(p))}, priceLineVisible: false, lastValueVisible: false, autoscaleInfoProvider: () => this.range ? {priceRange: {minValue: this.range[0], maxValue: this.range[1]}} : null});
      this.marks = new Marks(this); this.candle.attachPrimitive(this.marks);
      const last = p.fills[p.fills.length - 1], line = (price, color, title) => price == null ? null : this.candle.createPriceLine({price, color, title, lineVisible: false, axisLabelVisible: false, axisLabelTextColor: '#fff', lineWidth: 1});
      this.lv = {tp: line(p.tp0, c.positionTarget, 'Target'), sl: line(p.sl0, c.positionStop, 'Stop'), entry: line(p.entry, '#1D6FB8', 'Entry'), exit: line(last.exit, (R.rOf(p) ?? p.c) >= 0 ? '#128569' : '#C93A34', 'Exit')};
      this.ro = new ResizeObserver(() => { if (!this.touched && this.bars.length) requestAnimationFrame(() => { if (!this.dead) { this.hold = null; this.chart.timeScale().fitContent(); } }); }); this.ro.observe(el);
    }
    async load(tf) {
      const at = this.full ? null : this.now, id = this.job = {}; this.pause(); this.want = tf; this.tabs(); this.$('.trp-wait').hidden = false;
      let d = null, err = null;
      try {
        d = await best(this.p, tf);
        if (d && d.src === 'broker' && this.list.some(x => x < 60)) { this.list = this.list.filter(x => x >= 60); if (this.list.length < 2) this.list = [60, 300, 900]; }
      } catch (e) { err = e; }
      if (this.dead || this.job !== id) return;
      this.$('.trp-wait').hidden = true;
      if (!d) { this.$('[data-rp=src]').textContent = err ? 'Prices did not load.' : 'No price history is kept for this trade.'; if (!this.rows.length) this.$('.trp-wait').outerHTML = `<div class="trp-wait none"><p>${err ? 'The price feed did not answer.' : 'There is no price history for this market at that time.'}</p>${err ? '<button type="button" class="rv-btn" data-rp="again">Try again</button>' : ''}</div>`; return; }
      this.rows = d.rows; this.base = d.base; this.tf = this.want = d.tf; this.bars = R.bars(d.rows, d.tf); this.peak = R.peaks(d.rows, this.p, d.base);
      this.scale(); this.tabs(); this.touched = false; this.drawn = false;
      const off = d.gap && Math.abs(d.gap) > near(this.p) ? `, ${px(this.p, Math.abs(d.gap))} from your fill` : '';
      this.$('[data-rp=src]').textContent = `${d.src === 'broker' ? 'Your broker’s prices' : 'Deriv prices'}, built from ${d.base ? (d.base === d.tf ? 'whole ' + R.NAME[d.base] + ' candles' : R.NAME[d.base] + ' candles') : 'every tick'}${off}`;
      const inp = this.$('input'), N = d.rows.length; inp.max = N; this.host.querySelectorAll('button:disabled,input:disabled').forEach(b => { b.disabled = false; });
      const a = R.at(d.rows, this.p.openTime, d.base) / N * 100, b = R.at(d.rows, this.p.closeTime, d.base) / N * 100, bar = this.$('.trp-bar');
      bar.style.setProperty('--a', a.toFixed(2)); bar.style.setProperty('--b', b.toFixed(2)); bar.dataset.tone = tone(R.rOf(this.p) ?? this.p.c);
      this.chart.applyOptions({timeScale: {secondsVisible: d.tf < 60}});
      this.seek(at == null || !Number.isFinite(at) ? N : Math.max(1, R.at(d.rows, at, d.base)), true);
      this.hold = null; this.chart.timeScale().fitContent();
      if (this.o.onFacts) this.o.onFacts({ex: R.excursion(d.rows, this.p, d.base), src: d.src});
    }
    /* The whole picture stays still while it plays: candles, fills, and the stop and target when they fit. */
    scale() {
      const p = this.p, all = p.fills.map(f => f.exit).concat(p.entry); let lo = Math.min(...this.bars.map(b => b.low), ...all), hi = Math.max(...this.bars.map(b => b.high), ...all); const h = hi - lo || p.entry * 1e-4;
      [p.sl0, p.tp0].forEach(v => { if (v != null && Math.max(hi, v) - Math.min(lo, v) <= h * 3) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
      this.range = [lo, hi];
    }
    tabs() { const h = this.list.map(t => `<button type="button" data-tf="${t}" aria-pressed="${t === this.want}">${R.NAME[t]}</button>`).join(''), el = this.$('.trp-tf'); if (el._h !== h) { el.innerHTML = h; el._h = h; } }
    seek(n, force) {
      const N = this.rows.length, k = Math.max(1, Math.min(N, Math.round(n))); if (!N) return;
      this.n = n; const same = k === this.k && !force; this.k = k; this.full = k >= N;
      if (same) return;
      const {p, rows, base, tf} = this, part = this.full ? this.bars : R.bars(rows, tf, k), L = R.live(p, rows, k, base);
      this.now = this.full ? Infinity : (rows[k - 1].t + base) * 1000;
      const ts = this.chart.timeScale(), view = this.drawn ? this.hold || ts.getVisibleLogicalRange() : null; this.drawn = true;
      this.candle.setData(this.full ? part : part.concat(this.bars.slice(part.length).map(b => ({time: b.time}))));
      if (view) {                     // the library follows the newest candle: here the picture stays put
        ts.setVisibleLogicalRange(view); this.hold = view;           // it moves at the next frame, so a second jump before that must keep this view, not read the one in between
        requestAnimationFrame(() => requestAnimationFrame(() => { if (this.hold === view) this.hold = null; }));
      }
      const on = {entry: L.phase !== 'before' || this.full, exit: L.phase === 'after' || this.full}, atExit = v => on.exit && v != null && Math.abs(v - p.fills[p.fills.length - 1].exit) < (this.range[1] - this.range[0]) * 0.012; on.sl = on.entry && !atExit(p.sl0); on.tp = on.entry && !atExit(p.tp0);      // one label where the exit is the stop or the target
      Object.entries(this.lv).forEach(([key, l]) => { if (l) l.applyOptions({axisLabelVisible: !!on[key]}); });
      this.candle.applyOptions({lastValueVisible: !this.full, priceLineVisible: false});
      this.marks.redraw();
      const inp = this.$('input'), live = this.$('.trp-live'); inp.value = k; this.$('.trp-bar').style.setProperty('--at', (k / N * 100).toFixed(2));
      live.hidden = this.full;
      if (!this.full) {
        const t = parts(this.now), r = L.r == null && L.move != null ? (L.move >= 0 ? '+' : MINUS) + px(p, Math.abs(L.move)) : rTxt(L.r);
        live.className = 'trp-live ' + (L.phase === 'before' ? '' : tone(L.r ?? L.move));
        live.innerHTML = L.phase === 'before' ? `<b>Before your entry</b><span>${tf < 60 ? t.sec : t.time}</span>` : `<b>${L.phase === 'after' ? 'Closed ' : ''}${r || ''}</b><span>${L.phase === 'after' ? held(this.now - p.closeTime) + ' after' : held(this.now - p.openTime) + ' in'}</span>`;
      }
      inp.setAttribute('aria-valuetext', L.phase === 'before' ? 'Before the entry' : L.phase === 'after' ? 'After the exit' : `In the trade, ${rTxt(L.r)}`);
    }
    do_play() { if (this.playing) return this.pause(); if (!this.rows.length) return; if (this.k >= this.rows.length) this.seek(this.lead()); this.play(); }
    lead() { const a = R.at(this.rows, this.p.openTime, this.base), back = R.at(this.rows, this.p.openTime - this.tf * 12000, this.base); return Math.max(1, Math.min(back, a - 1)); }
    play() {
      this.playing = true; this.face();
      const a = R.at(this.rows, this.p.openTime, this.base), b = R.at(this.rows, this.p.closeTime, this.base), inTrade = Math.max(1, (this.p.closeTime - this.p.openTime) / 1000 / this.tf), secs = Math.max(5, Math.min(16, inTrade * 0.32)), rate = Math.max((b - a) / secs, this.rows.length / 60);
      let was = performance.now();
      const step = t => { if (!this.playing || this.dead) return; const dt = Math.min(0.1, (t - was) / 1000); was = t; this.seek(this.n + rate * dt * this.speed); if (this.k >= this.rows.length) return this.pause(); this.raf = requestAnimationFrame(step); };
      this.raf = requestAnimationFrame(step);
    }
    pause() { if (!this.playing) return; this.playing = false; cancelAnimationFrame(this.raf); this.face(); }
    face() { const b = this.$('[data-rp=play]'); b.innerHTML = this.playing ? ICO.pause + '<span>Pause</span>' : ICO.play + '<span>Play</span>'; b.setAttribute('aria-label', this.playing ? 'Pause the replay' : 'Play the replay'); }
    do_in() { this.pause(); this.seek(R.at(this.rows, this.p.openTime, this.base) + 1); }
    do_out() { this.pause(); this.seek(Math.min(this.rows.length - (R.at(this.rows, this.p.closeTime, this.base) + 1 < this.rows.length ? 1 : 0), R.at(this.rows, this.p.closeTime, this.base) + 1)); }
    do_speed() { this.speed = SPEED[(SPEED.indexOf(this.speed) + 1) % SPEED.length]; this.$('[data-rp=speed]').textContent = (this.speed === 0.5 ? '½' : this.speed) + '×'; }
    do_full() { const on = this.host.classList.toggle('full'); this.$('[data-rp=full]').innerHTML = on ? ICO.x : ICO.full; this.$('[data-rp=full]').setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen'); this.touched = false; }
    do_again() { this.$('.trp-wait').outerHTML = '<div class="trp-wait"><i></i></div>'; this.load(this.want); }
    destroy() { this.dead = true; this.pause(); this.ro.disconnect(); this.host.removeEventListener('click', this.tap); try { this.chart.remove(); } catch (_) {} this.host.innerHTML = ''; }
  }

  /* ── the review ── */
  const GOOD = ['Waited for my entry', 'Let it run', 'Cut it quickly', 'Kept my size'], BAD = ['Entered early', 'Chased it', 'Moved my stop', 'Closed too soon', 'Too big', 'Revenge trade'], NONE = 'Nothing stood out';
  const FEEL = ['Calm', 'Focused', 'Happy', 'Cautious', 'Anxious', 'FOMO', 'Frustrated'], WHY = ['Target too far', 'News', 'Structure changed', 'Fear', 'Other'];
  const ASK = ['What did I see before I entered?', 'What would I do again?', 'What will I change next time?'];
  const V = {p: null, list: [], o: {}, player: null, facts: null, saved: '', next: null, tour: null};
  const $ = id => document.getElementById(id);
  const isOpen = () => !!$('rv') && !$('rv').hidden;
  const books = () => safe(() => window.JPRO.getPlaybooksLocal(), []) || [];
  const byHand = p => p.reason === 'Manual' || p.reason === 'Quick close' || (p.reason === 'Closed' && ![p.sl0, p.tp0].some(l => l != null && p.sl0 != null && Math.abs(p.exit - l) <= Math.abs(p.entry - p.sl0) * 0.08));
  const feelOn = () => safe(() => TDAY._state().P.feel, false) === true;
  const seen = p => safe(() => TDAY.flagNames(p), []) || [];

  const FIELD = {note: 'noteTxt'};
  function save(patch) {
    const p = V.p; if (!p || V.o.readOnly) return;
    Object.entries(patch).forEach(([k, v]) => { p[FIELD[k] || k] = v; });
    V.saved = 'Saving…'; bar();
    window.JV3.mergeNote('trade:' + p.key, patch, s => { V.saved = s === 'failed' ? 'Not saved. Check your connection and tap again.' : s === 'device' ? 'Saved on this device' : 'All changes saved'; if (isOpen()) bar(); });
  }
  const opts = (f, list, cur, multi) => `<div class="rv-opts" role="group">${list.map(o => { const [v, t, c] = Array.isArray(o) ? o : [o, o, '']; return `<button type="button" class="${c || ''}" data-rv="${multi ? 'tag' : 'ans'}" data-f="${f}" data-v="${esc(v)}" aria-pressed="${multi ? cur.includes(v) : cur === v}">${esc(t)}</button>`; }).join('')}</div>`;
  function questions(p) {
    const pbs = books(), pb = pbs.find(b => b.id === p.playbookId), tags = p.tags || [], q = [];
    if (pbs.length) q.push({id: 'book', t: 'Which playbook was this?', done: !!pb || p.noBook === true, h: opts('book', pbs.slice(0, 8).map(b => [b.id, b.name]).concat([['', 'None of these']]), pb ? pb.id : p.noBook ? '' : null)
      + (pb && (pb.rules || []).length ? `<div class="rv-rules"><span>${pb.rules.filter(r => (p.checkedRules || []).includes(r.id)).length} of ${pb.rules.length} rules met. Tap to correct.</span>${pb.rules.map(r => `<button type="button" data-rv="rule" data-v="${esc(r.id)}" aria-pressed="${(p.checkedRules || []).includes(r.id)}">${esc(r.text)}</button>`).join('')}</div>` : '')});
    const f = seen(p);
    q.push({id: 'follow', t: 'Did you follow your plan?', done: !!p.follow, s: f.length ? `The app saw: ${f.map(x => x.toLowerCase()).join(', ')}.` : '', warn: f.length > 0, h: opts('follow', ['Yes', 'Partly', 'No'], p.follow)});
    q.push({id: 'grade', t: 'How good was the setup?', s: 'Judge the setup, not the result.', done: !!p.grade, h: opts('grade', ['A+', 'A', 'B', 'C', 'F'], p.grade)});
    q.push({id: 'exec', t: 'How well did you trade it?', done: !!p.exec, h: opts('exec', ['Excellent', 'Good', 'Average', 'Poor'], p.exec)});
    if (byHand(p)) q.push({id: 'why', t: 'Why did you close it?', done: !!p.why, h: opts('why', WHY, p.why)});
    const own = tags.filter(t => !GOOD.includes(t) && !BAD.includes(t) && t !== NONE);
    q.push({id: 'tags', t: 'What stood out?', s: 'Pick any that fit.', done: tags.length > 0, h: opts('tags', GOOD.map(t => [t, t, 'g']).concat(BAD.map(t => [t, t, 'b']), own, [NONE]), tags, true)});
    if (feelOn()) q.push({id: 'feel', t: 'How did you feel?', s: 'Only you can see this.', done: !!(p.feelIn && p.feelOut), h: `<span class="rv-sub">Going in</span>${opts('feelIn', FEEL, p.feelIn)}<span class="rv-sub">Coming out</span>${opts('feelOut', FEEL, p.feelOut)}`});
    q.push({id: 'note', t: 'One thing to remember', done: !!(p.noteTxt || '').trim(), h: `<textarea id="rvNote" maxlength="2000" rows="3" placeholder="In your own words" ${V.o.readOnly ? 'readonly' : ''}>${esc(p.noteTxt || '')}</textarea><div class="rv-asks">${ASK.map(a => `<button type="button" data-rv="ask" data-v="${esc(a)}">${esc(a)}</button>`).join('')}</div>`});
    return q;
  }
  function paintQ() {
    const box = $('rvQ'), q = questions(V.p), nx = q.find(x => !x.done);
    q.forEach((x, i) => {
      let li = box.querySelector(`[data-q="${x.id}"]`);
      if (!li) { li = document.createElement('li'); li.dataset.q = x.id; box.appendChild(li); }
      li.className = (x.done ? 'done' : '') + (nx && nx.id === x.id ? ' next' : '');
      const hd = `<i aria-hidden="true">${x.done ? '✓' : i + 1}</i><div class="rv-qt"><b>${esc(x.t)}</b>${x.s ? `<small class="${x.warn ? 'warn' : ''}">${esc(x.s)}</small>` : ''}</div>`;
      if (li._hd !== hd || li._h !== x.h) {
        const typing = x.id === 'note' && li.contains(document.activeElement);
        if (typing) { li.querySelector('i').textContent = x.done ? '✓' : i + 1; }
        else { const f = document.activeElement, keep = f && li.contains(f) ? [f.dataset.rv, f.dataset.f || '', f.dataset.v || ''] : null; li.innerHTML = `${hd}<div class="rv-qa">${x.h}</div>`; li._hd = hd; li._h = x.h; if (keep) { const b = [...li.querySelectorAll(`[data-rv="${keep[0]}"]`)].find(e => (e.dataset.f || '') === keep[1] && (e.dataset.v || '') === keep[2]); if (b) b.focus({preventScroll: true}); } }
      }
    });
    [...box.children].forEach(li => { if (!q.some(x => x.id === li.dataset.q)) li.remove(); });
    if (V.o.readOnly) box.querySelectorAll('button').forEach(b => { b.disabled = true; });
    bar();
  }
  function bar() {
    const el = $('rvBar'); if (!el || !V.p) return;
    const q = questions(V.p), n = q.filter(x => x.done).length, all = n === q.length, h = V.o.readOnly ? '<span class="rv-saved">Read only</span>' : `<span class="rv-saved" aria-live="polite">${esc(V.saved || (V.p.done ? 'Reviewed' : 'Saves as you tap'))}</span>
      <div class="rv-prog"><b>${n} of ${q.length}</b><div role="group" aria-label="${n} of ${q.length} answered">${q.map((x, i) => `<button type="button" class="${x.done ? 'on' : ''}" data-rv="goto" data-v="${x.id}" title="${esc(x.t)}" aria-label="${i + 1}: ${esc(x.t)}${x.done ? ', answered' : ''}"></button>`).join('')}</div></div>
      ${all ? '' : '<button type="button" class="rv-btn ghost" data-rv="nextq">What’s left</button>'}<button type="button" class="rv-btn ${all ? 'pri' : ''}" data-rv="finish">${all ? 'Finish review' : 'Finish for now'}</button>`;
    if (el._h !== h) { const f = document.activeElement, keep = f && el.contains(f) ? f.dataset.rv : null; el.innerHTML = h; el._h = h; if (keep) { const b = el.querySelector(`[data-rv="${keep}"]`); if (b) b.focus({preventScroll: true}); } }
  }
  const fact = (k, v, c) => v === '' || v == null ? '' : `<div><dt>${k}</dt><dd class="${c || ''}">${v}</dd></div>`;
  function session(p) {
    if (safe(() => PAIR_MAP[p.sym].market, '') === 'syn') return '';
    const N = {syd: 'Sydney', tyo: 'Tokyo', ldn: 'London', nyc: 'New York'}, o = safe(() => SESSIONS.state(p.openTime).open, []) || [];
    return o.length ? o.map(x => N[x] || x).slice(-2).join(' and ') : '';
  }
  function details() {
    const p = V.p, f = V.facts, d = R.risk(p), r = R.rOf(p), many = p.fills.length > 1, paper = p.account === 'paper', q = parts(p.openTime), q2 = parts(p.closeTime), same = day(p.openTime) === day(p.closeTime);
    const why = {'Stop loss': 'Stop hit', 'Take profit': 'Target hit', Manual: 'You closed it', 'Quick close': 'You closed it', Closed: Math.abs(p.exit - (p.sl0 ?? NaN)) <= (d || 0) * 0.08 ? 'Stop' : Math.abs(p.exit - (p.tp0 ?? NaN)) <= (d || 0) * 0.08 ? 'Target' : 'Closed'}[p.reason] || p.reason;
    const G = (t, rows) => rows.trim() ? `<h4>${t}</h4><dl>${rows}</dl>` : '';
    const approx = f && !f.ex.exact ? 'about ' : '', mfe = f && f.ex.mfe != null ? f.ex.mfe : p.mfeR, mae = f && f.ex.mae != null ? f.ex.mae : p.maeR;
    const slip = p.check && p.check.price ? (p.entry - p.check.price) * (p.side === 'buy' ? 1 : -1) : null;
    $('rvDet').innerHTML = `<div class="rv-res"><div class="rv-money ${tone(p.c)}"><span>Net result</span><b>${money(p.c)}</b></div>${r == null ? '' : `<b class="rv-r ${tone(r)}">${rTxt(r)}</b>`}</div>
      <div class="rv-facts">${G('When', fact('Opened', `${day(p.openTime)}, ${q.time}`) + fact('Closed', same ? q2.time : `${day(p.closeTime)}, ${q2.time}`) + fact('Held', held(p.closeTime - p.openTime)) + fact('Session', session(p)))}
      ${G('Prices', fact('Entry', px(p, p.entry)) + fact(many ? `Exit, average of ${p.fills.length}` : 'Exit', px(p, p.exit)) + fact('Stop', p.sl0 == null ? p.stopUnknown ? 'Not recorded' : 'Not set' : px(p, p.sl0), p.sl0 == null && !p.stopUnknown ? 'warn' : '') + fact('Target', p.tp0 == null ? p.stopUnknown ? 'Not recorded' : 'Not set' : px(p, p.tp0)) + fact('Size', p.unitsOnly ? `${(+p.units.toFixed(2)).toLocaleString('en-US')} units` : `${p.volume} lots`) + fact('Closed by', esc(why)))}
      ${G('In R', d ? fact('Planned', p.tp0 == null ? '' : (Math.abs(p.tp0 - p.entry) / d).toFixed(1) + 'R') + fact('Taken', rTxt(r), tone(r)) + fact('Best it offered', mfe == null ? '' : approx + rTxt(mfe)) + fact('Furthest against you', mae == null ? '' : approx + rTxt(mae)) : fact('Taken', p.stopUnknown ? 'Stop not recorded' : 'No stop, so no R'))}
      ${paper ? '' : G('Costs', fact('Before costs', `<span class="m">${money(Math.round((p.gross || 0) * 100))}</span>`) + fact('Commission', `<span class="m">${money(-Math.round((p.comm || 0) * 100))}</span>`) + fact('Swap', `<span class="m">${money(Math.round((p.swap || 0) * 100))}</span>`) + fact('Slippage', slip == null ? '' : Math.abs(slip) < Math.pow(10, -dpOf(p)) / 2 ? 'None' : `${px(p, Math.abs(slip))} ${slip > 0 ? 'worse' : 'better'}`))}
      ${G('At entry', fact('Timeframe', p.tf ? esc(String(p.tf).toUpperCase()) : '') + fact('ARIA checks', p.aria == null ? '' : `${p.aria} of 10`) + fact('Setup', esc(p.setup || '')))}</div>`;
  }
  function story() { const s = V.facts ? V.facts.story : []; const el = $('rvStory'); el.textContent = s.join(' '); el.hidden = !s.length; }
  function head() {
    const p = V.p, i = V.list.indexOf(p), n = V.list.length, hide = pref().hide, acct = safe(() => TDAY.acctName(p.account), '') || (p.account === 'paper' ? 'Paper' : isCtr(p) ? 'cTrader' : 'Imported');
    $('rvHd').innerHTML = `<button type="button" class="rv-ic" data-rv="close" aria-label="${esc(V.o.back || 'Back to the chart')}" title="${esc(V.o.back || 'Back to the chart')}">${ICO.back}</button><div class="rv-ttl">${flags(p)}<h2>${esc(p.pair)}</h2><span class="rv-side ${p.side}">${p.side === 'buy' ? 'Buy' : 'Sell'}</span><span class="rv-dim rv-when">${day(p.closeTime)}</span><span class="rv-chip ${/REAL/i.test(acct) ? 'real' : ''}">${esc(acct)}</span></div>
      <div class="rv-nav"><button type="button" class="rv-btn ghost" data-rv="hide" aria-pressed="${!!hide}" aria-label="${hide ? 'Show the money' : 'Hide the money'}" title="Judge the trade without seeing the money">${hide ? ICO.shut : ICO.eye}<span>${hide ? 'Show money' : 'Hide money'}</span></button><button type="button" class="rv-ic rv-q1" data-rv="tour" aria-label="Show me around" title="Show me around">?</button>${n > 1 ? `<button type="button" class="rv-ic" data-rv="prev" aria-label="Previous trade" ${i <= 0 ? 'disabled' : ''}>${ICO.back}</button><span class="rv-dim">${i + 1} of ${n}</span><button type="button" class="rv-ic" data-rv="next" aria-label="Next trade" ${i >= n - 1 ? 'disabled' : ''}>${ICO.fwd}</button>` : ''}</div>`;
    $('rv').classList.toggle('hide', !!hide);
  }
  function show(p) {
    if (V.player) V.player.destroy();
    Object.assign(V, {p, facts: null, saved: ''}); shut();
    const pl = $('rvRp'); pl.className = 'rv-card'; $('rvQ').innerHTML = '';
    head(); details(); story(); paintQ(); $('rv').scrollTop = 0;
    V.player = new Player(pl, p);
    facts(p).then(f => { if (V.p !== p || !f) return; V.facts = f; details(); story(); }).catch(() => {});
  }
  /* open(position, {list, back, readOnly, onClose}) */
  function open(p, o) {
    if (!p || !p.fills) return;
    let r = $('rv');
    if (!r) {
      r = document.createElement('div'); r.id = 'rv'; r.tabIndex = -1; r.setAttribute('role', 'dialog'); r.setAttribute('aria-modal', 'true'); r.setAttribute('aria-label', 'Trade review');
      r.innerHTML = '<header id="rvHd"></header><main class="rv-in"><aside id="rvDet" class="rv-card"></aside><div class="rv-main"><p id="rvStory" class="rv-story" hidden></p><section id="rvRp"></section><section class="rv-card rv-q"><h3>Your review</h3><ol id="rvQ"></ol></section></div></main><footer id="rvBar"></footer>';
      document.body.appendChild(r);
      r.addEventListener('click', tap); r.addEventListener('input', type);
    }
    V.o = o || {}; V.list = (V.o.list && V.o.list.length ? V.o.list : [p]).slice(); if (!V.list.includes(p)) V.list = [p];
    V.list.forEach(x => { x.stopUnknown = isCtr(x) && !x.fromApp; });     // opened in cTrader itself: no record of its first stop
    V.from = document.activeElement; r.hidden = false; V.over = document.documentElement.style.overflow; document.documentElement.style.overflow = 'hidden';
    show(p); r.focus({preventScroll: true});
    if (!V.o.readOnly && !pref().tour) setTimeout(() => { if (isOpen() && V.p === p) tour(); }, 1400);
  }
  function close() {
    const r = $('rv'); if (!r || r.hidden) return;
    flush(); shut(); endTour(); if (V.player) V.player.destroy(); V.player = null; r.hidden = true; document.documentElement.style.overflow = V.over || '';
    safe(() => V.from.focus({preventScroll: true})); const f = V.o.onClose; V.p = null; if (f) f();
  }
  /* Next question, once one is answered: a nudge on a phone, where it is below the fold. */
  function advance(id) {
    const q = questions(V.p), i = q.findIndex(x => x.id === id), nx = q.slice(i + 1).find(x => !x.done);
    if (nx && q[i].done) go(nx.id, true);
  }
  function go(id, soft) {
    const li = $('rvQ').querySelector(`[data-q="${id}"]`); if (!li) return;
    const a = li.getBoundingClientRect(), foot = $('rvBar').getBoundingClientRect().top;
    if (!soft || a.bottom > foot - 12) li.scrollIntoView({block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    if (!soft) { li.classList.add('ping'); setTimeout(() => li.classList.remove('ping'), 900); const b = li.querySelector('button,textarea'); if (b) b.focus({preventScroll: true}); }
  }
  let noteT = null;
  function flush() { if (noteT) { clearTimeout(noteT); noteT = null; const t = $('rvNote'); if (t && V.p) save({note: t.value.trim()}); } }
  function type(e) {
    if (e.target.id !== 'rvNote' || !V.p) return;
    V.p.noteTxt = e.target.value; clearTimeout(noteT); noteT = setTimeout(() => { flush(); paintQ(); }, 700); paintQ();
  }
  const ACT = {
    close, hide: () => { setPref({hide: !pref().hide}); head(); },
    prev: () => step(-1), next: () => step(1), tour: () => tour(true),
    ans: (v, b) => {
      const p = V.p, f = b.dataset.f, cur = p[f];
      if (f === 'book') save(v ? {playbookId: v, noBook: null} : {playbookId: null, noBook: p.noBook ? null : true, checkedRules: null}); else save({[f]: cur === v ? null : v});
      paintQ(); if (f !== 'feelIn') advance({feelOut: 'feel'}[f] || f);
    },
    tag: v => { let t = (V.p.tags || []).slice(); if (t.includes(v)) t = t.filter(x => x !== v); else t = v === NONE ? [v] : t.filter(x => x !== NONE).concat([v]).slice(-12); save({tags: t}); paintQ(); },
    rule: v => { const c = V.p.checkedRules || []; save({checkedRules: c.includes(v) ? c.filter(x => x !== v) : c.concat([v])}); paintQ(); },
    ask: v => { const t = $('rvNote'), had = t.value.replace(/\s+$/, ''); t.value = (had ? had + '\n' : '') + v + ' '; t.focus(); t.setSelectionRange(t.value.length, t.value.length); type({target: t}); },
    goto: v => go(v), nextq: () => { const x = questions(V.p).find(y => !y.done); if (x) go(x.id); },
    finish: () => { flush(); save({done: true}); finish(); },
    nexttodo: () => { const p = V.todo; shut(); if (p) show(p); }, endday: () => { close(); safe(() => TDAY.endDay()); }, limits: () => { close(); safe(() => TDAY.open('limits')); }, prep: () => { close(); safe(() => TDAY.open('today', 'prepare')); }, stay: shut,
    tnext: () => tourStep(1), tskip: () => endTour(true),
  };
  function tap(e) { const b = e.target.closest('[data-rv]'); if (b && ACT[b.dataset.rv] && !b.disabled) ACT[b.dataset.rv](b.dataset.v, b); }
  function step(d) { flush(); const i = V.list.indexOf(V.p) + d; if (V.list[i]) show(V.list[i]); }

  /* ── finished: the next trade, or the whole day's process, ticked only where it is true ── */
  function shut() { const d = $('rvDone'); if (d) d.remove(); }
  function finish() {
    shut();
    const p = V.p, rest = V.list.filter(x => x !== p && !x.follow && !x.done), pr = safe(() => TDAY.process(p), null), dayDone = pr && !pr.left, i = V.list.indexOf(p); V.todo = rest.find(x => V.list.indexOf(x) > i) || rest[0] || null;
    const el = document.createElement('div'); el.id = 'rvDone'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Review finished');
    const good = pr ? pr.rows.filter(x => x.ok).length : 0, full = pr && good === pr.rows.length;
    el.innerHTML = `<div class="rv-fin"><div class="rv-tick" aria-hidden="true"><svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="21"/><path d="M15 24.5l6.5 6.5L34 18"/></svg></div>
      <h3>${dayDone ? full ? 'That is a full trading day, done properly.' : 'Every trade today is reviewed.' : 'Trade reviewed.'}</h3>
      <p>${dayDone ? full ? 'You prepared, protected your account, kept to your plan and looked back at every trade. Repeat this and the results have something to stand on.' : `${good} of ${pr.rows.length} parts of your process today. The open ones are where tomorrow gets easier.` : V.todo ? `${plural(rest.length, 'more trade')} to look at. It takes about a minute each.` : 'It is in your journal, with your answers.'}</p>
      ${dayDone ? `<ul>${pr.rows.map((x, n) => `<li class="${x.ok ? 'ok' : ''}" style="--i:${n}"><i aria-hidden="true">${x.ok ? '✓' : ''}</i><div><b>${esc(x.t)}</b><span>${esc(x.s)}</span></div>${!x.ok && x.act ? `<button type="button" class="rv-link" data-rv="${x.act}">${esc(x.go)}</button>` : ''}</li>`).join('')}</ul>` : ''}
      <div class="rv-fa">${V.todo ? '<button type="button" class="rv-btn pri" data-rv="nexttodo">Next trade</button>' : dayDone && !pr.ended ? '<button type="button" class="rv-btn pri" data-rv="endday">Close the day</button>' : ''}<button type="button" class="rv-btn ${V.todo || (dayDone && !pr.ended) ? 'ghost' : 'pri'}" data-rv="close">${esc(V.o.back || 'Back to the chart')}</button></div></div>`;
    $('rv').appendChild(el); el.addEventListener('click', e => { if (e.target === el) shut(); });
    const b = el.querySelector('.rv-btn'); if (b) b.focus({preventScroll: true});
  }

  /* ── a short guided look, the first time, one thing at a time ── */
  const TOUR = [['#rvDet', 'What happened', 'The result, the prices and the costs, in one place. Hide the money if you want to judge the trade on its own.'],
    ['#rvStory', 'What the prices say', 'How much the trade offered, how much you took, and what price did next.'],
    ['#rvRp', 'Watch it again', 'Press Play to see the trade build candle by candle. The arrow is your entry, the dot is your exit, and the shaded part is what came after.'],
    ['.rv-q', 'Your side of it', 'A few quick taps. Rate the setup and your trading, not whether it made money.'],
    ['#rvBar', 'It counts as you go', 'Everything saves as you tap. This bar shows what is left.']];
  function tour(force) { if (!isOpen() || (V.tour && !force)) return; endTour(); V.tour = {i: -1}; tourStep(1); }
  function tourStep(d) {
    if (!V.tour) return; let i = V.tour.i + d;
    const live = TOUR.filter(t => { const e = $('rv').querySelector(t[0]); return e && e.offsetParent !== null || t[0] === '#rvBar'; });
    if (i >= live.length) return endTour(true);
    V.tour.i = i; const [sel, title, text] = live[i], t = $('rv').querySelector(sel);
    let el = $('rvTour'); if (!el) { el = document.createElement('div'); el.id = 'rvTour'; el.innerHTML = '<div class="rv-spot"></div><div class="rv-tip" role="dialog" aria-live="polite"></div>'; $('rv').appendChild(el); }
    if (sel === '.rv-q' || (sel === '#rvRp' && narrow())) t.scrollIntoView({block: 'start'}); else if (sel !== '#rvBar') $('rv').scrollTop = 0;
    const place = () => {
      const a = t.getBoundingClientRect(), top = Math.max(8, a.top - 6), bot = Math.min(innerHeight - 8, a.bottom + 6), s = el.querySelector('.rv-spot'), tip = el.querySelector('.rv-tip');
      Object.assign(s.style, {left: Math.max(4, a.left - 6) + 'px', top: top + 'px', width: Math.min(innerWidth - 8, a.width + 12) + 'px', height: bot - top + 'px'});
      const w = Math.min(320, innerWidth - 24), h = tip.offsetHeight, right = a.right + 18 + w < innerWidth, left = a.left - 18 - w > 0;
      let x = Math.max(12, Math.min(innerWidth - w - 12, a.left + a.width / 2 - w / 2)), y = bot + 14 + h < innerHeight ? bot + 14 : top - h - 14;
      if (y < 8) { y = Math.max(12, Math.min(innerHeight - h - 12, (top + bot) / 2 - h / 2)); if (right) x = a.right + 18; else if (left) x = a.left - 18 - w; else y = innerHeight - h - 16; }
      Object.assign(tip.style, {left: x + 'px', top: y + 'px', width: w + 'px'});
    };
    el.querySelector('.rv-tip').innerHTML = `<b>${title}</b><p>${text}</p><div><span>${i + 1} of ${live.length}</span><button type="button" class="rv-link" data-rv="tskip">${i + 1 < live.length ? 'Skip' : ''}</button><button type="button" class="rv-btn pri" data-rv="tnext">${i + 1 < live.length ? 'Next' : 'Start reviewing'}</button></div>`;
    place(); requestAnimationFrame(place); el.querySelector('[data-rv=tnext]').focus({preventScroll: true});
  }
  function endTour(done) { const el = $('rvTour'); if (el) el.remove(); if (V.tour && done) setPref({tour: 1}); V.tour = null; }

  document.addEventListener('keydown', e => {
    if (!isOpen()) return;
    const typing = /^(TEXTAREA|SELECT)$/.test(e.target.tagName) || (e.target.tagName === 'INPUT' && e.target.type !== 'range');
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); const f = $('rvRp').classList.contains('full'); if (V.tour) endTour(true); else if ($('rvDone')) shut(); else if (f) V.player.do_full(); else close(); }
    else if (e.key === ' ' && !typing && e.target.tagName !== 'BUTTON' && V.player) { e.preventDefault(); V.player.do_play(); }
    else if (e.key === 'Tab') {
      const box = $('rvTour') ? $('rvTour') : $('rvDone') || $('rv'), F = [...box.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea')].filter(x => x.offsetParent || x.getClientRects().length), a = document.activeElement; if (!F.length) return;
      if (!box.contains(a)) { e.preventDefault(); F[0].focus(); } else if (e.shiftKey && (a === F[0] || a === $('rv'))) { e.preventDefault(); F[F.length - 1].focus(); } else if (!e.shiftKey && a === F[F.length - 1]) { e.preventDefault(); F[0].focus(); }
    }
  }, true);
  addEventListener('resize', () => { if (V.tour) { V.tour.i--; tourStep(1); } });
  addEventListener('pagehide', flush);

  window.TREV = {open, close, isOpen, facts, Player, _v: V, _questions: questions,
    /* The trade's own prices, entry to exit, for the journal's best and worst figures. */
    inside: async p => { const d = await prices(p, Math.max(60, R.frames(p, false).pick)); if (!d) return null; const a = p.openTime / 1000, b = p.closeTime / 1000; return d.rows.filter(x => x.t >= a && x.t + d.base <= b).map(x => ({time: x.t, open: x.o, high: x.h, low: x.l, close: x.c})); }};
})();
