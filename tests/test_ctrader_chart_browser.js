const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('protrader_mobile.html', 'utf8');
const code = source.slice(source.indexOf('const CT_CHART = {'), source.indexOf('// Real bid/ask straight off the Deriv tick stream'));
assert.ok(code.includes('review-preset'));
const submitted = [];
const writes = [];
const priceLines = [];
const ctx = {
  S: {sym:'cryBTCUSD',riskPct:1}, TK: {side:'buy',type:'limit',price:47000,sl:46900,tp:47150,slOn:true,tpOn:true},
  document:{hidden:false,createElement(tag){return {tag,kids:[],appendChild(x){this.kids.push(x);},submit(){submitted.push(this);}};},
            body:{appendChild(){}}},
  sessionStorage:{getItem(){return null;},setItem(k,v){writes.push(v);},removeItem(){}},
  window:{addEventListener(){}}, setInterval(){return 1;}, clearInterval(){},
  CH:{ready:true,refreshLevels(){priceLines.push(true);}}, OT:{render(){}}, renderAcctChip(){},
  fetch:async () => ({ok:true,json:async () => ({orders:[
    {symbol:'BTCUSD',state:'filled',direction:'buy',entry:'46999.1',stop:'46900',target:'47150'},
    {symbol:'BTCUSD',state:'pending_confirmation',direction:'buy',entry:'47000',stop:'46900',target:'47150'},
    {symbol:'EURUSD',state:'filled',direction:'buy',entry:'1',stop:'0.9',target:'1.1'}
  ]})})
};
vm.createContext(ctx);
vm.runInContext(code,ctx);
(async () => {
  assert.equal(vm.runInContext('CT_CHART.mode',ctx),'');
  vm.runInContext('CT_CHART.mode="demo"; CT_CHART.review()',ctx);
  assert.equal(submitted.length,1);
  assert.equal(submitted[0].action,'/broker-connections/ctrader/demo-orders/review-preset');
  assert.deepEqual(Object.fromEntries(submitted[0].kids.map(x=>[x.name,x.value])),
    {symbol:'BTCUSD',direction:'buy',kind:'limit',risk:'0.5',chart_entry:'47000',chart_stop:'46900',chart_target:'47150'});
  ctx.document.documentElement={dataset:{ctMarketTest:'1'}};
  ctx.TK.type='market';
  assert.deepEqual(Object.keys(vm.runInContext('CT_CHART.validate()',ctx)),[]);
  vm.runInContext('CT_CHART.review()',ctx);
  assert.deepEqual(Object.fromEntries(submitted[1].kids.map(x=>[x.name,x.value])),
    {symbol:'BTCUSD',direction:'buy',kind:'market',risk:'0.5',stop:'100',target:'150'});
  delete ctx.document.documentElement;
  ctx.TK.type='stop';
  assert.match(vm.runInContext('CT_CHART.validate().general',ctx),/Choose Limit/);
  ctx.TK.type='limit';
  await vm.runInContext('CT_CHART.refresh()',ctx);
  assert.equal(vm.runInContext('CT_CHART.positions.length',ctx),1);
  assert.equal(vm.runInContext('CT_CHART.positions[0].entry',ctx),'46999.1');
  ctx.document.documentElement={dataset:{}};
  ctx.otSpec=()=>({dp:3}); ctx.OT.entryRef=()=>48000;
  ctx.TK.side='sell'; ctx.TK.type='market'; ctx.TK.sl=48100; ctx.TK.tp=47850;
  vm.runInContext('CT_CHART.productionMarket=true',ctx);
  assert.deepEqual(Object.keys(vm.runInContext('CT_CHART.validate()',ctx)),[]);
  vm.runInContext('CT_CHART.review()',ctx);
  assert.deepEqual(Object.fromEntries(submitted[2].kids.map(x=>[x.name,x.value])),
    {symbol:'BTCUSD',direction:'sell',kind:'market',risk:'0.5',stop:'100.000',target:'150.000'});
  ctx.TK.type='limit';
  assert.match(vm.runInContext('CT_CHART.validate().general',ctx),/Only Market/);
  ctx.fetch=async (path) => path.includes('chart-candles') ? {ok:false,json:async()=>({})}
    : {ok:true,json:async()=>({orders:[],lastCloseConfirmed:true})};
  ctx.document.getElementById=()=>null;
  await vm.runInContext('CT_CHART.refresh()',ctx);
  assert.equal(vm.runInContext('CT_CHART.lastCloseConfirmed',ctx),true);
  assert.equal(vm.runInContext('CT_CHART.positions.length',ctx),0);
  assert.ok(priceLines.length);
  assert.match(source,/if \(CT_CHART\.mode && fromChart !== true\)/);
  console.log('cTrader chart routing and broker status checks passed.');
})().catch(e=>{console.error(e); process.exitCode=1;});
