const test=require('node:test');
const assert=require('node:assert/strict');
const Market=require('../static/oracle-market.js');
const Evidence=require('../static/oracle-evidence.js');
const Transport=require('../static/oracle-conversation.js');

const SEC={'1d':86400,'4h':14400,'1h':3600,'15m':900,'5m':300};

function makeWaveCandles(tf,nowSec,count=220,base=1000,step=1.2){
  const sec=SEC[tf],end=Math.floor(nowSec/sec)*sec;
  const out=[];
  for(let i=0;i<count;i++){
    const t=end-(count-i)*sec;
    const wave=Math.sin(i/4)*8;
    const mid=base+i*step+wave;
    const open=mid-0.6,close=mid+0.6;
    const high=Math.max(open,close)+2.2,low=Math.min(open,close)-2.2;
    out.push({time:t,open,high,low,close});
  }
  return out;
}

test('per-timeframe candle-close cache only refetches closed timeframes and reuses shared frames across profiles',async()=>{
  let clock=1800000100; // 100s into a 5m bar (1800000000 is divisible by 86400, 14400, 3600, 900, 300)
  const calls=[];
  const service=Market.createService({
    cache:true,
    now:()=>clock*1000,
    getContext:()=>({symbol:'XAUUSD',label:'Gold',timeframe:'15m',provider:'Deriv',ticker:'frxXAUUSD'}),
    loadRow:async(_ctx,tf)=>{calls.push(tf);return makeWaveCandles(tf,clock,220);},
    captureExecution:()=>({}),captureAria:()=>({available:false}),lessonRef:()=>null
  });

  // 1. Initial Intraday capture fetches all 4 timeframes
  const s1=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'15m'},{profile:'intraday-v1'});
  assert.deepEqual(calls,['4h','1h','15m','5m']);
  assert.deepEqual(s1.cache.hits,[]);
  assert.deepEqual(s1.cache.refetched,['4h','1h','15m','5m']);
  assert.equal(Market.nextCloseAt(s1),1800000300);

  // 2. Capture 60s later (still inside same 5m bar) hits cache on all 4 frames -> 0 fetches!
  clock=1800000160;
  calls.length=0;
  const s2=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'15m'},{profile:'intraday-v1'});
  assert.deepEqual(calls,[]);
  assert.deepEqual(s2.cache.hits,['4h','1h','15m','5m']);
  assert.deepEqual(s2.cache.refetched,[]);
  assert.equal(Evidence.extract(s2,'15m').available,true);

  // 3. Advance past 5m close (1800000310) -> only 5m refetches!
  clock=1800000310;
  calls.length=0;
  const s3=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'15m'},{profile:'intraday-v1'});
  assert.deepEqual(calls,['5m']);
  assert.deepEqual(s3.cache.hits,['4h','1h','15m']);
  assert.deepEqual(s3.cache.refetched,['5m']);

  // 4. Switch to Swing (1d, 4h, 1h, 15m) -> 4h, 1h, 15m come from cache; only 1d fetches!
  calls.length=0;
  const s4=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'15m'},{profile:'swing-v1'});
  assert.deepEqual(calls,['1d']);
  assert.equal(s4.profile,'swing-v1');
  assert.deepEqual(s4.cache.hits,['4h','1h','15m']);
  assert.deepEqual(s4.cache.refetched,['1d']);

  // 5. forceRefresh bypasses cache
  calls.length=0;
  const s5=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'15m'},{profile:'swing-v1',forceRefresh:true});
  assert.deepEqual(calls,['1d','4h','1h','15m']);
  assert.deepEqual(s5.cache.hits,[]);
  assert.deepEqual(s5.cache.refetched,['1d','4h','1h','15m']);
});

