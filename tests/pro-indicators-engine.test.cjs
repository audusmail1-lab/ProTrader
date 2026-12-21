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

test('Schema registry: 13 modules, clean default state, presets, and dependsOn gating', () => {
  assert.equal(Schema.MODULES.length, 13);
  const expectedIds = [
    'nsFvg', 'nsScreener', 'nsStructure', 'nsLiquidity',
    'smcPremDisc', 'smcSessions', 'smcImbGaps', 'smcDisplacement',
    'proOscillators', 'proVolClimax', 'proOrderFlow', 'proTrendSuite', 'proMtfDash',
  ];
  assert.deepEqual(Schema.MODULES.map(m => m.id), expectedIds);

  // Clean default keeps existing charts uncluttered until user turns modules on
  const def = Schema.defaultState();
  assert.equal(def.masterVisible, false);
  for (const id of expectedIds) {
    assert.equal(def.modules[id].enabled, false, `${id} must start disabled`);
  }

  // Presets apply cleanly
  for (const pid of ['ict_scalper', 'swing_smc', 'order_flow_pro', 'clean']) {
    const next = Schema.applyPreset(pid, def);
    assert.equal(next.activePreset, pid);
    assert.equal(next.masterVisible, pid !== 'clean');
  }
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

test('Schema coverage: all 140 module settings (inputs, style, alerts) are wired in engine or UI', () => {
  const engSrc = fs.readFileSync(path.join(ROOT, 'static/pro-indicators-engine.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'static/pro-indicators-ui.js'), 'utf8');
  const dead = [];
  let total = 0;
  for (const m of Schema.MODULES) {
    for (const sec of ['inputs', 'style', 'alerts']) {
      for (const item of (m[sec] || [])) {
        total++;
        if (!engSrc.includes(item.key) && !uiSrc.includes(item.key)) {
          dead.push(`${m.id}.${sec}.${item.key}`);
        }
      }
    }
  }
  assert.equal(total, 140, `Expected 140 schema settings, found ${total}`);
  assert.deepEqual(dead, [], `Unwired schema settings: ${dead.join(', ')}`);
});
