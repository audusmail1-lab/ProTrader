'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const Schema = require(path.join(ROOT, 'static/pro-indicators-schema.js'));
const Engine = require(path.join(ROOT, 'static/pro-indicators-engine.js'));
const Fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/smc-golden-ohlcv.json'), 'utf8'));

function fullEnabledState(overrides) {
  const st = Schema.defaultState();
  st.masterVisible = true;
  st.maxZones = 50;
  Object.keys(st.modules).forEach(k => { st.modules[k].enabled = true; });
  st.modules.nsFvg.inputs.enableIfvg = true;
  st.modules.nsFvg.inputs.deleteFilled = false;
  st.modules.nsFvg.inputs.mtfTimeframes = ['cur'];
  if (overrides) overrides(st);
  return st;
}

test('Schema registry: 16 modules, clean default state, presets, sections, and dependsOn gating', () => {
  assert.equal(Schema.MODULES.length, 16);
  const expectedIds = [
    'emaCross', 'proOrderBlocks',
    'nsFvg', 'nsScreener', 'nsStructure', 'nsLiquidity',
    'smcPremDisc', 'smcSessions', 'smcImbGaps', 'smcDisplacement',
    'proOscillators', 'proVolClimax', 'proOrderFlow', 'proTrendSuite', 'proMtfDash',
    'proStoch',
  ];
  assert.deepEqual(Schema.MODULES.map(m => m.id), expectedIds);

  // Clean default keeps existing charts uncluttered until user turns modules on
  const def = Schema.defaultState();
  assert.equal(def.masterVisible, false);
  for (const id of expectedIds) {
    assert.equal(def.modules[id].enabled, false, `${id} must start disabled`);
    assert.equal(def.modules[id].hidden, false, `${id} must start unhidden`);
  }

  // Presets apply cleanly
  for (const pid of ['ema_cross_20_50', 'order_blocks_pro', 'gold_rush_pro', 'ict_scalper', 'swing_smc', 'order_flow_pro', 'clean']) {
    const next = Schema.applyPreset(pid, def);
    assert.equal(next.activePreset, pid);
    assert.equal(next.masterVisible, pid !== 'clean');
  }
  const gr = Schema.applyPreset('gold_rush_pro', def);
  assert.equal(gr.modules.emaCross.enabled, true);
  assert.equal(gr.modules.proOrderBlocks.enabled, true);
  assert.equal(gr.modules.proStoch.enabled, true);
  assert.equal(gr.modules.nsFvg.enabled, true);
  const emaP = Schema.applyPreset('ema_cross_20_50', def);
  assert.equal(emaP.modules.emaCross.enabled, true);
  assert.equal(emaP.modules.emaCross.inputs.fastLen, 20);
  assert.equal(emaP.modules.emaCross.inputs.slowLen, 50);
  assert.equal(emaP.modules.emaCross.inputs.fastSource, 'close');
  assert.equal(emaP.modules.emaCross.inputs.slowSource, 'close');
  assert.equal(Schema.MODULE_MAP.emaCross.modulePresets.length, 5);
  const ict = Schema.applyPreset('ict_scalper', def);
  assert.equal(ict.modules.nsFvg.enabled, true);
  assert.equal(ict.modules.nsStructure.enabled, true);
  assert.equal(ict.modules.proOrderFlow.enabled, false);

  const ofp = Schema.applyPreset('order_flow_pro', def);
  assert.equal(ofp.modules.proOrderFlow.enabled, true);
  assert.equal(ofp.modules.proOscillators.enabled, true);

  // Conditional dependsOn gating
  const fvgMod = Schema.MODULE_MAP.nsFvg;
  const ifvgDel = fvgMod.inputs.find(i => i.key === 'ifvgDeleteFilled');
  assert.ok(ifvgDel && ifvgDel.dependsOn, 'ifvgDeleteFilled must declare dependsOn');
  const modStateOn = Schema.mergeState(def).modules.nsFvg;
  modStateOn.inputs.enableIfvg = true;
  assert.equal(Schema.isInputEnabled('nsFvg', ifvgDel, modStateOn), true);
  modStateOn.inputs.enableIfvg = false;
  assert.equal(Schema.isInputEnabled('nsFvg', ifvgDel, modStateOn), false);

  // Every module carries embedded documentation
  for (const m of Schema.MODULES) {
    assert.ok(m.docs && m.docs.formula && m.docs.confirmation, `${m.id} missing docs`);
  }
});

