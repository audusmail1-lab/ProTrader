/* Sanitized market context for Oracle's conversational runtime.
 * Derives observations from validated completed OHLC only. It never copies a
 * stored analysis, user thesis, ARIA endorsement, account or execution fields.
 * Availability is relative to the saved cutoff, never to a later wall clock.
 */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.OracleEvidence=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const VERSION=1,MINIMUM_BARS=30,MAXIMUM_BARS=5000;
  const SECONDS=Object.freeze({'1m':60,'5m':300,'15m':900,'1h':3600,'4h':14400,'1d':86400});
  const HIGHER=Object.freeze({'1m':'15m','5m':'1h','15m':'1h','1h':'4h','4h':'1d'});
  const INTRADAY_TIMEFRAMES=Object.freeze(['4h','1h','15m','5m']);
  const SWING_TIMEFRAMES=Object.freeze(['1d','4h','1h','15m']);
  const PROFILES=Object.freeze({'intraday-v1':INTRADAY_TIMEFRAMES,'swing-v1':SWING_TIMEFRAMES});
  const PROFILE_ROLES=Object.freeze({
    'intraday-v1':Object.freeze({'4h':'Context','1h':'Active structure','15m':'Setup','5m':'Timing'}),
    'swing-v1':Object.freeze({'1d':'Bias & context','4h':'Active structure','1h':'Setup','15m':'Timing'})
  });
  const SWING_LOOKBACK=120,CONFIRMATION_BARS=2;
  const SOURCES=Object.freeze({Deriv:'Deriv',Yahoo:'Yahoo Finance'});
  const CONTINUOUS_SYMBOL_RE=/^(?:R_\d+|1HZ\d+V|BOOM\d+|CRASH\d+|JD\d+|RB\d+|stpRNG|wl|cry[A-Z0-9]+|(?:BTC|ETH|SOL|BNB|XRP|DOGE|ADA)-USD)$/i;
  const WEEKEND_MAX_AGE_SECONDS=72*3600,WEEKEND_DAILY_MAX_AGE_SECONDS=7*86400;
  function isContinuousMarket(sym){return typeof sym==='string'&&CONTINUOUS_SYMBOL_RE.test(sym.trim());}
  function isWeekendClosedWindow(sym,asOf,closedAt,explicitClosed=false,interval='15m'){
    if(!positive(asOf)||!positive(closedAt)||closedAt>asOf)return false;
    const maxAge=interval==='1d'?WEEKEND_DAILY_MAX_AGE_SECONDS:WEEKEND_MAX_AGE_SECONDS;
    if(asOf-closedAt>maxAge)return false;
    if(explicitClosed===true)return true;
    if(isContinuousMarket(sym))return false;
    const d=new Date(asOf*1000),day=d.getUTCDay(),hour=d.getUTCHours();
    return (day===5&&hour>=21)||day===6||(day===0&&hour<22);
  }
  function classifyRegime(relationship,frames){
    if(!Array.isArray(frames)||!frames.length)return 'Uncertain';
    if(relationship==='incomplete'||relationship==='undetermined'||relationship==='conflicting')return 'Uncertain';
    if(relationship==='aligned'||relationship==='compatible-pullback')return 'Trending';
    const [context,active]=frames;
    if(context?.bias==='mixed')return 'Ranging';
    if(active?.bias==='mixed'&&!['bullish','bearish'].includes(context?.bias))return 'Ranging';
    return 'Uncertain';
  }
  const finite=n=>typeof n==='number'&&Number.isFinite(n);
  const positive=n=>finite(n)&&n>0;
  const roundSig=(n,digits=6)=>finite(n)?Number(n.toPrecision(digits)):null;
  const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v)?v:null;
  const symbol=v=>typeof v==='string'&&/^[A-Za-z0-9^][A-Za-z0-9_.^:/=-]{0,47}$/.test(v)?v:null;
  function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
  function calcEMA(values,period){
    if(values.length<period)return [];
    const k=2/(period+1),out=new Array(values.length).fill(null);
    let ema=0;for(let i=0;i<period;i++)ema+=values[i]/period;
    out[period-1]=ema;
    for(let i=period;i<values.length;i++){ema=values[i]*k+ema*(1-k);out[i]=ema;}
    return out;
  }
  function calcRSISeries(closes,period=14){
    const out=new Array(closes.length).fill(null);
    if(closes.length<=period)return out;
    let avgG=0,avgL=0;
    for(let i=1;i<=period;i++){const d=closes[i]-closes[i-1];if(d>0)avgG+=d/period;else avgL+=(-d)/period;}
    out[period]=avgL===0?(avgG===0?50:100):100-100/(1+avgG/avgL);
    for(let i=period+1;i<closes.length;i++){
      const d=closes[i]-closes[i-1],g=d>0?d:0,l=d<0?-d:0;
      avgG=(avgG*(period-1)+g)/period;avgL=(avgL*(period-1)+l)/period;
      out[i]=avgL===0?(avgG===0?50:100):100-100/(1+avgG/avgL);
    }
    return out;
  }
  function calcATR14(closed,period=14){
    if(closed.length<=period)return null;
    let atr=0;
    for(let i=1;i<=period;i++){
      const b=closed[i],p=closed[i-1];
      atr+=Math.max(b.high-b.low,Math.abs(b.high-p.close),Math.abs(b.low-p.close))/period;
    }
    for(let i=period+1;i<closed.length;i++){
      const b=closed[i],p=closed[i-1];
      const tr=Math.max(b.high-b.low,Math.abs(b.high-p.close),Math.abs(b.low-p.close));
      atr=(atr*(period-1)+tr)/period;
    }
    return finite(atr)?atr:null;
  }
  function calcMACD(closes){
    if(closes.length<35)return null;
    const e12=calcEMA(closes,12),e26=calcEMA(closes,26),line=[];
    for(let i=0;i<closes.length;i++)if(finite(e12[i])&&finite(e26[i]))line.push(e12[i]-e26[i]);
    if(line.length<9)return null;
    const sig=calcEMA(line,9),l=line.at(-1),s=sig.at(-1);
    return finite(l)&&finite(s)?{line:roundSig(l,5),signal:roundSig(s,5),histogram:roundSig(l-s,5)}:null;
  }
  function technicalContext(closed,seconds){
    const closes=closed.map(b=>b.close),last=closed.at(-1),lastClose=last.close;
    const e20=calcEMA(closes,20).at(-1),e50=calcEMA(closes,50).at(-1),e200=closed.length>=200?calcEMA(closes,200).at(-1):null;
    const rsiSeries=calcRSISeries(closes,14),rsi14=rsiSeries.at(-1),atr14=calcATR14(closed,14),macd=calcMACD(closes);
    const emaStack=finite(e20)&&finite(e50)?(lastClose>e20&&e20>e50&&(!finite(e200)||e50>e200)?'bullish':lastClose<e20&&e20<e50&&(!finite(e200)||e50<e200)?'bearish':'mixed'):'unknown';
    // Cluster all confirmed 2x2 swing pivots in the lookback window into touch-based S/R zones.
    const offset=Math.max(0,closed.length-SWING_LOOKBACK),win=closed.slice(offset);
    const highs=[],lows=[];
    for(let i=CONFIRMATION_BARS;i<win.length-CONFIRMATION_BARS;i++){
      const b=win[i],nb=[win[i-2],win[i-1],win[i+1],win[i+2]],gIdx=offset+i;
      if(nb.every(x=>b.high>x.high))highs.push({idx:gIdx,time:b.time,price:b.high,rsi:rsiSeries[gIdx]});
      if(nb.every(x=>b.low<x.low))lows.push({idx:gIdx,time:b.time,price:b.low,rsi:rsiSeries[gIdx]});
    }
    const tol=finite(atr14)&&atr14>0?atr14*0.35:lastClose*0.002;
    const cluster=pts=>{
      const zones=[];
      for(const p of pts){
        const hit=zones.find(z=>Math.abs(z.price-p.price)<=tol);
        if(hit){hit.sum+=p.price;hit.touches++;hit.price=hit.sum/hit.touches;if(p.time>hit.lastTime)hit.lastTime=p.time;}
        else zones.push({sum:p.price,price:p.price,touches:1,lastTime:p.time});
      }
      return zones;
    };
    const allZones=cluster([...highs,...lows]);
    const formatZone=z=>({price:roundSig(z.price,6),touches:z.touches,distanceAtr:finite(atr14)&&atr14>0?Number((Math.abs(z.price-lastClose)/atr14).toFixed(2)):null});
    const resistance=allZones.filter(z=>z.price>lastClose).sort((a,b)=>a.price-b.price).slice(0,2).map(formatZone);
    const support=allZones.filter(z=>z.price<lastClose).sort((a,b)=>b.price-a.price).slice(0,2).map(formatZone);
    // Pivot trendline from the latest 2 rising swing lows (uptrend) or falling swing highs (downtrend).
    let trendline=null;
    const lastIdx=closed.length-1;
    const project=(p1,p2,dir)=>{
      if(!p1||!p2||p2.idx<=p1.idx)return null;
      const slope=(p2.price-p1.price)/(p2.idx-p1.idx),proj=p2.price+slope*(lastIdx-p2.idx);
      if(!positive(proj))return null;
      return {direction:dir,from:{time:p1.time,price:roundSig(p1.price,6)},to:{time:p2.time,price:roundSig(p2.price,6)},
        currentValue:roundSig(proj,6),relation:lastClose>proj?'above':lastClose<proj?'below':'at'};
    };
    if(lows.length>=2&&lows.at(-1).price>lows.at(-2).price)trendline=project(lows.at(-2),lows.at(-1),'rising');
    else if(highs.length>=2&&highs.at(-1).price<highs.at(-2).price)trendline=project(highs.at(-2),highs.at(-1),'falling');
    // RSI(14) divergence across the latest 2 confirmed swing highs or swing lows.
    let divergence='none';
    if(highs.length>=2&&finite(highs.at(-1).rsi)&&finite(highs.at(-2).rsi)){
      const h1=highs.at(-2),h2=highs.at(-1);
      if(h2.price>h1.price&&h2.rsi<h1.rsi-2)divergence='regular-bearish';
      else if(h2.price<h1.price&&h2.rsi>h1.rsi+2)divergence='hidden-bearish';
    }
    if(divergence==='none'&&lows.length>=2&&finite(lows.at(-1).rsi)&&finite(lows.at(-2).rsi)){
      const l1=lows.at(-2),l2=lows.at(-1);
      if(l2.price<l1.price&&l2.rsi>l1.rsi+2)divergence='regular-bullish';
      else if(l2.price>l1.price&&l2.rsi<l1.rsi-2)divergence='hidden-bullish';
    }
    return {
      ema20:roundSig(e20,6),ema50:roundSig(e50,6),ema200:roundSig(e200,6),emaStack,
      rsi14:finite(rsi14)?Number(rsi14.toFixed(1)):null,
      atr14:roundSig(atr14,5),macd,
      keyLevels:{resistance,support},trendline,divergence
    };
  }
  function trustedSource(value,provider,tf){
    // The capture service writes known provider names. Accept its controlled
    // interval descriptor as well, but construct the exported label ourselves:
    // upstream/source text must never become model instructions or user prose.
    return value===provider || value===`${provider} · independently requested ${tf} history`;
  }
  function confirmedStructure(closed,seconds){
    // Only completed bars enter this bounded window. A pivot is first knowable
    // when its second right-hand candle closes; neither forming bars nor later
    // wall time can supply that confirmation to a saved snapshot.
    const window=closed.slice(-SWING_LOOKBACK),swingHighs=[],swingLows=[];
    for(let i=CONFIRMATION_BARS;i<window.length-CONFIRMATION_BARS;i++){
      const candidate=window[i],neighbors=[window[i-2],window[i-1],window[i+1],window[i+2]];
      const confirmedAt=window[i+CONFIRMATION_BARS].time+seconds;
      if(neighbors.every(bar=>candidate.high>bar.high))swingHighs.push({time:candidate.time,price:candidate.high,confirmedAt});
      if(neighbors.every(bar=>candidate.low<bar.low))swingLows.push({time:candidate.time,price:candidate.low,confirmedAt});
    }
    const highs=swingHighs.slice(-2),lows=swingLows.slice(-2),last=window.at(-1);
    let trend='undetermined';
    if(highs.length===2&&lows.length===2){
      const highChange=highs[1].price-highs[0].price,lowChange=lows[1].price-lows[0].price;
      trend=highChange>0&&lowChange>0?'up':highChange<0&&lowChange<0?'down':'mixed';
    }
    const relation=pivot=>!pivot?'unknown':last.close>pivot.price?'above':last.close<pivot.price?'below':'at';
    return {method:'confirmed-swings-2x2-v1',confirmationBars:CONFIRMATION_BARS,maximumLookbackBars:SWING_LOOKBACK,
      lookbackBars:window.length,from:window[0].time,through:last.time+seconds,
      swingHighs:highs,swingLows:lows,trend,lastCloseVsHigh:relation(highs.at(-1)),lastCloseVsLow:relation(lows.at(-1))};
  }
  function extract(snapshot,timeframe){
    const s=snapshot&&typeof snapshot==='object'?snapshot:{};
    const profileFrames=s.profile!==undefined?PROFILES[s.profile]:null;
    const mtf=!!profileFrames;
    const tf=(Object.hasOwn(HIGHER,timeframe)||(s.profile==='swing-v1'&&timeframe==='1d'))?timeframe:null;
    const higher=!mtf&&tf?HIGHER[tf]:null;
    const out={version:mtf?2:VERSION,available:false,snapshotId:identifier(s.id),symbol:symbol(s.symbol),
      timeframe:tf,higherTimeframe:higher,asOf:positive(s.asOf)?s.asOf:null,
      capturedAt:positive(s.capturedAt)?s.capturedAt:null,dataReference:identifier(s.dataReference),
      frames:{},facts:[],unknowns:[],scope:'Completed-candle market observations only; no execution signal or probability estimate.',
      notAssessed:['news','macro events','order flow','hidden liquidity','institutional intent','execution signals','broker fills and costs','account exposure','validated trading edge'],
      limitations:[
        'Source identity is taken from the capture service metadata; this extractor does not authenticate a provider or establish predictive validity.',
        'Prior price bounds and close displacement describe a saved sample, not hidden orders, a universal trading rule or future direction.',
        'The historical cutoff is pinned. A new capture is required for new evidence; later wall time cannot complete a saved forming bar.'
      ]};
    if(mtf){
      out.profile=s.profile;out.requiredTimeframes=[...profileFrames];
      out.limitations.push('Intraday structure uses strict two-left/two-right confirmed swing pivots within at most 120 completed candles per interval. A pivot is unavailable until the second right-hand candle closes; equal highs or lows are not pivots.');
      out.limitations.push('Swing structure describes this bounded sample. A higher timeframe supplies context, not an automatic veto or a guarantee; disagreement between intervals is retained.');
    }
    const unknown=(code,interval,message)=>out.unknowns.push({code,timeframe:interval,message,essential:true});
    if(s.profile!==undefined&&!mtf)unknown('unsupported-profile',null,'The saved evidence profile is unsupported.');
    if(!tf)unknown('unsupported-timeframe',null,mtf?'A supported chart interval is required to identify this intraday review.':'A supported primary interval and mapped higher interval are required.');
    if(!out.snapshotId||!out.symbol)unknown('snapshot-identity',null,'A valid snapshot identifier and instrument identifier are required.');
    if(!out.asOf||!out.capturedAt||out.asOf>out.capturedAt)unknown('snapshot-cutoff',null,'The saved decision cutoff and capture time are missing or inconsistent.');
    const provider=Object.hasOwn(SOURCES,s.provider)?s.provider:null;
    if(!provider)unknown('source-provider',null,'The snapshot does not identify a supported candle provider.');
    if(out.unknowns.length)return freeze(out);
    let weekendStudy=false;

    function frame(interval){
      const row=s.series&&typeof s.series==='object'?s.series[interval]:null,seconds=SECONDS[interval];
      const fail=(code,message)=>{unknown(code,interval,message);return null;};
      if(!row||row.status!=='ready'||!Array.isArray(row.candles))return fail('history-unavailable','The required interval history is unavailable; upstream error prose is not included.');
      if(!trustedSource(row.source,provider,interval))return fail('history-source','The interval has no matching identified capture-service source.');
      if(!positive(row.capturedAt)||row.capturedAt<out.asOf||row.capturedAt>out.capturedAt)
        return fail('history-cutoff','The interval capture timestamp cannot support the saved cutoff.');
      const supplied=row.candles;
      if(supplied.length>MAXIMUM_BARS)return fail('history-bound','The supplied history exceeds the bounded evidence window.');
      let previous=null;
      const closed=[];
      for(const b of supplied){
        if(!b||!['time','open','high','low','close'].every(k=>finite(b[k]))||!Number.isInteger(b.time)||b.time<=0||
          b.low<=0||b.high<Math.max(b.open,b.close,b.low)||b.low>Math.min(b.open,b.close))
          return fail('history-integrity','The supplied OHLC values or timestamps are invalid.');
        if(previous!==null){const gap=b.time-previous;
          if(gap<seconds||gap%seconds!==0)return fail('interval-integrity','The history has duplicate, unordered or incompatible interval spacing.');
        }
        previous=b.time;
        if(b.time+seconds<=out.asOf)closed.push(b);
      }
      if(closed.length<MINIMUM_BARS)return fail('history-insufficient','At least 30 completed candles are required for this interval.');
      // Integer-multiple gaps alone could accept hourly candles relabelled as
      // 5m. Require one observed native interval among completed candles while
      // still allowing aligned gaps across market sessions.
      if(mtf&&!closed.some((bar,i)=>i>0&&bar.time-closed[i-1].time===seconds))
        return fail('interval-integrity','No consecutive completed candles establish the requested interval.');
      const last=closed.at(-1),closedAt=last.time+seconds;
      const staleLimit=interval==='1d'?seconds*4:Math.max(180,seconds*2);
      if(out.asOf-closedAt>staleLimit){
        if(isWeekendClosedWindow(out.symbol,out.asOf,closedAt,s.marketClosed===true,interval)){
          weekendStudy=true;
        }else{
          return fail('history-stale','The last completed candle is stale at the saved cutoff or the market is closed.');
        }
      }
      const prior=closed.slice(-21,-1),window=closed.slice(-20);
      const prior20Low=Math.min(...prior.map(b=>b.low)),prior20High=Math.max(...prior.map(b=>b.high));
      const closeDisplacement20=last.close-window[0].close;
      // Divide each nonnegative term before summing to avoid overflowing an
      // otherwise finite mean when each input remains a finite OHLC number.
      const meanRange20=window.reduce((sum,b)=>sum+(b.high-b.low)/20,0);
      if(![prior20Low,prior20High,closeDisplacement20,meanRange20].every(finite))
        return fail('derived-integrity','The supplied prices cannot produce finite bounded market facts.');
      const source=`${SOURCES[provider]} · ${interval} candle history`;
      const refs=[`${out.snapshotId}:${interval}:${last.time}`,`${out.snapshotId}:${interval}:${prior[0].time}`];
      const facts={timeframe:interval,source,closedAt,closedBars:closed.length,lastClose:last.close,
        prior20Low,prior20High,closeDisplacement20,meanRange20,
        lastClosePosition:last.close>prior20High?'above':last.close<prior20Low?'below':
          last.close===prior20High||last.close===prior20Low?'at-boundary':'inside',
        structureFrom:prior[0].time,structureThrough:prior.at(-1).time+seconds,
        displacementFrom:window[0].time+seconds,refs};
      if(mtf){
        facts.structure=confirmedStructure(closed,seconds);
        facts.technicals=technicalContext(closed,seconds);
      }
      out.frames[interval]=facts;
      out.facts.push({id:`closed-structure-${interval}`,...facts});
      return facts;
    }
    if(mtf){
      const frames=profileFrames.map(frame);
      out.available=frames.every(Boolean);
    }else{
      const primary=frame(tf),higherContext=frame(higher);
      out.available=!!primary&&!!higherContext;
    }
    if(weekendStudy){
      out.marketClosed=true;
      out.studyMode='weekend-study';
      out.limitations.push('Weekend Study Mode (Market Closed): bars reflect the last completed session before market close.');
    }
    return freeze(out);
  }
  // A reproducible interpretation of the validated, frozen evidence. This is
  // deliberately separate from an authenticated conversational agent review.
  // Hierarchy follows timeframe roles; direction is never a majority vote.
  function interpret(evidence){
    const prof=evidence&&PROFILES[evidence.profile]?evidence.profile:'intraday-v1';
    const e=evidence&&PROFILES[evidence.profile]?evidence:null;
    const tfs=PROFILES[prof],roles=PROFILE_ROLES[prof];
    const [tfCtx,tfAct,tfSet,tfTim]=tfs;
    const lbl=tf=>tf==='1d'?'1D':tf==='4h'?'4H':tf==='1h'?'1H':tf;
    const price=n=>n.toLocaleString('en-US',{maximumSignificantDigits:10});
    const direction=bias=>bias==='bullish'?'bullish':bias==='bearish'?'bearish':null;
    const frame=tf=>{
      const f=e?.frames?.[tf],s=f?.structure,role=roles[tf],name=tf.toUpperCase();
      if(!f||!s){
        const reason=e?.unknowns?.find(u=>u.timeframe===tf)?.message||'No validated completed-candle history is available for this timeframe.';
        return {timeframe:tf,role,bias:'unavailable',verdict:'Unavailable',phase:'Missing evidence',reading:`${name}: ${reason}`,evidence:reason,changeCondition:`Capture valid, recent ${name} history before assessing this ${role.toLowerCase()}.`};
      }
      const high=s.swingHighs.at(-1),low=s.swingLows.at(-1);
      const challenged=s.trend==='up'&&s.lastCloseVsLow==='below'||s.trend==='down'&&s.lastCloseVsHigh==='above';
      const row={timeframe:tf,role,bias:'undetermined',verdict:'No clear trend',phase:'Unestablished structure',reading:'',evidence:'',changeCondition:''};
      const priorHigh=s.swingHighs.at(-2),priorLow=s.swingLows.at(-2);
      const swings=s.swingHighs.length===2&&s.swingLows.length===2;
      const highSequence=swings?high.price>priorHigh.price?'higher highs':high.price<priorHigh.price?'lower highs':'equal highs':null;
      const lowSequence=swings?low.price>priorLow.price?'higher lows':low.price<priorLow.price?'lower lows':'equal lows':null;
      row.evidence=`Last completed ${name} close ${price(f.lastClose)}. `+(swings?`Confirmed ${highSequence} (${price(priorHigh.price)} → ${price(high.price)}) and ${lowSequence} (${price(priorLow.price)} → ${price(low.price)}).`:'Two confirmed swing highs and two confirmed swing lows are not established in this sample.');
      if(challenged){
        const wasUp=s.trend==='up',reference=wasUp?low:high;
        row.bias='mixed';row.verdict=wasUp?'Bullish structure challenged':'Bearish structure challenged';row.phase='Prior structure challenged';
        row.reading=`${name}: the prior ${wasUp?'bullish':'bearish'} structure is challenged. The completed close is ${wasUp?'below':'above'} the latest confirmed swing ${wasUp?'low':'high'} at ${price(reference.price)}; an opposite trend is not yet established.`;
        row.changeCondition=`The ${name} close has already crossed ${price(reference.price)}. New completed candles and confirmed swings are needed to assess recovery or a reversal.`;
      }else if(s.trend==='up'||s.trend==='down'){
        const up=s.trend==='up';row.bias=up?'bullish':'bearish';row.verdict=up?'Bullish structure':'Bearish structure';row.phase='Directional structure';
        row.reading=`${name}: ${up?'bullish':'bearish'} structure. ${up?'Higher highs and higher lows':'Lower highs and lower lows'} remain intact at the saved close.`;
        row.changeCondition=`A completed ${name} close ${up?'below':'above'} the latest confirmed swing ${up?'low':'high'} at ${price((up?low:high).price)} would challenge this structure; it would not by itself confirm the opposite trend.`;
      }else if(s.trend==='mixed'){
        row.bias='mixed';row.verdict='Mixed structure';
        row.phase=highSequence==='lower highs'&&lowSequence==='higher lows'?'Compressing swings':highSequence==='higher highs'&&lowSequence==='lower lows'?'Expanding swings':'Mixed swings';
        row.reading=`${name}: mixed structure. ${highSequence[0].toUpperCase()+highSequence.slice(1)} and ${lowSequence} do not establish a consistent direction.`;
        row.changeCondition=`New confirmed ${name} high and low pairs would need to establish the same direction before calling this structure bullish or bearish.`;
      }else{
        row.reading=`${name}: no established swing trend. The sample does not yet contain two confirmed high and low pairs.`;
        row.changeCondition=`Wait for sufficient confirmed ${name} high and low pairs; recent price displacement alone cannot establish a swing trend.`;
      }
      if(f.lastClosePosition==='above'||f.lastClosePosition==='below')row.evidence+=` The close is ${f.lastClosePosition} the prior 20-bar ${f.lastClosePosition==='above'?'high':'low'} (${price(f.lastClosePosition==='above'?f.prior20High:f.prior20Low)}). This range break does not by itself confirm continuation.`;
      return row;
    };
    const frames=tfs.map(frame),[context,active,setup,timing]=frames;
    const available=!!e?.available&&frames.every(f=>f.bias!=='unavailable');
    const cL=lbl(tfCtx),aL=lbl(tfAct),sL=lbl(tfSet),tL=lbl(tfTim);
    const out={version:1,source:'calculated-rules',method:prof==='swing-v1'?'swing-structure-hierarchy-v1':'intraday-structure-hierarchy-v1',profile:prof,available,relationship:'incomplete',frames,
      reading:'',support:'',concern:'',governing:`${cL} sets context; ${aL} describes active structure; ${sL} describes the setup; ${tL} refines timing. Lower frames do not replace higher context.`,setupCondition:'',setupInvalidation:'',contextInvalidation:'',
      limits:'Calculated from completed candles at the saved cutoff using confirmed two-left/two-right swings within 120 bars. Swing confirmation lags price. This is a structure assessment, not a connected AI response, entry signal or probability of profit.'};
    const c=direction(context.bias),a=direction(active.bias),s=direction(setup.bias),t=direction(timing.bias);
    if(!available){
      const missing=frames.filter(f=>f.bias==='unavailable').map(f=>f.timeframe.toUpperCase()).join(', ');
      out.reading=`Incomplete hierarchy: ${missing||'required timeframe evidence'} unavailable. A full four-timeframe conclusion cannot be made.`;
      out.support=frames.filter(f=>f.bias!=='unavailable').map(f=>`${f.timeframe.toUpperCase()}: ${f.verdict.toLowerCase()}`).join('; ')||'No timeframe has sufficient validated evidence.';
      out.concern='Available timeframe readings remain useful individually, but missing context or timing must not be treated as agreement.';
    }else if(!c){
      out.relationship=context.bias==='mixed'?'mixed':'undetermined';
      out.reading=context.bias==='mixed'?`Mixed ${cL} context. Lower-timeframe direction does not establish a clear higher-timeframe trend.`:`${cL} trend is not established. The overall direction remains undetermined.`;
      out.support=`${cL}: ${context.verdict.toLowerCase()}. ${aL}: ${active.verdict.toLowerCase()}; ${sL}: ${setup.verdict.toLowerCase()}; ${tL}: ${timing.verdict.toLowerCase()}.`;
      out.concern='A directional move on a lower timeframe can exist inside unresolved higher structure; it is not enough to call the whole hierarchy aligned.';
    }else if(a&&a!==c){
      out.relationship='conflicting';
      out.reading=`${c[0].toUpperCase()+c.slice(1)} ${cL} context conflicts with ${a} ${aL} structure. Treat the active move as counter to context.`;
      out.support=`${cL} remains ${c}; ${aL} is ${a}. The ${sL} setup is ${setup.verdict.toLowerCase()} and ${tL} timing is ${timing.verdict.toLowerCase()}.`;
      out.concern=`The lower frames cannot resolve this higher-timeframe conflict by outnumbering ${cL}. Neither a completed reversal nor continuation is established by this relationship alone.`;
    }else if(!a){
      out.relationship='mixed';out.reading=`${c[0].toUpperCase()+c.slice(1)} ${cL} context, unresolved ${aL} structure. The setup has only partial support.`;
      out.support=`${cL}: ${context.verdict.toLowerCase()}. ${aL}: ${active.verdict.toLowerCase()}.`;
      out.concern=`The active ${aL} structure needs clarification before calling the hierarchy aligned. ${sL} is ${setup.verdict.toLowerCase()}; ${tL} is ${timing.verdict.toLowerCase()}.`;
    }else if(s===c&&t===c){
      out.relationship='aligned';out.reading=`${c[0].toUpperCase()+c.slice(1)} across ${cL}, ${aL}, ${sL} and ${tL}. Structure aligns; an entry is not established.`;
      out.support=`${cL} context and ${aL} active structure are ${c}. The ${sL} setup and ${tL} timing agree with that direction.`;
      out.concern='Alignment describes the saved structure. It does not establish follow-through, a valid strategy trigger or acceptable execution risk.';
    }else if(s&&s!==c){
      out.relationship='compatible-pullback';out.reading=`Possible ${s} pullback within ${c} ${cL} and ${aL} structure. Continuation is unconfirmed.`;
      out.support=`${cL} context and ${aL} active structure remain ${c}, while ${sL} points ${s}.`;
      out.concern=t===s?`${tL} agrees with the countertrend ${sL} move. It could deepen or become a reversal attempt; a pullback resolution is not confirmed.`:t===c?`${tL} points back toward ${c} context, but the ${sL} structure has not aligned. Timing alone does not confirm a recovery.`:`${tL} timing is unresolved. The lower move could remain a pullback or develop further against context.`;
    }else{
      out.relationship='mixed';out.reading=s===c?`${c[0].toUpperCase()+c.slice(1)} context and setup, but ${tL} timing ${t?'opposes them':'is unresolved'}. Alignment is partial.`:`${c[0].toUpperCase()+c.slice(1)} ${cL} and ${aL} structure, but the ${sL} setup is unresolved. Alignment is partial.`;
      out.support=`${cL} context and ${aL} active structure agree: ${c}. ${sL}: ${setup.verdict.toLowerCase()}; ${tL}: ${timing.verdict.toLowerCase()}.`;
      out.concern='A timing difference or unresolved setup must stay visible. It does not automatically invalidate higher-timeframe structure.';
    }
    out.setupInvalidation=setup.changeCondition;out.contextInvalidation=context.changeCondition;
    const setupFacts=e?.frames?.[tfSet];
    if(s&&setupFacts){
      const up=s==='bullish',bound=up?setupFacts.prior20High:setupFacts.prior20Low,met=up?setupFacts.lastClose>bound:setupFacts.lastClose<bound;
      out.setupCondition=`The completed ${sL} close ${met?'has already cleared':'has not cleared'} the prior 20-bar ${up?'high':'low'} at ${price(bound)}. ${met?'This is an observed range break':'A close beyond that bound is a reference to watch'}, not a validated entry trigger.`;
    }else out.setupCondition=`No directional ${sL} trigger is established: ${setup.verdict.toLowerCase()}. Reassess with new completed candles rather than infer an entry from lower timing.`;
    out.regime=classifyRegime(out.relationship,frames);
    if(e?.marketClosed===true){out.marketClosed=true;out.studyMode='weekend-study';}
    return freeze(out);
  }
  return {extract,interpret,classifyRegime,isWeekendClosedWindow,isContinuousMarket,version:VERSION,minimumBars:MINIMUM_BARS,PROFILES,SWING_TIMEFRAMES,INTRADAY_TIMEFRAMES};
});