test('OracleEvidence computes deterministic technicals and supports swing-v1 top-down interpretation',async()=>{
  const clock=1800000100;
  const service=Market.createService({
    now:()=>clock*1000,
    getContext:()=>({symbol:'XAUUSD',label:'Gold',timeframe:'1h',provider:'Deriv',ticker:'frxXAUUSD'}),
    loadRow:async(_ctx,tf)=>makeWaveCandles(tf,clock,230),
    captureExecution:()=>({}),captureAria:()=>({available:false}),lessonRef:()=>null
  });
  const snap=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'1h'},{profile:'swing-v1'});
  const ev=Evidence.extract(snap,'1h');
  assert.equal(ev.available,true);
  assert.equal(ev.profile,'swing-v1');
  assert.deepEqual(ev.requiredTimeframes,['1d','4h','1h','15m']);
  for(const tf of ['1d','4h','1h','15m']){
    const tech=ev.frames[tf].technicals;
    assert.ok(tech,'expected technicals on '+tf);
    assert.equal(typeof tech.ema20,'number');
    assert.equal(typeof tech.ema50,'number');
    assert.equal(typeof tech.ema200,'number');
    assert.equal(tech.emaStack,'bullish');
    assert.ok(tech.rsi14>=0&&tech.rsi14<=100);
    assert.ok(tech.atr14>0);
    assert.equal(typeof tech.macd.histogram,'number');
    assert.ok(Array.isArray(tech.keyLevels.resistance));
    assert.ok(Array.isArray(tech.keyLevels.support));
    assert.ok(['none','regular-bearish','regular-bullish','hidden-bullish','hidden-bearish'].includes(tech.divergence));
  }
  const interp=Evidence.interpret(ev);
  assert.equal(interp.profile,'swing-v1');
  assert.match(interp.governing,/1D/);
  assert.equal(interp.frames.length,4);
  assert.deepEqual(interp.frames.map(f=>f.timeframe),['1d','4h','1h','15m']);

  // Transport boundary validates swing-v1 and preserves technicals cleanly
  const pack=Transport.prepareEvidence(ev);
  assert.equal(pack.profile,'swing-v1');
  assert.equal(pack.frames['1d'].technicals.emaStack,'bullish');
});

test('OracleConversation attaches live_spot and keeps Gemini session connected across candle-close updateEvidence',async()=>{
  const clock1=1800000100,clock2=1800000310;
  let currentClock=clock1;
  const service=Market.createService({
    cache:true,
    now:()=>currentClock*1000,
    getContext:()=>({symbol:'XAUUSD',label:'Gold',timeframe:'15m',provider:'Deriv',ticker:'frxXAUUSD'}),
    loadRow:async(_ctx,tf)=>makeWaveCandles(tf,currentClock,220),
    captureExecution:()=>({}),captureAria:()=>({available:false}),lessonRef:()=>null
  });
  let snap=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'15m'},{profile:'intraday-v1'});
  const posted=[];
  const mockFetch=async(url,opts={})=>{
    const u=String(url);
    if(u.endsWith('/api/oracle/conversation/status'))return {ok:true,json:async()=>({configured:true,provider:'Gemini',transport:'http',attachments:{available:true}})};
    if(u.endsWith('/api/oracle/conversation/session'))return {ok:true,json:async()=>({provider:'Gemini',transport:'http',conversation_id:'conv_livecache123'})};
    if(u.includes('/api/oracle/conversation/conv_livecache123/message')){
      const body=JSON.parse(opts.body);
      posted.push(body);
      return {ok:true,json:async()=>({provider:'Gemini',role:'assistant',text:'Observed reply #'+posted.length,event_id:'evt_'+posted.length})};
    }
    throw Error('unexpected url: '+u);
  };
  const received=[];
  const conv=Transport.create({
    getEvidence:()=>Evidence.extract(snap,'15m'),
    getDiscussionContext:()=>null,
    getLiveSpot:sym=>({symbol:sym,price:1275.5,asOf:currentClock,forming:{timeframe:'15m',open:1274,high:1276,low:1273.5,close:1275.5}}),
    onMessage:m=>received.push(m)
  },{fetch:mockFetch});
  await conv.connect({mode:'text',purpose:'discussion'});
  await conv.send('Where is key support?');
  assert.equal(posted.length,1);
  assert.equal(posted[0].live_spot.symbol,'XAUUSD');
  assert.equal(posted[0].live_spot.price,1275.5);
  assert.equal(posted[0].evidence.snapshotId,snap.id);

  // New 5m candle closes mid-conversation -> updateEvidence keeps same conversation_id!
  currentClock=clock2;
  snap=await service.captureSnapshot({symbol:'XAUUSD',timeframe:'15m'},{profile:'intraday-v1'});
  const upd=await conv.updateEvidence();
  assert.equal(upd.updated,true);
  assert.equal(upd.reconnectRequired,false);
  assert.equal(conv.getState().state,'connected');

  await conv.send('What changed on the 5m close?');
  assert.equal(posted.length,2);
  assert.equal(posted[1].evidence.snapshotId,snap.id);
  assert.notEqual(posted[1].evidence.snapshotId,posted[0].evidence.snapshotId);
  assert.equal(received.length,2);
  await conv.disconnect();
});