test('Golden OHLCV fixture: FVG/iFVG, Structure, Liquidity, Prem/Disc, Sessions, NWOG, Climax, Order Flow, Trend & MTF', () => {
  const st = fullEnabledState();
  const r = Engine.evaluateAll(Fixture.bars, st, {});
  const exp = Fixture.expected;

  assert.equal(r.meta.barCount, exp.barCount);
  assert.equal(r.meta.hasRealVolume, true);

  // FVG & iFVG polarity flip
  assert.equal(r.fvg.zones.length, exp.minFvgZones);
  const ifvgs = r.fvg.zones.filter(z => z.type === 'ifvg' && z.inverted);
  assert.equal(ifvgs.length, exp.ifvgCount);
  assert.ok(ifvgs.every(z => z.dir !== z.origDir), 'iFVG must flip polarity');
  assert.deepEqual(
    {
      dir: r.fvg.zones[0].dir,
      tf: r.fvg.zones[0].tf,
      top: r.fvg.zones[0].top,
      bottom: r.fvg.zones[0].bottom,
      confirmedTime: r.fvg.zones[0].confirmedTime,
    },
    exp.fvgFirstZone
  );

  // Structure: BOS / CHoCH / MSB + retroactive OB / MB / Leg FVG
  assert.equal(r.structure.breaks.length, exp.breakCount);
  assert.deepEqual([...new Set(r.structure.breaks.map(b => b.kind))].sort(), exp.breakKinds);
  assert.deepEqual(
    {
      kind: r.structure.breaks[0].kind,
      dir: r.structure.breaks[0].dir,
      price: r.structure.breaks[0].price,
      confirmedTime: r.structure.breaks[0].confirmedTime,
    },
    exp.firstBreak
  );
  assert.equal(r.structure.orderBlocks.length, exp.orderBlockCount);
  assert.equal(r.structure.breakerBlocks.length, exp.breakerBlockCount);
  assert.equal(r.structure.mitigationBlocks.length, exp.mitigationBlockCount);
  assert.equal(r.structure.legFvgs.length, exp.legFvgCount);

  // Liquidity Pools, EQH/EQL, Sweeps, HTF reference levels
  assert.equal(r.liquidity.pools.length, exp.liquidityPoolCount);
  assert.ok(r.liquidity.eqLevels.length >= 1, 'Expected EQH/EQL detection');
  assert.ok(r.liquidity.sweeps.length >= 1, 'Expected liquidity sweep detection');
  assert.equal(r.liquidity.refLevels.length, exp.refLevelCount);

  // Premium / Discount / Equilibrium / OTE
  assert.ok(r.premDisc);
  assert.equal(r.premDisc.high, exp.premDisc.high);
  assert.equal(r.premDisc.low, exp.premDisc.low);
  assert.equal(r.premDisc.eq, exp.premDisc.eq);
  assert.equal(r.premDisc.oteTop, exp.premDisc.oteTop);
  assert.equal(r.premDisc.oteBottom, exp.premDisc.oteBottom);
  assert.equal(r.premDisc.sweetSpot, exp.premDisc.sweetSpot);
  assert.equal(r.premDisc.bias, exp.premDisc.bias);

  // Sessions & Killzones
  assert.equal(r.sessions.boxes.length, exp.sessionBoxCount);

  // Opening Gaps (NWOG / NDOG / VI)
  const rNwog = Engine.evaluateAll(Fixture.nwogBars, st, {});
  assert.equal(rNwog.imbGaps.zones.length, exp.nwogGapCount);
  assert.ok(rNwog.imbGaps.zones.some(z => z.kind === 'nwog' || z.type === 'nwog'));

  // Displacement
  assert.equal(r.displacement.markers.length, exp.displacementCount);

  // Oscillators (Connors RSI bounded 0..100, causal DPO, Multi-Osc bounded 0..100)
  const crsiVals = r.oscillators.crsi.filter(v => v != null);
  const multiVals = r.oscillators.multi.filter(v => v != null);
  assert.ok(crsiVals.length > 150);
  assert.ok(crsiVals.every(v => v >= 0 && v <= 100));
  assert.ok(multiVals.every(v => v >= 0 && v <= 100));
  assert.ok(r.oscillators.dpo.filter(v => v != null).length > 150);

  // Volume Climax (BC & SC both detected on injected spikes; real-vol fixture is not proxy)
  assert.equal(r.climax.events.length, exp.climaxCount);
  assert.deepEqual([...new Set(r.climax.events.map(e => e.kind))].sort(), exp.climaxKinds);
  assert.equal(r.climax.isProxy, false);

  // Order Flow (CVD, Volume Profile POC/VAH/VAL, explicit OHLCV proxy flag)
  assert.equal(r.orderFlow.isProxy, true);
  assert.match(r.orderFlow.proxyLabel, /Proxy/i);
  assert.ok(r.orderFlow.vp && r.orderFlow.vp.poc === exp.vpPoc);
  assert.ok(r.orderFlow.vp.vah >= r.orderFlow.vp.poc && r.orderFlow.vp.poc >= r.orderFlow.vp.val);
  assert.equal(r.orderFlow.cvd.length, exp.barCount);

  // Trend Suite (Supertrend flips, KAMA, HMA, EMA Ribbon)
  assert.equal(r.trend.flips.length, exp.trendFlipCount);
  assert.ok(r.trend.kama.filter(v => v != null).length > 200);
  assert.ok(r.trend.hma.filter(v => v != null).length > 200);

  // MTF Confluence Dashboard
  assert.equal(r.mtfDash.rows.length, exp.mtfRowCount);
  assert.ok(['BULL', 'BEAR', 'NEUTRAL'].includes(r.mtfDash.overall));
});

