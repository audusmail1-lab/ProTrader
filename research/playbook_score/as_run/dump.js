// every finished setup of a playbook, on closed candles, through the live engine, with what was known at that moment
const fs=require('fs'),W=require('/home/claude/pt-main/static/plan-watch.js'),R='/home/claude/pt-main/static/',CORE=require(R+'day-core.js');
const src=fs.readFileSync(R+'journal-pro-v1.js','utf8'),i0=src.indexOf('const TEMPLATES = ['),T=eval(src.slice(i0+18,src.indexOf('];',i0)+1));const skip=r=>CORE.measure(r,{minRR:2,sessions:['London']},{})!==null;
const [,,file,out,tpls,tfs]=process.argv;const b=fs.readFileSync(file),f=new Float64Array(b.buffer,b.byteOffset,b.length/8);
const agg=g=>{const o=[];let y=null;for(let i=0;i<f.length;i+=5){const k=Math.floor(f[i]/g)*g;if(!y||y.time!==k){y={time:k,open:f[i+1],high:f[i+2],low:f[i+3],close:f[i+4],m:i/5};o.push(y)}else{if(f[i+2]>y.high)y.high=f[i+2];if(f[i+3]<y.low)y.low=f[i+3];y.close=f[i+4];y.m=i/5}}return o};
const S={'1m':60,'5m':300,'15m':900,'30m':1800,'1h':3600,'2h':7200,'4h':14400},LINES={};for(const [n,g] of [['15m',900],['1h',3600],['4h',14400],['1d',86400]])LINES[n]=W.trendLine(agg(g),g);
const rows=[],TP={tpl_bos_ob:0,tpl_liq_sweep:1,tpl_ict_fvg:2};
for(const tf of tfs.split(','))for(const id of tpls.split(',')){const t=T.find(x=>x.id===id),spec=W.compile(t,skip),B=agg(S[tf]);const w=W.follower(spec,{tfSec:S[tf],htf:{'15m':LINES['1h'],'1h':LINES['1h'],'4h':LINES['4h']}});let last=null;const n0=rows.length;
 for(let i=0;i<B.length;i++){const c=B[i];w.step(c);const r=w.read(),s=r.setup;if(!s||!s.completedAt||s.completedAt!==r.at||s.key===last)continue;last=s.key;const risk=Math.abs(c.close-s.stop);if(!(risk>0)||!(r.atr>0))continue;
  const d=s.dir,q=W.scoreSetup({dir:d,risk,room:s.room},c,r.atr,{htfDir:W.dirAt(LINES['1h'],r.at)||null,needRR:spec.need,spreadShare:null,obMitigated:!!s.obMitigated});
  const rng=Math.max(1e-12,c.high-c.low);rows.push([TP[id],S[tf],c.m,r.at,d,c.close,s.stop,r.atr,(r.at-s.since)/S[tf],s.room,d*(s.last-c.close)/r.atr,Math.abs(s.last-s.stop)/r.atr,d*(c.close-c.open)/r.atr,(d>0?Math.min(c.open,c.close)-c.low:c.high-Math.max(c.open,c.close))/rng,rng/r.atr,W.dirAt(LINES['15m'],r.at)*d,W.dirAt(LINES['1h'],r.at)*d,W.dirAt(LINES['4h'],r.at)*d,W.dirAt(LINES['1d'],r.at)*d,s.obMitigated?1:0,q.score]);}
 console.log(file.split('/').pop(),tf,id,B.length,rows.length-n0)}
fs.writeFileSync(out,Buffer.from(new Float64Array(rows.flat()).buffer));