test('OracleAnalyst UI supports Swing profile toggle, technicals pills, and in-place syncCandleClose',async()=>{
  const clock1=1800000100,clock2=1800001000;
  let clock=clock1;
  const service=Market.createService({
    cache:true,
    now:()=>clock*1000,
    getContext:()=>({symbol:'XAUUSD',label:'Gold',timeframe:'15m',provider:'Deriv',ticker:'frxXAUUSD'}),
    loadRow:async(_ctx,tf)=>makeWaveCandles(tf,clock,230),
    captureExecution:()=>({}),captureAria:()=>({available:false}),lessonRef:()=>null
  });
  const savedStore={};
  const listeners={};
  const panel={
    id:'oracle-panel',innerHTML:'',scrollTop:0,
    querySelector:()=>null,querySelectorAll:()=>[],
    addEventListener:(ev,fn)=>{listeners[ev]=fn;}
  };
  const dialog={open:false,className:'',id:'',innerHTML:'',setAttribute(){},addEventListener(){},showModal(){this.open=true;},close(){this.open=false;},querySelector:()=>null,querySelectorAll:()=>[]};
  const doc={
    activeElement:null,
    body:{appendChild(){}},
    createElement:()=>dialog,
    getElementById:id=>id==='oracle-panel'?panel:null
  };
  let updateEvCalls=0;
  const origEv=globalThis.OracleEvidence,origMkt=globalThis.OracleMarket,origConv=globalThis.OracleConversation,origLS=globalThis.localStorage;
  globalThis.OracleEvidence=Evidence;
  globalThis.OracleMarket=Market;
  globalThis.localStorage={getItem:k=>savedStore[k]??null,setItem:(k,v)=>{savedStore[k]=String(v);},removeItem:k=>{delete savedStore[k];}};
  globalThis.OracleConversation={
    create:({onStatus})=>({
      status:async()=>({configured:true,provider:'Gemini',transport:'http',attachments:{available:true}}),
      connect:async()=>{onStatus({state:'connected',mode:'text'});},
      send:async()=>{},
      disconnect:async()=>{onStatus({state:'disconnected',mode:'text'});},
      updateEvidence:async()=>{updateEvCalls++;return{updated:true,reconnectRequired:false};}
    })
  };
  try{
    delete require.cache[require.resolve('../static/oracle-analyst.js')];
    const Analyst=require('../static/oracle-analyst.js');
    Analyst.mount(doc,{
      getContext:()=>({symbol:'XAUUSD',label:'Gold',timeframe:'15m'}),
      captureSnapshot:(h,o)=>service.captureSnapshot(h,o),
      getLiveSpot:sym=>({symbol:sym,price:1275,asOf:clock}),
      saveToJournal:p=>p,openJournal(){}
    });
    await Analyst.refresh();
    assert.equal(Analyst.getProfile(),'intraday-v1');
    assert.match(panel.innerHTML,/Intraday · 4H → 1H → 15m → 5m/);

    // Switch to Swing profile (1D -> 4H -> 1H -> 15m)
    Analyst.setProfile('swing-v1');
    await new Promise(r=>setTimeout(r,20));
    assert.equal(Analyst.getProfile(),'swing-v1');
    assert.equal(Analyst.getPacket().snapshot.profile,'swing-v1');
    assert.match(panel.innerHTML,/Swing · 1D → 4H → 1H → 15m/);
    assert.match(panel.innerHTML,/EMA bullish/);
    assert.match(panel.innerHTML,/RSI /);
    assert.match(panel.innerHTML,/ATR /);

    // Simulate a 15m candle close and run syncCandleClose
    const beforeId=Analyst.getPacket().snapshot.id;
    clock=clock2;
    await Analyst.syncCandleClose();
    const after=Analyst.getPacket();
    assert.notEqual(after.snapshot.id,beforeId);
    assert.equal(after.snapshot.profile,'swing-v1');
    assert.ok(after.questions.some(q=>q.role==='session'&&/Synced candle close/.test(q.text)));

    // Lightweight markdown formatting + strict XSS escaping
    const mdHtml=Analyst.renderMarkdown('### Observed Facts\n* **1D Bias:** `bearish` (RSI 26.8)\n  * Resistance at **1.08812**\n---\n| TF | Bias |\n|---|---|\n| 1D | Bearish |\n<script>alert(1)</script>');
    assert.match(mdHtml,/<h4 class="oa-md-h">Observed Facts<\/h4>/);
    assert.match(mdHtml,/<strong>1D Bias:<\/strong>/);
    assert.match(mdHtml,/<code class="oa-md-code">bearish<\/code>/);
    assert.match(mdHtml,/<li class="oa-md-sub">Resistance at <strong>1\.08812<\/strong><\/li>/);
    assert.match(mdHtml,/<hr class="oa-md-hr"\/>/);
    assert.match(mdHtml,/<table class="oa-md-tbl">/);
    assert.doesNotMatch(mdHtml,/<script>/);
    assert.match(mdHtml,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  }finally{
    globalThis.OracleEvidence=origEv;globalThis.OracleMarket=origMkt;globalThis.OracleConversation=origConv;globalThis.localStorage=origLS;
  }
});