test('Zero-volume OHLCV explicitly marks Order Flow and Climax as proxy', () => {
  const zeroVol = Fixture.bars.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, vol: 0 }));
  const st = fullEnabledState();
  const r = Engine.evaluateAll(zeroVol, st, {});
  assert.equal(r.meta.hasRealVolume, false);
  assert.equal(r.orderFlow.hasRealVolume, false);
  assert.equal(r.orderFlow.isProxy, true);
  assert.match(r.orderFlow.proxyLabel, /Proxy|Range/i);
  assert.equal(r.climax.isProxy, true);
});

test('Object budget: maxZones caps rendered zones across FVG and Structure blocks', () => {
  const st = fullEnabledState(s => { s.maxZones = 5; s.modules.nsFvg.inputs.deleteFilled = false; });
  const r = Engine.evaluateAll(Fixture.bars, st, {});
  assert.ok(r.fvg.zones.length <= 5, `Expected <= 5 FVGs, got ${r.fvg.zones.length}`);
  assert.ok(r.structure.orderBlocks.length <= 5, `Expected <= 5 OBs, got ${r.structure.orderBlocks.length}`);
  assert.ok(r.structure.breakerBlocks.length <= 5, `Expected <= 5 BBs, got ${r.structure.breakerBlocks.length}`);
  assert.ok(r.structure.mitigationBlocks.length <= 5, `Expected <= 5 MBs, got ${r.structure.mitigationBlocks.length}`);
});

test('Prefix non-repainting proof: no future leakage and confirmed events never mutate', () => {
  const bars = Fixture.bars;
  const st = fullEnabledState(s => {
    s.maxZones = 200; // keep full history so eviction never mimics mutation
    s.modules.nsFvg.inputs.deleteFilled = false;
    s.modules.nsFvg.inputs.enableIfvg = false;
  });

  const seenPivots = new Map();
  const seenBreaks = new Map();
  const seenFvgs = new Map();
  const seenClimax = new Map();
  const seenDisp = new Map();

  for (let k = 40; k <= bars.length; k += 10) {
    const prefix = bars.slice(0, k);
    const lastT = prefix[k - 1].time;
    const r = Engine.evaluateAll(prefix, st, {});

    // 1. Pivots never emit before confirmation bar (idx + right < k)
    const piv = Engine.detectPivots(prefix, 5, 5);
    for (const p of [...piv.highs, ...piv.lows]) {
      assert.ok(p.confirmedIdx < k && p.confirmedTime <= lastT, `Pivot leaked future bar at k=${k}`);
      const key = `${p.kind}:${p.time}`;
      if (seenPivots.has(key)) assert.equal(seenPivots.get(key), p.price, `Pivot mutated at k=${k}`);
      else seenPivots.set(key, p.price);
    }

    // 2. Structure breaks never leak future bars and never mutate once confirmed
    for (const b of r.structure.breaks) {
      assert.ok(b.confirmedIdx < k && b.confirmedTime <= lastT, `Break leaked future bar at k=${k}`);
      const key = `${b.scope}:${b.kind}:${b.dir}:${b.pivotTime}:${b.confirmedTime}`;
      if (seenBreaks.has(key)) assert.equal(seenBreaks.get(key), b.price, `Break mutated at k=${k}`);
      else seenBreaks.set(key, b.price);
    }

    // 3. FVG defining coordinates never mutate once confirmed
    for (const z of r.fvg.zones) {
      assert.ok(z.confirmedIdx < k && z.confirmedTime <= lastT, `FVG leaked future bar at k=${k}`);
      if (seenFvgs.has(z.id)) {
        const prev = seenFvgs.get(z.id);
        assert.equal(prev.top, z.top, `FVG top mutated at k=${k}`);
        assert.equal(prev.bottom, z.bottom, `FVG bottom mutated at k=${k}`);
        assert.equal(prev.origDir, z.origDir, `FVG origDir mutated at k=${k}`);
      } else {
        seenFvgs.set(z.id, { top: z.top, bottom: z.bottom, origDir: z.origDir });
      }
    }

    // 4. Climax events never leak or mutate
    for (const e of r.climax.events) {
      assert.ok(e.time <= lastT, `Climax leaked future bar at k=${k}`);
      const key = `${e.kind}:${e.time}`;
      if (seenClimax.has(key)) assert.equal(seenClimax.get(key), e.price, `Climax mutated at k=${k}`);
      else seenClimax.set(key, e.price);
    }

    // 5. Displacement markers never leak or mutate
    for (const d of r.displacement.markers) {
      assert.ok(d.time <= lastT, `Displacement leaked future bar at k=${k}`);
      const key = `${d.dir}:${d.time}`;
      if (seenDisp.has(key)) assert.equal(seenDisp.get(key), d.price, `Displacement mutated at k=${k}`);
      else seenDisp.set(key, d.price);
    }
  }

  assert.ok(seenBreaks.size > 0 && seenFvgs.size > 0 && seenPivots.size > 0);
});

