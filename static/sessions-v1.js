/* Market sessions clock (desktop header + panel).
   Sydney, Tokyo, London and New York by each city's own clock (so daylight
   saving is handled by the browser), drawn on the trader's own day.
   Context only: it never changes analysis, orders or the checklist. */
(function () {
  'use strict';
  const CITIES = [
    { id: 'syd', name: 'Sydney',   short: 'SYD', tz: 'Australia/Sydney', open: 7, close: 16, col: '#38BDF8', lightCol: '#0369A1', ccy: ['AUD', 'NZD'] },
    { id: 'tyo', name: 'Tokyo',    short: 'TYO', tz: 'Asia/Tokyo',       open: 9, close: 18, col: '#F472B6', lightCol: '#BE185D', ccy: ['JPY'] },
    { id: 'ldn', name: 'London',   short: 'LDN', tz: 'Europe/London',    open: 8, close: 17, col: '#34D399', lightCol: '#047857', ccy: ['GBP', 'EUR', 'CHF', 'XAU', 'XAG'] },
    { id: 'nyc', name: 'New York', short: 'NY',  tz: 'America/New_York', open: 8, close: 17, col: '#F2B544', lightCol: '#B45309', ccy: ['USD', 'CAD'] },
  ];
  function isLight() {
    const t = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme');
    return t === 'light' || t === 'forest';
  }
  function sessPal() {
    if (typeof window !== 'undefined' && window.CHART_THEME && window.CHART_THEME.get) {
      const s = window.CHART_THEME.get().sessions;
      if (s) return s;
    }
    return isLight()
      ? { syd: '#0369A1', tyo: '#BE185D', ldn: '#047857', nyc: '#B45309', overlap: '#1D4ED8', overlapAlt: '#6D28D9', off: '#475569' }
      : { syd: '#38BDF8', tyo: '#F472B6', ldn: '#34D399', nyc: '#F2B544', overlap: '#60A5FA', overlapAlt: '#A78BFA', off: '#94A3B8' };
  }
  function cityCol(c) { const sp = sessPal(); return sp[c.id] || (isLight() ? c.lightCol : c.col); }
  const MIN = 60000, STEP = 5 * MIN;
  const fmtCache = {};
  function parts(t, tz) {
    const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' }));
    const o = {}; for (const p of f.formatToParts(t)) o[p.type] = p.value;
    return { wd: o.weekday, h: +o.hour, m: +o.minute };
  }
  // Forex week: Sunday 17:00 to Friday 17:00, New York time.
  function fxClosed(t) {
    const p = parts(t, 'America/New_York');
    return p.wd === 'Sat' || (p.wd === 'Fri' && p.h >= 17) || (p.wd === 'Sun' && p.h < 17);
  }
  function cityOpen(c, t) {
    if (fxClosed(t)) return false;
    const p = parts(t, c.tz); const h = p.h + p.m / 60;
    // A city trades on its own weekdays only (Sydney's Saturday morning is not a session).
    return p.wd !== 'Sat' && p.wd !== 'Sun' && h >= c.open && h < c.close;
  }
  function openSet(t) { return CITIES.filter(c => cityOpen(c, t)).map(c => c.id); }
  // Next time the given test changes value, scanning in 5-minute steps (up to 3 days).
  function nextChange(t0, test) {
    const v = test(t0); let t = Math.ceil(t0 / STEP) * STEP;
    for (let i = 0; i < 3 * 288; i++, t += STEP) if (test(t) !== v) return t;
    return null;
  }
  function dur(ms) {
    const m = Math.max(0, Math.round(ms / MIN)); const h = Math.floor(m / 60), r = m % 60;
    return h ? `${h}h ${String(r).padStart(2, '0')}m` : `${r}m`;
  }
  const S = {
    useUtc: false,
    now: () => Date.now(),
    tz() { return S.useUtc ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone; },
    clock(t) { return new Intl.DateTimeFormat('en-GB', { timeZone: S.tz(), hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(t); },
    tzLabel() {
      if (S.useUtc) return 'UTC';
      const z = S.tz(); const city = z.split('/').pop().replace(/_/g, ' ');
      const off = -new Date(S.now()).getTimezoneOffset() / 60;
      return `${city} (UTC${off >= 0 ? '+' : ''}${off})`;
    },
    // Midnight of the viewer's current day, in ms.
    dayStart(t) { const p = parts(t, S.tz()); return t - (p.h * 60 + p.m) * MIN - (t % MIN); },
  };

  function pairCities(sym) {
    const p = (typeof PAIR_MAP !== 'undefined' && PAIR_MAP[sym]) || null;
    if (!p) return { kind: 'fx', ids: [] };
    if (p.market === 'syn' || p.market === 'basket' || p.market === 'crypto') return { kind: p.market === 'crypto' ? 'crypto' : 'syn', ids: [] };
    const m = /^([A-Z]{3})\/([A-Z]{3})$/.exec(p.label || '');
    const ccys = m ? [m[1], m[2]] : [];
    return { kind: 'fx', label: p.label, ids: CITIES.filter(c => c.ccy.some(x => ccys.includes(x))).map(c => c.id) };
  }

  function state(t) {
    const open = openSet(t);
    const closed = fxClosed(t);
    let headline, sub, endsAt = null, startedAt = null;
    const names = open.map(id => CITIES.find(c => c.id === id).name);
    if (closed) {
      const re = nextChange(t, fxClosed);
      headline = 'Weekend · forex closed'; sub = re ? `Opens ${S.clockDay(re)} · in ${dur(re - t)}` : '';
    } else {
      const allOpen = x => open.every(id => cityOpen(CITIES.find(c => c.id === id), x));
      const someNew = x => CITIES.some(c => !open.includes(c.id) && cityOpen(c, x));
      const joinAt = nextChange(t, someNew);
      const joiner = joinAt && CITIES.find(c => !open.includes(c.id) && cityOpen(c, joinAt + MIN));
      if (open.length) {
        endsAt = nextChange(t, allOpen);
        let x = Math.floor(t / STEP) * STEP; for (let i = 0; i < 288 && allOpen(x - STEP); i++) x -= STEP; startedAt = x;
        if (open.length >= 2) {
          headline = names.join(' + ') + ' overlap';
          sub = open.includes('ldn') && open.includes('nyc') ? 'The busiest hours of the day' : 'Two centres trading at once';
        } else {
          headline = names[0] + ' session';
          sub = open[0] === 'syd' ? 'Quieter hours, spreads can be wider' : 'One centre trading';
        }
        if (joiner && endsAt && joinAt < endsAt) sub += ` · ${joiner.name} opens in ${dur(joinAt - t)}`;
      } else {
        headline = 'Between sessions'; sub = joiner ? `${joiner.name} opens next · thin trading, spreads can be wider` : 'Thin trading, spreads can be wider';
        endsAt = joinAt;
      }
    }
    return { t, open, closed, headline, sub, endsAt, startedAt };
  }
  S.clockDay = function (t) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: S.tz(), hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(t);
  };

  function cityStatus(c, t) {
    const isOpen = cityOpen(c, t);
    const nx = nextChange(t, x => cityOpen(c, x));
    if (isOpen) return { open: true, text: nx ? `Closes in ${dur(nx - t)}` : 'Open' };
    return { open: false, text: nx ? `Opens in ${dur(nx - t)}` : 'Closed' };
  }

  // ---------- header cell ----------
  function cellHTML(st) {
    const tags = CITIES.map(c => `<span class="ssn-tag${st.open.includes(c.id) ? ' on' : ''}" style="--c:${cityCol(c)}"><i></i>${c.short}</span>`).join('');
    return `<span class="stat-lbl ssn-lbl">Sessions</span><span class="ssn-tags">${tags}</span>`;
  }

  // ---------- panel ----------
  function panelHTML(sym) {
    const t = S.now(); const st = state(t);
    const d0 = S.dayStart(t), d1 = d0 + 24 * 60 * MIN;
    const pc = pairCities(sym);
    const pct = x => ((x - d0) / (d1 - d0) * 100).toFixed(3);
    // Bars: runs of open slots for each city across the viewer's day.
    function runs(test) {
      const out = []; let s = null;
      for (let x = d0; x <= d1; x += STEP) {
        const on = x < d1 && test(x);
        if (on && s === null) s = x; if (!on && s !== null) { out.push([s, x]); s = null; }
      }
      return out;
    }
    const lanes = CITIES.map(c => {
      const r = runs(x => cityOpen(c, x));
      const cs = cityStatus(c, t);
      const rr = r.slice(); if (rr.length > 1 && rr[0][0] === d0 && rr[rr.length - 1][1] === d1) { const f = rr.shift(); rr[rr.length - 1] = [rr[rr.length - 1][0], f[1]]; }
      const hrs = rr.map(([a, b]) => `${S.clock(a)}–${S.clock(b)}`).join(', ') || 'Closed today';
      const bars = r.map(([a, b]) => `<span class="ssn-bar" style="left:${pct(a)}%;width:${(pct(b) - pct(a)).toFixed(3)}%"></span>`).join('');
      const mine = pc.ids.includes(c.id);
      return `<div class="ssn-lane${cs.open ? ' on' : ''}${mine ? ' mine' : ''}" style="--c:${cityCol(c)}">
        <div class="ssn-city"><b><i></i>${c.name}</b><span>${hrs}</span></div>
        <div class="ssn-track">${bars}</div>
        <div class="ssn-st">${cs.open ? '<em>Open</em>' : ''}${cs.text}</div></div>`;
    }).join('');
    const ov = runs(x => openSet(x).length >= 2).map(([a, b]) => {
      const set = openSet(a + STEP).map(id => CITIES.find(c => c.id === id).short).join('·');
      return `<span class="ssn-ov${set.includes('LDN') && set.includes('NY') ? ' hot' : ''}" style="left:${pct(a)}%;width:${(pct(b) - pct(a)).toFixed(3)}%" title="${set}">${(b - a) >= 150 * MIN ? `<span>${set}</span>` : ''}</span>`;
    }).join('');
    const wk = runs(fxClosed).map(([a, b]) => `<span class="ssn-wk" style="left:${pct(a)}%;width:${(pct(b) - pct(a)).toFixed(3)}%">${(b - a) >= 4 * 60 * MIN ? '<span>Weekend · forex closed</span>' : ''}</span>`).join('');
    const nowF = (t - d0) / (d1 - d0);
    const ticks = [0, 3, 6, 9, 12, 15, 18, 21, 24].filter(h => Math.abs(h / 24 - nowF) > 0.05).map(h => `<span style="left:${(h / 24 * 100).toFixed(3)}%">${String(h % 24).padStart(2, '0')}</span>`).join('');
    const prog = st.endsAt && st.startedAt ? Math.min(100, Math.max(0, (t - st.startedAt) / (st.endsAt - st.startedAt) * 100)) : 0;
    const sp = sessPal();
    const heroCol = st.open.length >= 2 ? (st.open.includes('ldn') && st.open.includes('nyc') ? sp.overlap : sp.overlapAlt) : st.open.length ? cityCol(CITIES.find(c => c.id === st.open[0])) : sp.off;
    let note;
    if (pc.kind === 'syn') note = 'Synthetic indices trade around the clock. Sessions do not apply to them.';
    else if (pc.kind === 'crypto') note = 'Crypto trades around the clock, but it is usually busiest while London and New York are open.';
    else if (pc.label && pc.ids.length) note = `<b>${pc.label}</b> usually moves most while ${pc.ids.map(id => CITIES.find(c => c.id === id).name).join(' and ')} ${pc.ids.length > 1 ? 'are' : 'is'} open. Those rows are marked.`;
    else note = 'Overlaps, when two centres trade at once, are usually the busiest hours.';
    return `<div class="ssn-head"><div><div class="ssn-title">Market sessions</div><div class="ssn-sub">${S.clockDay(t)} · ${S.tzLabel()}</div></div>
      <div class="ssn-seg" role="group" aria-label="Clock"><button type="button" data-utc="0" class="${S.useUtc ? '' : 'on'}">Your time</button><button type="button" data-utc="1" class="${S.useUtc ? 'on' : ''}">UTC</button></div></div>
      <div class="ssn-hero" style="--c:${heroCol}"><div class="ssn-hero-l"><span class="ssn-pulse"></span><div><div class="ssn-hl">${st.headline}</div><div class="ssn-hs">${st.sub}</div></div></div>
        ${st.endsAt && !st.closed ? `<div class="ssn-hero-r"><span>${st.open.length ? (st.open.length > 1 ? 'Overlap ends in' : 'Closes in') : 'Next opens in'}</span><b>${dur(st.endsAt - t)}</b><span>at ${S.clock(st.endsAt)}</span></div>` : ''}
        ${prog ? `<div class="ssn-prog"><i style="width:${prog.toFixed(1)}%"></i></div>` : ''}</div>
      <div class="ssn-grid" style="--now:${pct(t)}%">
        <div class="ssn-axis"><div></div><div class="ssn-ticks">${ticks}</div><div></div></div>
        <div class="ssn-lanes">${lanes}
          <div class="ssn-lane ssn-ovl"><div class="ssn-city"><b>Overlaps</b><span>Two centres open</span></div><div class="ssn-track">${ov}</div><div class="ssn-st"></div></div>
          <div class="ssn-shade">${wk}</div>
          <div class="ssn-now"><span>${S.clock(t)}</span></div>
        </div>
      </div>
      <div class="ssn-note">${note}</div>
      <div class="ssn-foot">Hours by each city's own clock (daylight saving included). A guide to when markets are busiest, not a rule; it never changes the check.</div>`;
  }

  const CSS = `
  @media (min-width:1000px){.topbar-stat.ssn-old{display:none!important}}
  @media (max-width:999px){.ssn-cell,.ssn-pop{display:none!important}}
  .ssn-cell{position:relative;cursor:pointer;border-radius:10px;padding:4px 10px!important;gap:3px!important}
  .ssn-cell:hover,.ssn-cell[aria-expanded=true]{background:rgba(255,255,255,.05)}
  .ssn-cell .ssn-lbl{font-size:12px!important}
  .ssn-tags{display:flex;gap:4px}
  .ssn-tag{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 6px;border-radius:6px;font-size:11px;font-weight:600;letter-spacing:.04em;color:rgba(255,255,255,.32);background:rgba(255,255,255,.035)}
  .ssn-tag i{width:5px;height:5px;border-radius:50%;background:rgba(255,255,255,.22)}
  .ssn-tag.on{color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
  .ssn-tag.on i{background:var(--c);box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 25%,transparent)}
  .ssn-pop{position:fixed;z-index:9000;width:700px;opacity:1;isolation:isolate;padding:18px 20px 16px;border:1px solid rgba(255,255,255,.08);border-radius:16px;background:#0d121b;box-shadow:0 24px 60px rgba(0,0,0,.55);color:var(--tx-1,#E7ECF3);font-family:inherit;font-variant-numeric:tabular-nums}
  .ssn-pop[hidden]{display:none}
  .ssn-head{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px}
  .ssn-title{font-size:16px;font-weight:600}
  .ssn-sub{font-size:12px;color:var(--tx-3,#7C8798);margin-top:3px}
  .ssn-seg{display:flex;padding:3px;border-radius:999px;background:rgba(255,255,255,.05)}
  .ssn-seg button{border:0;background:transparent;color:var(--tx-3,#7C8798);font:inherit;font-size:12px;font-weight:500;padding:5px 12px;border-radius:999px;cursor:pointer}
  .ssn-seg button.on{background:rgba(255,255,255,.1);color:var(--tx-1,#E7ECF3)}
  .ssn-hero{position:relative;display:flex;justify-content:space-between;align-items:center;padding:14px 16px 18px;border-radius:12px;background:linear-gradient(90deg,color-mix(in srgb,var(--c) 16%,transparent),rgba(255,255,255,.02) 70%);border:1px solid color-mix(in srgb,var(--c) 22%,transparent);overflow:hidden}
  .ssn-hero-l{display:flex;gap:12px;align-items:center}
  .ssn-pulse{width:10px;height:10px;border-radius:50%;background:var(--c);box-shadow:0 0 0 4px color-mix(in srgb,var(--c) 22%,transparent);animation:ssnp 2.4s ease-in-out infinite}
  @keyframes ssnp{50%{box-shadow:0 0 0 7px color-mix(in srgb,var(--c) 8%,transparent)}}
  .ssn-hl{font-size:18px;font-weight:600}
  .ssn-hs{font-size:13px;color:var(--tx-2,#AEB7C4);margin-top:2px}
  .ssn-hero-r{display:flex;flex-direction:column;align-items:flex-end;font-size:12px;color:var(--tx-3,#7C8798)}
  .ssn-hero-r b{font-size:22px;font-weight:500;color:var(--tx-1,#E7ECF3);line-height:1.2}
  .ssn-prog{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.05)}
  .ssn-prog i{display:block;height:100%;background:var(--c)}
  .ssn-grid{margin-top:16px;--cityw:168px;--stw:124px}
  .ssn-axis{display:grid;grid-template-columns:var(--cityw) 1fr var(--stw);height:16px}
  .ssn-ticks{position:relative;font-size:11px;color:var(--tx-3,#7C8798)}
  .ssn-ticks span{position:absolute;transform:translateX(-50%)}
  .ssn-lanes{position:relative}
  .ssn-lane{display:grid;grid-template-columns:var(--cityw) 1fr var(--stw);align-items:center;height:44px;border-top:1px solid rgba(255,255,255,.05)}
  .ssn-city b{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:500}
  .ssn-city b i{width:8px;height:8px;border-radius:3px;background:var(--c)}
  .ssn-city span{display:block;font-size:11px;color:var(--tx-3,#7C8798);margin:2px 0 0 16px}
  .ssn-lane.mine .ssn-city b::after{content:'YOUR PAIR';font-size:9px;font-weight:600;letter-spacing:.06em;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent);border-radius:4px;padding:2px 5px;white-space:nowrap}
  .ssn-city b{white-space:nowrap}
  .ssn-track{position:relative;height:100%;background:repeating-linear-gradient(90deg,rgba(255,255,255,.04) 0 1px,transparent 1px calc(100%/8))}
  .ssn-bar{position:absolute;top:13px;height:18px;border-radius:6px;background:color-mix(in srgb,var(--c) 30%,transparent);border:1px solid color-mix(in srgb,var(--c) 55%,transparent)}
  .ssn-lane.on .ssn-bar{background:color-mix(in srgb,var(--c) 70%,transparent);border-color:var(--c)}
  .ssn-st{padding-left:14px;font-size:12px;color:var(--tx-3,#7C8798);white-space:nowrap}
  .ssn-st em{display:block;font-style:normal;font-weight:600;color:var(--c);font-size:12px}
  .ssn-ovl .ssn-city b{color:var(--tx-2,#AEB7C4)}
  .ssn-lane.ssn-ovl{height:40px}
  .ssn-ov{position:absolute;top:13px;height:18px;border-radius:6px;background:repeating-linear-gradient(135deg,rgba(167,139,250,.38) 0 5px,rgba(167,139,250,.18) 5px 10px);border:1px solid rgba(167,139,250,.6);overflow:hidden}
  .ssn-ov.hot{background:repeating-linear-gradient(135deg,rgba(96,165,250,.5) 0 5px,rgba(96,165,250,.25) 5px 10px);border-color:#60A5FA}
  .ssn-ov span{display:block;font-size:10px;font-weight:600;line-height:16px;padding-left:6px;color:#fff;white-space:nowrap}
  .ssn-shade,.ssn-now{position:absolute;top:0;bottom:0;left:var(--cityw);right:var(--stw);pointer-events:none}
  .ssn-wk{position:absolute;top:0;bottom:0;display:grid;place-items:center;background:repeating-linear-gradient(135deg,rgba(255,255,255,.035) 0 6px,transparent 6px 12px)}
  .ssn-wk span{font-size:12px;font-weight:500;color:var(--tx-3,#7C8798);background:#0d121b;padding:3px 8px;border-radius:6px}
  .ssn-now::before{content:'';position:absolute;top:-4px;bottom:0;left:var(--now);width:2px;margin-left:-1px;background:#fff;box-shadow:0 0 10px rgba(255,255,255,.5)}
  .ssn-now span{position:absolute;top:-24px;left:var(--now);transform:translateX(-50%);padding:1px 6px;border-radius:5px;background:#fff;color:#0a0e16;font-size:11px;font-weight:600}
  .ssn-note{margin-top:14px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.035);font-size:13px;color:var(--tx-2,#AEB7C4)}
  .ssn-note b{color:var(--tx-1,#E7ECF3);font-weight:600}
  .ssn-foot{margin-top:10px;font-size:11px;color:var(--tx-3,#7C8798)}
  [data-theme="light"] .ssn-cell:hover,[data-theme="light"] .ssn-cell[aria-expanded=true]{background:rgba(15,23,42,.05)}
  [data-theme="light"] .ssn-tag{color:#475569;background:rgba(15,23,42,.05)}
  [data-theme="light"] .ssn-tag i{background:#94A3B8}
  [data-theme="light"] .ssn-tag.on{color:var(--c);background:color-mix(in srgb,var(--c) 12%,transparent)}
  [data-theme="light"] .ssn-pop{background:#FFFFFF;border-color:rgba(15,23,42,.14);box-shadow:0 20px 52px rgba(15,23,42,.16);color:#0F172A}
  [data-theme="light"] .ssn-seg{background:#F1F5F9}
  [data-theme="light"] .ssn-seg button.on{background:#FFFFFF;color:#0F172A;box-shadow:0 1px 2px rgba(15,23,42,.12)}
  [data-theme="light"] .ssn-hero{background:linear-gradient(90deg,color-mix(in srgb,var(--c) 12%,transparent),#F8FAFC 70%);border-color:color-mix(in srgb,var(--c) 28%,transparent)}
  [data-theme="light"] .ssn-hero-r b{color:#0F172A}
  [data-theme="light"] .ssn-prog{background:rgba(15,23,42,.08)}
  [data-theme="light"] .ssn-lane{border-top-color:rgba(15,23,42,.08)}
  [data-theme="light"] .ssn-track{background:repeating-linear-gradient(90deg,rgba(15,23,42,.06) 0 1px,transparent 1px calc(100%/8))}
  [data-theme="light"] .ssn-bar{background:color-mix(in srgb,var(--c) 22%,transparent);border-color:color-mix(in srgb,var(--c) 55%,transparent)}
  [data-theme="light"] .ssn-lane.on .ssn-bar{background:color-mix(in srgb,var(--c) 50%,transparent);border-color:var(--c)}
  [data-theme="light"] .ssn-ov{background:repeating-linear-gradient(135deg,rgba(109,40,217,.28) 0 5px,rgba(109,40,217,.14) 5px 10px);border-color:#6D28D9}
  [data-theme="light"] .ssn-ov.hot{background:repeating-linear-gradient(135deg,rgba(29,78,216,.34) 0 5px,rgba(29,78,216,.16) 5px 10px);border-color:#1D4ED8}
  [data-theme="light"] .ssn-ov span{color:#0F172A}
  [data-theme="light"] .ssn-wk{background:repeating-linear-gradient(135deg,rgba(15,23,42,.05) 0 6px,transparent 6px 12px)}
  [data-theme="light"] .ssn-wk span{background:#FFFFFF;color:#475569;border:1px solid rgba(15,23,42,.12)}
  [data-theme="light"] .ssn-now::before{background:#0F172A;box-shadow:0 0 8px rgba(15,23,42,.25)}
  [data-theme="light"] .ssn-now span{background:#0F172A;color:#FFFFFF}
  [data-theme="light"] .ssn-note{background:#F8FAFC;color:#334155}
  [data-theme="light"] .ssn-note b{color:#0F172A}`;

  let cell, pop, timer;
  function curSym() { try { return Function('return typeof S !== "undefined" && S.sym || ""')(); } catch (_) { return ''; } }
  function render() {
    if (!cell) return;
    cell.innerHTML = cellHTML(state(S.now()));
    if (pop && !pop.hidden) { pop.innerHTML = panelHTML(curSym()); place(); }
  }
  function place() {
    const r = cell.getBoundingClientRect();
    pop.style.top = (r.bottom + 10) + 'px';
    pop.style.left = Math.max(12, Math.min(window.innerWidth - 712, r.left + r.width / 2 - 350)) + 'px';
  }
  function toggle(open) {
    open = open == null ? pop.hidden : open;
    pop.hidden = !open; cell.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) render();
  }
  function mount() {
    if (cell) return;
    const old = document.getElementById('topSession');
    const host = old && old.closest('.topbar-stat');
    if (!host) return;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    cell = document.createElement('div');
    cell.className = 'topbar-stat ssn-cell'; cell.tabIndex = 0; cell.setAttribute('role', 'button');
    cell.setAttribute('aria-haspopup', 'dialog'); cell.setAttribute('aria-expanded', 'false');
    cell.title = 'Which trading sessions are open now';
    host.after(cell); host.classList.add('ssn-old');
    pop = document.createElement('div'); pop.className = 'ssn-pop'; pop.hidden = true; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Market sessions');
    document.body.appendChild(pop);
    cell.addEventListener('click', e => { e.stopPropagation(); toggle(); });
    cell.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    pop.addEventListener('click', e => { const b = e.target.closest('[data-utc]'); if (b) { S.useUtc = b.dataset.utc === '1'; render(); } e.stopPropagation(); });
    document.addEventListener('click', e => { if (!pop.hidden && !cell.contains(e.target)) toggle(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden) toggle(false); });
    window.addEventListener('resize', () => { if (!pop.hidden) place(); });
    window.addEventListener('protrader:theme', render);
    render(); timer = setInterval(render, 30000);
  }
  S.mount = mount; S.render = render; S.toggle = t => toggle(t); S.state = state; S.CITIES = CITIES;
  window.SESSIONS = S;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
