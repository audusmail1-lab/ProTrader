// The order ticket's default stop (structureStop): where a stop goes when "Stop Loss"
// is ticked, and that the lot sized from it still risks no more than the per-trade budget.
//   node --test tests/structure-stop.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../protrader_mobile.html'),'utf8');
const a=html.indexOf('/* STRUCTURE-STOP:BEGIN'),b=html.indexOf('/* STRUCTURE-STOP:END */');
assert.ok(a>=0&&b>a,'structureStop block is marked');
const money=html.slice(html.indexOf('const CLASS_SPECS = {'),html.lastIndexOf('/* ═',html.indexOf('MT5 LIVE BRIDGE')))
  +html.slice(html.indexOf('function riskLots(id, entry, sl, balance, budget) {'),html.indexOf('const CHECK_UI = { expanded: false };'));
const ctx=vm.createContext({PAIR_MAP:{frxEURUSD:{label:'EUR/USD',market:'forex',dp:5},frxXAUUSD:{label:'XAU/USD',market:'metal',dp:2}},
  LIVE:{routing:()=>false},NEXUS:{staleMs:12000},pairPrices:{},S:{balance:10000,riskPct:1},console,window:{addEventListener(){}}});
vm.runInContext(`${money};${html.slice(a,b)};globalThis.X={structureStop,riskLots};`,ctx);
const {structureStop,riskLots}=ctx.X;

// Flat 10-pip candles around 1.0840: ATR(14) is exactly 0.0010. Identical candles make no swings.
const ATR=0.0010;
function flat(n=80,mid=1.0840){return Array.from({length:n},()=>({open:mid,high:mid+.0005,low:mid-.0005,close:mid}));}
// put a lone dip (swing low) or spike (swing high) at bar i
function dip(c,i,low){c[i]={...c[i],low};return c;}
function spike(c,i,high){c[i]={...c[i],high};return c;}
const near=(x,y,eps=1e-9)=>assert.ok(Math.abs(x-y)<=eps,`${x} != ${y}`);

test('no candles, too few candles or no range: no plan (the ticket keeps its old seed)',()=>{
  assert.equal(structureStop([], 'buy', 1.084),null);
  assert.equal(structureStop(flat(29),'buy',1.084),null);
  const still=Array.from({length:60},()=>({open:1,high:1,low:1,close:1}));
  assert.equal(structureStop(still,'buy',1),null);
  assert.equal(structureStop(flat(),'hold',1.084),null);
});

test('buy: stop goes past the last swing low plus 0.2 x ATR and the spread',()=>{
  const c=dip(flat(),60,1.0810);                       // 30 pips under the entry
  const p=structureStop(c,'buy',1.0840,{spread:.00008});
  assert.equal(p.source,'swing low');
  near(p.level,1.0810);
  near(p.stop,1.0810-.2*ATR-.00008,1e-12);
  near(p.dist,1.0840-p.stop,1e-12);
  assert.ok(p.dist>=1.5*ATR);
  assert.equal(p.floored,false);
});

test('sell mirrors buy: stop goes past the last swing high',()=>{
  const c=spike(flat(),60,1.0870);
  const p=structureStop(c,'sell',1.0840,{spread:.00008});
  assert.equal(p.source,'swing high');
  near(p.stop,1.0870+.2*ATR+.00008,1e-12);
  assert.ok(p.stop>1.0840);
});

test('a level nearer than 1.5 x ATR leaves the stop at the 1.5 x ATR floor, beyond the level',()=>{
  const c=dip(flat(),60,1.0832);                       // 8 pips under: inside the floor
  const p=structureStop(c,'buy',1.0840);
  assert.equal(p.floored,true);
  near(p.dist,1.5*ATR,1e-12);
  assert.ok(p.stop<1.0832);
});

test('the broker minimum distance is a floor too',()=>{
  const c=dip(flat(),60,1.0832);
  const p=structureStop(c,'buy',1.0840,{minDist:.0030});
  near(p.dist,.0030,1e-12);
});

test('no level nearby: a 1.5 x ATR stop that says so',()=>{
  const p=structureStop(flat(),'buy',1.0840);
  assert.equal(p.source,'volatility');assert.equal(p.level,null);assert.equal(p.far,false);
  near(p.dist,1.5*ATR,1e-12);
});

test('a level more than 4 x ATR away is not used: 1.5 x ATR, flagged as far',()=>{
  const c=dip(flat(),60,1.0790);                       // 50 pips = 5 ATR under
  const p=structureStop(c,'buy',1.0840);
  assert.equal(p.source,'volatility');assert.equal(p.far,true);
  near(p.dist,1.5*ATR,1e-12);
});

test('a swing low that a later candle closed through no longer counts',()=>{
  const c=dip(flat(),50,1.0815);
  c[70]={open:1.0840,high:1.0841,low:1.0810,close:1.0812};   // closes under the swing low
  const p=structureStop(c,'buy',1.0840);
  assert.notEqual(p.level,1.0815);
});

test('two lows within half an ATR: the stop goes past the further one',()=>{
  const c=dip(dip(flat(),40,1.0815),60,1.0812);
  const p=structureStop(c,'buy',1.0840);
  assert.ok(p.stop<1.0812-.2*ATR+1e-12,`stop ${p.stop} is past both lows`);
});

test('the stop is the same whatever the risk setting: 1% only sizes the lot',()=>{
  const c=dip(flat(),60,1.0810);
  const p=structureStop(c,'buy',1.0840);
  for(const pct of [0.5,1,2]){ctx.S.riskPct=pct;near(structureStop(c,'buy',1.0840).stop,p.stop,0);}
  ctx.S.riskPct=1;
});

test('sizing from the new stop: a stop-out loses at most 1% of the balance, rounded down',()=>{
  const c=dip(flat(),60,1.0810);
  const p=structureStop(c,'buy',1.0840,{spread:.00008});
  const sl=Math.floor(p.stop*1e5+1e-6)/1e5;            // as the ticket rounds it, away from the entry
  const r=riskLots('frxEURUSD',1.0840,sl,10000);
  const loss=r.lots*r.riskPerLot;
  assert.ok(loss<=100+1e-9,`loses ${loss}`);
  assert.ok(loss>100-r.riskPerLot*.01-1e-9,'within one lot step of the budget');
  // a smaller budget (open-risk or daily room) still wins
  const r2=riskLots('frxEURUSD',1.0840,sl,10000,40);
  assert.ok(r2.lots*r2.riskPerLot<=40+1e-9);
});

test('gold: a wide structure stop sizes down rather than past the budget',()=>{
  const g=Array.from({length:80},()=>({open:3730,high:3740,low:3720,close:3730}));   // ATR 20
  g[60]={...g[60],high:3770};
  const p=structureStop(g,'sell',3730,{spread:.3});
  assert.equal(p.source,'swing high');
  const r=riskLots('frxXAUUSD',3730,Math.ceil(p.stop*100)/100,10000);
  assert.ok(r.lots*r.riskPerLot<=100+1e-9);
});