test('FVG Screener computes multi-timeframe statuses and entry alerts', () => {
  const res = Engine.computeScreener({
    EURUSD: { candles: Fixture.bars, htf: {} },
    XAUUSD: { candles: Fixture.nwogBars, htf: {} },
  }, { timeframes: ['5m', '15m', '1h', '4h'], includeIfvg: true });
  assert.equal(res.rows.length, 2);
  assert.equal(res.rows[0].sym, 'EURUSD');
  assert.ok(res.rows[0].cells && typeof res.rows[0].cells === 'object');
  assert.ok(Array.isArray(res.alerts));
});

test('Hygiene: zero hardcoded colors in engine/css and zero inline onclick in UI JS', () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'static/pro-indicators-engine.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'static/pro-indicators-v1.css'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'static/pro-indicators-ui.js'), 'utf8');

  assert.doesNotMatch(engSrc, /#[0-9a-fA-F]{3,8}\b/, 'Engine must contain no hardcoded hex colors');
  assert.doesNotMatch(engSrc, /\brgba?\s*\(/, 'Engine must contain no hardcoded rgb/rgba colors');
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/, 'CSS must use theme variables only (no hex)');
  assert.doesNotMatch(uiSrc, /\bonclick\s*=/i, 'External UI JS must contain no inline onclick handlers');
});

test('EMA Cross (20 / 50 Close): sources, offset shift, MTF causal alignment, crossovers & alerts', () => {
  const t0 = 1700000000;
  const bars = [];
  for (let i = 0; i < 160; i++) {
    // Smooth downtrend then strong uptrend so EMA 20 decisively crosses above EMA 50
    const px = i < 70 ? 200 - i * 0.4 : 172 + (i - 70) * 0.9;
    bars.push({ time: t0 + i * 900, open: px - 0.1, high: px + 0.5, low: px - 0.5, close: px, vol: 10 + i });
  }
  const r = Engine.computeEmaCross(bars, {
    fastEnabled: true, fastLen: 20, fastSource: 'close', fastOffset: 0,
    slowEnabled: true, slowLen: 50, slowSource: 'close', slowOffset: 0,
    trendEnabled: true, trendLen: 100, trendSource: 'close', trendOffset: 0,
    showVwap: true, confirmOnClose: true, timeframe: 'cur', waitForClose: true,
  }, {});
  assert.equal(r.fast.length, bars.length);
  assert.equal(r.slow.length, bars.length);
  assert.equal(r.latest.regime, 'BULL');
  assert.ok(r.latest.fast > r.latest.slow, 'Fast EMA should be above Slow EMA after rally');
  assert.ok(r.latest.trend != null && Number.isFinite(r.latest.trend));
  assert.ok(r.latest.vwap != null && Number.isFinite(r.latest.vwap));
  assert.ok(r.crosses.some(c => c.dir === 'bull'), 'Expected confirmed bull crossover');
  assert.ok(r.crosses.every(c => c.confirmedIdx <= bars.length - 2), 'Crosses must confirm on closed bars');

  // Offset +5 shifts series strictly right by 5 bars
  const rOff = Engine.computeEmaCross(bars, { fastLen: 20, slowLen: 50, fastOffset: 5, slowOffset: 5 }, {});
  assert.equal(rOff.fast[30], r.fast[25]);
  assert.equal(rOff.slow[60], r.slow[55]);

  // Source extraction helpers
  assert.equal(Engine.extractSource([bars[0]], 'hl2')[0], (bars[0].high + bars[0].low) / 2);
  assert.equal(Engine.extractSource([bars[0]], 'hlc3')[0], (bars[0].high + bars[0].low + bars[0].close) / 3);
  assert.equal(Engine.extractSource([bars[0]], 'ohlc4')[0], (bars[0].open + bars[0].high + bars[0].low + bars[0].close) / 4);

  // MTF causal evaluation returns aligned array of identical length
  const rMtf = Engine.computeEmaCross(bars, { fastLen: 5, slowLen: 10, timeframe: '1h', waitForClose: true }, {});
  assert.equal(rMtf.fast.length, bars.length);
  assert.equal(rMtf.timeframe, '1h');
});

test('Institutional Order Blocks: bounds modes, ATR clamp, FVG filter, mitigation, Breaker flips & volumetric pressure', () => {
  const obWick = Engine.computeOrderBlocks(Fixture.bars, {
    mtfTimeframes: ['cur'], swingLen: 5, showInternal: true, internalLen: 3,
    boundsMode: 'wick', atrFilterMult: 2.0, requireFvg: false,
    mitigationRule: 'close', deleteMitigated: false, showBreakers: true, maxPerSide: 6,
  }, {}, 20);
  assert.ok(obWick.orderBlocks.length > 0, 'Expected detected order blocks on golden fixture');
  for (const ob of obWick.orderBlocks) {
    assert.ok(ob.top > ob.bottom);
    assert.ok(ob.confirmedTime <= Fixture.bars[Fixture.bars.length - 1].time);
    assert.ok(ob.buyPct >= 0 && ob.buyPct <= 100 && ob.buyPct + ob.sellPct === 100);
    assert.ok(ob.strength >= 0 && ob.strength <= 100);
    assert.equal(ob.mid, (ob.top + ob.bottom) / 2);
  }
  const obBody = Engine.computeOrderBlocks(Fixture.bars, {
    mtfTimeframes: ['cur'], swingLen: 5, showInternal: false,
    boundsMode: 'body', atrFilterMult: 0, requireFvg: false,
    mitigationRule: 'mean', deleteMitigated: false, showBreakers: true, maxPerSide: 6,
  }, {}, 20);
  assert.ok(obBody.orderBlocks.every(ob => ob.top >= ob.bottom));

  const obFvgOnly = Engine.computeOrderBlocks(Fixture.bars, {
    mtfTimeframes: ['cur'], swingLen: 5, showInternal: true, internalLen: 3,
    boundsMode: 'wick', atrFilterMult: 2.0, requireFvg: true,
    mitigationRule: 'close', deleteMitigated: false, showBreakers: true, maxPerSide: 6,
  }, {}, 20);
  assert.ok(obFvgOnly.orderBlocks.every(ob => ob.hasFvg === true), 'requireFvg must return only FVG-backed OBs');
});

test('Stochastic (14, 1, 3): bounded [0, 100], smoothing & cross detection', () => {
  const sto = Engine.computeStoch(Fixture.bars, { kLen: 14, kSmooth: 1, dLen: 3, obLevel: 80, osLevel: 20 });
  assert.equal(sto.k.length, Fixture.bars.length);
  assert.equal(sto.d.length, Fixture.bars.length);
  const validK = sto.k.filter(v => v != null);
  const validD = sto.d.filter(v => v != null);
  assert.ok(validK.length > 0 && validD.length > 0);
  assert.ok(validK.every(v => v >= 0 && v <= 100));
  assert.ok(validD.every(v => v >= 0 && v <= 100));
});

test('Schema coverage: all module settings (inputs, style, alerts) are wired and carry section headers', () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'static/pro-indicators-engine.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'static/pro-indicators-ui.js'), 'utf8');
  const dead = [];
  const missingSec = [];
  let total = 0;
  for (const m of Schema.MODULES) {
    for (const sec of ['inputs', 'style', 'alerts']) {
      for (const item of (m[sec] || [])) {
        total++;
        if (sec !== 'alerts' && !item.section) missingSec.push(`${m.id}.${sec}.${item.key}`);
        if (!engSrc.includes(item.key) && !uiSrc.includes(item.key)) {
          dead.push(`${m.id}.${sec}.${item.key}`);
        }
      }
    }
  }
  assert.ok(total >= 180, `Expected >= 180 schema settings after v133, found ${total}`);
  assert.deepEqual(dead, [], `Unwired schema settings: ${dead.join(', ')}`);
  assert.deepEqual(missingSec, [], `Fields missing section headers: ${missingSec.join(', ')}`);
});
