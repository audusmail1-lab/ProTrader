/* PROTrader news and events (stage 1: US and euro area), from the approved preview (14 Dec 2026).
   Read-only with respect to trading: it never places, changes or closes an order. The order ticket
   asks it whether a new order falls inside the trader's news pause; the trader's rule decides
   whether that only warns, asks for a tick, or blocks new orders. Every new order is recorded as
   kept or broken. Everything shown comes from econ_events.py; nothing is invented when data is
   missing. Off unless the server says ECON_EVENTS is on. */
(function () {
  'use strict';
  if (window.EVX) return;

  /* ── styles (scoped to the overlay, the chip, the ticket box and the ORACLE note) ── */
  const CSS = `
:root{color-scheme:dark;--brand:#05443a;--card:#fff;--ink:#15211e;--ink2:#5d6b67;--line:rgba(21,33,30,.12);--mint:#c9f2dc;--up:#089981;--down:#f23645;--amber:#f5b63a;--amberbg:#fff3e0;--amberink:#6b3d00;--wash:#f3f6f5;--t2:rgba(255,255,255,.78);--t3:rgba(255,255,255,.62)}
*{box-sizing:border-box;min-width:0}
button,select,input{font:inherit;color:inherit}
button{cursor:pointer}
.wrap{max-width:860px;margin:0 auto;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
.top{padding-top:calc(14px + env(safe-area-inset-top,0px));padding-bottom:6px}
.toprow{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px}
h1{font-size:clamp(24px,5vw,32px);line-height:1.05;letter-spacing:-.02em;margin:0;font-weight:800;color:#fff}
.close{border:0;background:rgba(255,255,255,.12);color:#fff;width:36px;height:36px;border-radius:50%;font-size:17px}
.sub{font-size:13px;color:var(--t3);margin:6px 0 0}
.modes{display:flex;background:rgba(255,255,255,.1);border-radius:999px;padding:3px}
.modes button{border:0;background:none;color:var(--t2);font-weight:700;font-size:13px;padding:6px 12px;border-radius:999px}
.modes button[aria-pressed=true]{background:#fff;color:var(--brand)}
.mrow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px;font-size:13px;color:var(--t2)}
.mrow select{border:0;border-radius:999px;padding:6px 12px;font-weight:700;background:var(--mint);color:var(--brand)}
.covl{font-size:12px;border-radius:999px;padding:3px 9px;font-weight:700;background:rgba(255,255,255,.12);color:#fff}
.covl.main{background:#dff5ee;color:#06705e}.covl.partial{background:var(--amberbg);color:var(--amberink)}.covl.none{background:#fde5e7;color:#a5161f}
.tabs{display:flex;gap:4px;margin-top:12px;border-bottom:1px solid rgba(255,255,255,.12);overflow-x:auto;scrollbar-width:none}
@media(max-width:820px){.tabs{flex-wrap:wrap;overflow:visible}.tab{padding:8px 10px 9px;font-size:13px}}
.tabs::-webkit-scrollbar{display:none}
.tab{border:0;background:none;color:var(--t2);font-weight:700;padding:10px 11px 11px;position:relative;white-space:nowrap;flex:none}
.tab[aria-selected=true]{color:#fff}
.tab[aria-selected=true]::after{content:"";position:absolute;left:10px;right:10px;bottom:-1px;height:3px;border-radius:3px;background:var(--mint)}
main{padding-top:14px;padding-bottom:calc(40px + env(safe-area-inset-bottom,0px))}
.card{background:var(--card);color:var(--ink);border-radius:22px;padding:16px;box-shadow:0 10px 30px rgba(0,0,0,.18);color-scheme:light}
.card+.card{margin-top:14px}
h2{font-size:19px;margin:0 0 4px;letter-spacing:-.01em}
h3{font-size:16px;margin:14px 0 6px}
h4{margin:0 0 4px;font-size:14px}
.hint{font-size:12px;color:var(--ink2);margin:6px 0 0}
.meta{font-size:13px;color:var(--ink2)}
.pos{color:var(--up)}.neg{color:var(--down)}
.chip{display:inline-block;font-size:11px;font-weight:700;border-radius:999px;padding:1px 7px;margin-left:4px;vertical-align:1px;white-space:nowrap}
.chip.hi{background:#fde5e7;color:#a5161f}.chip.md{background:var(--amberbg);color:var(--amberink)}.chip.lo{background:var(--wash);color:var(--ink2)}
.chip.ok{background:#dff5ee;color:#06705e}.chip.inst{background:#e6eefc;color:#22437a}.chip.perm{background:var(--amberbg);color:var(--amberink)}.chip.cur{background:var(--wash);color:var(--ink2);box-shadow:inset 0 0 0 1px var(--line)}
.btn{border:1px solid var(--line);background:#fff;border-radius:12px;padding:9px 13px;font-weight:700;font-size:14px;color:var(--ink)}
.btn.pri{background:var(--brand);border-color:var(--brand);color:#fff}
.btn.sm{padding:6px 10px;font-size:13px;border-radius:10px}
.btn.ghost{border-color:transparent;background:var(--wash)}
a{color:var(--up);font-weight:700}
.empty{color:var(--ink2);font-size:14px;padding:10px 0}
.row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
table{width:100%;border-collapse:collapse;font-size:14px}
th{font-size:12px;color:var(--ink2);font-weight:700;text-align:left;padding:6px;border-bottom:1px solid var(--line)}
td{padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
.scroll{overflow-x:auto}
.form{display:grid;grid-template-columns:repeat(auto-fit,minmax(13em,1fr));gap:10px;margin-top:8px}
.form label{display:grid;gap:4px;font-size:12px;font-weight:700;color:var(--ink2)}
.form select{border:1px solid var(--line);background:var(--wash);border-radius:12px;padding:9px 11px;font-size:14px;font-weight:600;color:var(--ink)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(8em,1fr));gap:8px;margin-top:8px}
.kpis div{background:var(--wash);border-radius:14px;padding:10px 12px}
.kpis span,.kpis small{display:block;font-size:12px;color:var(--ink2)}
.kpis b{font-size:17px}
.verdict{border-radius:14px;padding:10px 12px;background:var(--wash);margin-top:10px;font-size:14px}
.verdict b{display:block;font-size:16px}
.light{display:grid;grid-template-columns:auto minmax(0,1fr);gap:14px;align-items:center;border-radius:20px;padding:16px;color:var(--ink);background:#fff;margin-top:12px;color-scheme:light}
.light .dot{width:56px;height:56px;border-radius:50%;display:grid;place-items:center}
.light .dot svg{width:28px;height:28px}
.light.green .dot{background:#2bb673}.light.blue .dot{background:#4a7fd6}.light.amber .dot{background:#f5b63a}.light.red .dot{background:#f23645}.light.grey .dot{background:#9aa6a2}
.light.green{box-shadow:inset 0 0 0 2px #2bb673}.light.blue{box-shadow:inset 0 0 0 2px #4a7fd6}.light.amber{box-shadow:inset 0 0 0 2px #f5b63a}.light.red{box-shadow:inset 0 0 0 2px #f23645}.light.grey{box-shadow:inset 0 0 0 2px #9aa6a2}
.light .say{font-size:20px;font-weight:800;line-height:1.15;letter-spacing:-.01em}
.light .sub2{font-size:14px;color:var(--ink2);margin-top:3px}
.light .do{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.light .rule{grid-column:1/-1;background:var(--wash);border-radius:12px;padding:8px 11px;font-size:14px}
.light .part{grid-column:1/-1;background:var(--amberbg);color:var(--amberink);border-radius:12px;padding:8px 11px;font-size:13px}
.steps3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px}
.steps3 div{background:rgba(255,255,255,.08);border-radius:14px;padding:9px 10px;font-size:12px;color:var(--t2)}
.steps3 b{display:block;color:#fff;font-size:13px}
@media(max-width:480px){.steps3{grid-template-columns:1fr;gap:5px}.steps3 div{padding:6px 10px}.steps3 b{display:inline;margin-right:6px}}
.gl{border:0;background:var(--wash);color:var(--ink2);width:20px;height:20px;border-radius:50%;font-size:12px;font-weight:800;line-height:20px;padding:0;margin-left:4px;vertical-align:1px}
.glpop{position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);width:min(92vw,440px);background:#0b2a24;color:#fff;border-radius:16px;padding:14px 16px;z-index:5;box-shadow:0 10px 30px rgba(0,0,0,.35)}
.glpop b{display:block;font-size:16px;margin-bottom:4px}.glpop p{margin:0;font-size:14px;color:rgba(255,255,255,.85)}
.glpop button{position:absolute;top:8px;right:10px;border:0;background:none;color:#fff;font-size:18px}
.hero{margin-top:12px;display:grid;gap:12px;background:linear-gradient(135deg,rgba(255,255,255,.12),rgba(255,255,255,.04));border-radius:20px;padding:14px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12);color:#fff}
@media(min-width:760px){.hero{grid-template-columns:auto minmax(0,1fr)}}
.gauge{display:flex;gap:12px;align-items:center}
.ring{width:84px;height:84px;flex:none;position:relative}
.ring svg{width:84px;height:84px;transform:rotate(-90deg)}
.ring b{position:absolute;inset:0 0 8px;display:grid;place-items:center;font-size:24px;font-weight:800}
.ring small{position:absolute;left:12px;right:12px;bottom:20px;text-align:center;font-size:8px;line-height:1;font-weight:700;color:var(--t3);letter-spacing:.04em}
.gtxt .glv{font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--t3)}
.gtxt .nm{font-size:20px;font-weight:800;line-height:1.15}
.gtxt .cd{font-size:13px;color:var(--t2);margin-top:2px}
.why2{font-size:12px;color:var(--t3);margin-top:6px}
.why2 summary{cursor:pointer;font-weight:700;color:var(--mint)}
.tl svg{display:block;width:100%;height:58px;margin-top:-10px}
.tldays{display:grid;grid-template-columns:repeat(5,1fr);font-size:11px;font-weight:700;color:var(--t3)}.tldays span{padding-left:4px}
.tlnote{font-size:12px;color:var(--t3);margin-top:4px}
.filter{display:flex;gap:6px;align-items:center;font-size:13px;color:var(--ink2);margin:8px 0}
.ev{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:10px;align-items:start;border-top:1px solid var(--line);padding:10px 0 10px 10px;position:relative;cursor:pointer;border-radius:12px}
.ev:first-of-type{border-top:0}
.ev time{font-size:12px;font-weight:700;color:var(--ink2);line-height:1.3}
.ev .t{font-weight:700}
.ev .why{font-size:12px;color:var(--ink2);margin-top:2px}
.ev .nums{font-size:12px;text-align:right;white-space:nowrap;color:var(--ink2)}
.ev .nums b{color:var(--ink)}
.ev .cdn{display:block;font-size:11px;font-weight:700;color:var(--amberink);margin-top:2px}
@media(max-width:600px){.ev{grid-template-columns:56px minmax(0,1fr)}.ev .nums{grid-column:2;text-align:left;white-space:normal}}
.ev.next{background:linear-gradient(90deg,var(--amberbg),transparent 70%)}
.bar,.ibar{position:absolute;left:0;top:12px;bottom:12px;width:3px;border-radius:2px}
.bar.hi,.ibar.hi{background:var(--down)}.bar.md,.ibar.md{background:var(--amber)}.bar.lo,.ibar.lo{background:#c5ceca}
.sev{border-top:1px solid var(--line);padding:12px 0 12px 12px;position:relative;cursor:pointer}
.sev:first-of-type{border-top:0}
.sev .when{font-size:13px;font-weight:800;color:var(--ink2)}
.sev .when.soon{color:var(--amberink)}
.sev .nm{font-weight:800;font-size:16px;margin:1px 0}
.sev .what{font-size:14px;color:var(--ink2)}
.sev .pause{display:inline-block;margin-top:6px;font-size:13px;font-weight:700;background:#fde5e7;color:#a5161f;border-radius:10px;padding:4px 9px}
.sev .res{margin-top:6px;font-size:14px}
.det{grid-column:1/-1;background:var(--wash);border-radius:14px;padding:12px;margin-top:8px;display:grid;gap:10px;cursor:default}
.cases{display:grid;gap:6px}
.cases div{background:#fff;border-radius:10px;padding:8px 10px;font-size:14px;box-shadow:inset 0 0 0 1px var(--line)}
.cases div.on{box-shadow:inset 0 0 0 2px var(--brand)}
.cases b{display:block}
.mv{display:grid;grid-template-columns:repeat(auto-fit,minmax(8.5em,1fr));gap:6px}
.mv div{background:#fff;border-radius:10px;padding:7px 9px;font-size:12px;box-shadow:inset 0 0 0 1px var(--line)}
.mv div b{display:block;font-size:15px}
.mv div.sel{box-shadow:inset 0 0 0 2px var(--brand)}
.plan{display:grid;gap:8px}
.plan label{display:grid;gap:3px;font-size:12px;font-weight:700;color:var(--ink2)}
.plan input[type=text]{border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:14px;background:#fff;color:var(--ink);font-weight:600}
.plan label.opt{display:flex;gap:10px;align-items:center;font-size:15px;font-weight:600;color:var(--ink);background:#fff;border-radius:12px;padding:10px 12px;box-shadow:inset 0 0 0 1px var(--line);cursor:pointer}
.plan label.opt:has(input:checked){box-shadow:inset 0 0 0 2px var(--brand)}
.plan label.opt input{width:18px;height:18px;margin:0;flex:none;accent-color:var(--brand)}
.saved{font-size:12px;color:#06705e;font-weight:700}
.happened{border-radius:12px;padding:9px 11px;background:#fff;box-shadow:inset 0 0 0 2px var(--brand);font-size:13px}
.why{border-radius:18px;padding:12px 14px;margin:10px 0;background:var(--wash);display:grid;gap:6px}
.why.dn{background:#fde5e7}.why.up{background:#dff5ee}.why.wait{background:#e6eefc}
.whyhd{display:flex;gap:10px;align-items:center}
.wi{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:18px;background:#fff;flex:none;color:var(--ink2)}
.why.dn .wi{color:var(--down)}.why.up .wi{color:var(--up)}.why.wait .wi{color:#22437a}
.why small{display:block;font-size:12px;font-weight:700;color:var(--ink2)}
.why b{display:block;font-size:16px;line-height:1.25}
.why p{margin:0;font-size:14px}
.spk{position:relative;height:112px;background:#fff;border-radius:12px;padding:16px 8px 22px}.spk svg{display:block;width:100%;height:100%;overflow:visible}
.spk .sl,.spk .ax{position:absolute;font-size:11px;font-weight:700;line-height:1}
.spk .sl{top:4px;margin-left:5px;color:var(--ink)}
.spk .ax{bottom:5px;color:var(--ink2);font-weight:600}.spk .ax.l{left:8px}.spk .ax.r{right:8px}
.nban{border-radius:14px;padding:10px 12px;font-size:14px;margin:8px 0}
.nban.red{background:#fde5e7;color:#5a0e0e}.nban.amber{background:var(--amberbg);color:var(--amberink)}.nban.grey{background:var(--wash);color:var(--ink2)}
.nban b{display:block}
.nnext{display:flex;flex-wrap:wrap;gap:2px 10px;align-items:center;border:1px solid var(--line);border-radius:14px;padding:9px 12px;margin:8px 0;font-size:14px}
.nnext span{font-size:11px;font-weight:800;color:var(--ink2);text-transform:uppercase;letter-spacing:.05em;width:100%}
.nnext em{font-style:normal;color:var(--ink2);font-size:13px}
.nnext .btn{margin-left:auto}
.nchips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:12px 0 4px}
.fchip{border:0;border-radius:999px;padding:6px 11px;font-size:13px;font-weight:700;background:var(--wash);color:var(--ink2);box-shadow:inset 0 0 0 1px var(--line)}
.fchip[aria-pressed=true]{background:var(--brand);color:#fff;box-shadow:none}
.nc{position:relative;border-top:1px solid var(--line);padding:12px 0 12px 12px}
.nc-top{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;font-size:12px;font-weight:700;color:var(--ink2)}
.badge{border-radius:6px;padding:1px 6px;font-size:11px;font-weight:800}
.badge.off{background:#dff5ee;color:#06705e}
.nc h3{font-size:17px;line-height:1.3;margin:4px 0 2px}
.nc-res,.nc-means{margin:4px 0;font-size:14px}
.sc-box{margin:8px 0 6px;display:grid;gap:6px}
.sc-row{border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:var(--wash);font-size:13px;line-height:1.45}
.sc-row.is-hit{border-color:var(--brand);box-shadow:inset 0 0 0 1px var(--brand)}
.sc-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px;flex-wrap:wrap}
.sc-cond{font-weight:700;color:var(--ink)}
.sc-dir{font-size:11px;font-weight:700;padding:2px 7px;border-radius:999px;white-space:nowrap}
.sc-dir.up{background:rgba(47,191,155,.15);color:var(--up)}
.sc-dir.dn{background:rgba(240,86,79,.15);color:var(--down)}
.sc-note{font-size:11px;color:var(--ink2);margin:2px 0 0;line-height:1.4}
.live-pill{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:600;color:var(--up);padding:3px 9px;border-radius:999px;background:rgba(47,191,155,.12)}
.live-dot{width:6px;height:6px;border-radius:999px;background:var(--up);display:inline-block}
.live-clk{font-variant-numeric:tabular-nums;font-size:12px;font-weight:600;color:var(--ink2);padding:3px 9px;border-radius:999px;background:var(--wash)}
.badge-new{background:var(--brand);color:#fff;font-size:10px;font-weight:800;padding:2px 6px;border-radius:999px;letter-spacing:.03em}
.ff-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 8px}
.ff-sep{width:1px;height:18px;background:var(--line);margin:0 2px}
.ff-ccy{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0 8px}
.ff-ccy .fchip{padding:4px 8px;font-size:11.5px}
.cur-pill{display:inline-block;font-size:11px;font-weight:800;letter-spacing:.03em;padding:2px 6px;border-radius:6px;background:var(--wash);color:var(--ink);text-align:center}
.act-better{color:var(--up)!important;font-weight:700}
.act-worse{color:var(--down)!important;font-weight:700}
.rev-tri{font-size:10px;margin-left:3px;vertical-align:1px;cursor:help;color:var(--amber)}
.rev-tri.up{color:var(--up)}.rev-tri.dn{color:var(--down)}
.nxt-tag{display:inline-flex;align-items:center;gap:3px;font-size:10px;font-weight:800;letter-spacing:.04em;color:#2FBF9B;background:rgba(47,191,155,.14);padding:1px 6px;border-radius:999px;margin-top:2px}
.bell-btn{border:1px solid var(--line);background:transparent;border-radius:8px;width:28px;height:28px;display:grid;place-items:center;font-size:13px;color:var(--ink2);padding:0}
.bell-btn[aria-pressed=true]{background:rgba(242,181,68,.16);border-color:rgba(242,181,68,.5);color:#F2B544}
.mkt-dir{display:inline-block;font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:999px;margin-left:5px}
.mkt-dir.up{background:rgba(47,191,155,.15);color:var(--up)}.mkt-dir.dn{background:rgba(240,86,79,.15);color:var(--down)}
.eff-line{margin:0 0 8px;padding:7px 10px;border-radius:10px;background:var(--wash);font-size:12.5px;color:var(--ink2)}
.eff-line b{color:var(--ink)}
.sess-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:6px}
.sess-item{display:flex;justify-content:space-between;align-items:center;padding:6px 9px;border-radius:10px;background:var(--wash);font-size:12px}
.sess-item.open{box-shadow:inset 0 0 0 1px rgba(47,191,155,.35)}
.sess-dot{width:6px;height:6px;border-radius:999px;display:inline-block;margin-right:5px;background:var(--ink2);opacity:.4}
.sess-item.open .sess-dot{background:var(--up);opacity:1}
.nc-means.muted{color:var(--ink2)}
.rx{display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px;font-size:13px;font-weight:700;border-radius:12px;padding:3px 10px;margin:4px 0}
.rx.dn{background:#fde5e7;color:#a5161f}.rx.up{background:#dff5ee;color:#06705e}
.nc-act{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.rdr{margin-top:10px;background:var(--wash);border-radius:14px;padding:10px 12px;display:grid;gap:6px}
.rdr p{margin:0}
.sum{background:#fff;border-radius:12px;padding:9px 11px;font-size:14px;box-shadow:inset 0 0 0 1px var(--line)}
.sum b{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--ink2);margin-bottom:2px}
.rd .sum{background:var(--wash);box-shadow:none}
.more{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:6px}
.more li{background:var(--wash);border-radius:12px;padding:8px 10px;font-size:13px}
.filters{display:grid;gap:7px;margin:10px 0;padding:10px;border-radius:14px;background:var(--wash)}
.filters>div{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.filters span{font-size:11px;font-weight:800;color:var(--ink2);text-transform:uppercase;letter-spacing:.05em;width:64px;flex:none}
.filters .fchip{background:#fff;padding:5px 9px;font-size:12px}
.filters .fchip[aria-pressed=true]{background:var(--brand)}
.nsearch input{flex:1 1 14em;border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:14px;background:#fff;color:var(--ink)}
@media(max-width:520px){.filters span{width:100%}}
.nr{border-top:1px solid var(--line)}
.nr-hd{all:unset;box-sizing:border-box;cursor:pointer;display:grid;grid-template-columns:46px minmax(0,1fr) auto;gap:10px;align-items:start;padding:10px 4px 10px 10px;position:relative;width:100%;border-radius:12px}
.nr-hd:focus-visible{outline:2px solid var(--up);outline-offset:-2px}
.nr-hd time{font-size:13px;font-weight:800;color:var(--ink);line-height:1.2}
.nr-hd time small{display:block;font-size:11px;color:var(--ink2);font-weight:700}
.nr-src{display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:12px;font-weight:700;color:var(--ink2)}
.nr-src .chip{margin-left:0}
.nr-t{display:block;font-weight:700;font-size:15px;line-height:1.3;margin:2px 0 4px;color:var(--ink)}
.tags{display:flex;flex-wrap:wrap;gap:4px}
.tags i{font-style:normal;font-size:11px;font-weight:700;border-radius:6px;padding:1px 6px;background:var(--wash);color:var(--ink2)}
.tags i.sx.hot{background:#fde5e7;color:#a5161f}.tags i.sx.cool{background:#e6eefc;color:#22437a}.tags i.sx.inline{background:#dff5ee;color:#06705e}
.tags i.cl{background:#e6eefc;color:#22437a}
.mini{display:grid;text-align:right;font-weight:800;font-size:14px;line-height:1.15}
.mini small{font-size:10px;font-weight:700;color:var(--ink2)}
.mini.dn{color:var(--down)}.mini.up{color:var(--up)}
.nr.open .nr-hd{background:var(--wash)}
.rd{display:grid;gap:12px;padding:8px 0 14px 10px}
.rd ul,.rdr ul{margin:2px 0;padding-left:18px;font-size:14px}
.kn{font-size:13px}.kn td,.kn th{padding:6px 4px;white-space:nowrap}.kn small.xn{display:block;font-size:11px;font-weight:600;color:var(--ink2)}
.kn td.neg{color:var(--down);font-weight:700}.kn td.pos{color:var(--up);font-weight:700}.muted{color:var(--ink2)}
.stl{margin:0;padding-left:18px;font-size:13px}.stl li{margin:3px 0}.stl time{font-weight:700;color:var(--ink2);margin-right:6px}
.fcrow{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;border-top:1px solid var(--line);padding:10px 0}
.fcrow:first-of-type{border-top:0}
.fcrow .ins{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.fcrow label{display:grid;gap:3px;font-size:12px;font-weight:700;color:var(--ink2)}
.fcrow input{width:100%;border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:15px;font-weight:700;background:var(--wash);color:var(--ink)}
.fcrow input.note{font-weight:500;font-size:13px}
.covt td:first-child{font-weight:700}
.dl{margin:4px 0;padding-left:18px;font-size:14px}.dl li{margin:4px 0}
.learn p{font-size:15px;margin:4px 0}
.gls{display:grid;grid-template-columns:repeat(auto-fit,minmax(15em,1fr));gap:8px}
.gls div{background:var(--wash);border-radius:12px;padding:9px 11px;font-size:14px}.gls b{display:block}
.back{display:none}
.toprow .mrow{order:3;flex-basis:100%;margin-top:2px}
.mrow .pico{margin-right:2px}
.gtxt .cd .cdn{font-weight:800;color:#fff}
.side{display:none}
.sig{display:none}
@media(min-width:1000px){
:root{--card:transparent;--ink:#EEF2F8;--ink2:#A7B0C0;--line:rgba(255,255,255,.07);--wash:rgba(255,255,255,.04);--amberbg:rgba(242,181,68,.12);--amberink:#F2B544;--brand:#4F8CFF;--mint:#4F8CFF;--up:#2FBF9B;--down:#F0564F;--t2:#A7B0C0;--t3:#6E788A;color-scheme:dark}
.wrap{max-width:none;padding-left:12px;padding-right:12px}
.top{padding-top:calc(10px + env(safe-area-inset-top,0px));padding-bottom:8px}
.toprow{flex-wrap:nowrap;justify-content:flex-start;gap:14px}
.toprow .row{margin-left:auto;flex-wrap:nowrap}
.back{display:inline-flex;align-items:center;gap:6px;border:0;background:rgba(255,255,255,.05);color:#A7B0C0;border-radius:10px;padding:8px 12px 8px 8px;font-size:14px;font-weight:500}
.back svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2}
.back:hover{color:#EEF2F8;background:rgba(255,255,255,.09)}
h1{font-size:22px;font-weight:600;letter-spacing:-.4px;white-space:nowrap}
.sub{margin:4px 0 0 2px;font-size:12px;color:#6E788A}
.toprow .mrow{order:0;flex-basis:auto;margin:0}
.mrow{margin:0;padding-left:14px;border-left:1px solid rgba(255,255,255,.08);gap:10px;flex-wrap:nowrap}
.mrow .mlbl{display:none}
.mrow select{background:rgba(255,255,255,.04);color:#EEF2F8;border:1px solid rgba(255,255,255,.08);border-radius:12px;padding:7px 12px;font-size:15px;font-weight:600}
.covl,.covl.main,.covl.partial,.covl.none{font-weight:500;font-size:13px;padding:4px 10px}
.covl.main{background:rgba(47,191,155,.12);color:#2FBF9B}.covl.partial{background:rgba(242,181,68,.12);color:#F2B544}.covl.none{background:rgba(240,86,79,.12);color:#F0564F}
.modes{background:rgba(255,255,255,.05)}
.modes button{font-weight:500;color:#A7B0C0}
.modes button[aria-pressed=true]{background:rgba(255,255,255,.1);color:#EEF2F8}
.close{background:rgba(255,255,255,.05);color:#A7B0C0}
.gl{background:rgba(255,255,255,.08);color:#A7B0C0}
.lay{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:10px;align-items:start;padding-bottom:12px}
@media(max-width:1240px){.lay{grid-template-columns:minmax(0,1fr) 310px}.xhead,.ev.xw{grid-template-columns:72px 42px 24px minmax(0,1fr) 28px 68px 62px 68px;gap:6px}}
.lcol{display:flex;flex-direction:column;gap:10px;min-width:0}
.hero,.bd,.light,.sd{background:rgba(12,16,24,.82);border:1px solid rgba(255,255,255,.07);border-radius:16px;box-shadow:none;color:#EEF2F8}
.hero{margin:0;padding:20px 22px;grid-template-columns:auto minmax(0,1fr);gap:28px}
.light{margin:0}
.light .dot svg{width:28px;height:28px}
.ring,.ring svg{width:104px;height:104px}
.ring b{font-size:32px;font-weight:500}.ring small{font-size:9px;bottom:24px;color:#6E788A}
.gtxt .glv{font-size:12px;color:#6E788A;font-weight:500}
.gtxt .nm{font-size:22px;font-weight:600;margin:2px 0 4px}
.gtxt .cd{font-size:13px;color:#A7B0C0}
.gtxt .cd .cdn{display:block;font-size:28px;font-weight:300;letter-spacing:-.5px;color:#EEF2F8;margin-top:2px}
.why2 summary{color:#4F8CFF;font-weight:500}
.tldays{font-size:12px;font-weight:500;color:#6E788A}
.tl svg{height:64px}
.tlnote{color:#6E788A}.tlnote b{color:#2FBF9B;font-weight:500}
.bd{overflow:hidden}
.tabs{margin:0;padding:0 14px;height:48px;border-bottom:1px solid rgba(255,255,255,.07);align-items:stretch}
.tab{font-weight:500;color:#6E788A;padding:0 10px;display:flex;align-items:center}
.tab[aria-selected=true]{color:#EEF2F8}
.tab[aria-selected=true]::after{left:6px;right:6px;height:2px;background:#4F8CFF}
main{padding:0}
.card{background:transparent;border-radius:0;padding:16px 18px;box-shadow:none;color-scheme:dark}
.card+.card{margin-top:0;border-top:1px solid rgba(255,255,255,.07)}
h2{font-size:16px;font-weight:600}
.chip{font-weight:500}
.chip.hi{background:rgba(240,86,79,.12);color:#F0564F}.chip.md{background:rgba(242,181,68,.12);color:#F2B544}.chip.lo{background:rgba(255,255,255,.05);color:#A7B0C0}
.chip.ok{background:transparent;color:#2FBF9B;padding:0;margin:0}.chip.inst{background:rgba(79,140,255,.12);color:#8FB3FF}.chip.perm{background:rgba(242,181,68,.12);color:#F2B544}.chip.cur{background:transparent;color:#A7B0C0}
.btn{background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.08);color:#EEF2F8;font-weight:500}
.btn.pri{background:linear-gradient(180deg,#5B95FF,#3D74E6);border-color:transparent;box-shadow:0 8px 24px rgba(79,140,255,.25);color:#fff;font-weight:600}
.btn.ghost{background:rgba(255,255,255,.05)}
a{color:#4F8CFF;font-weight:500}
.nban.red{background:rgba(240,86,79,.12);color:#FFB4B0}.nban.amber{background:rgba(242,181,68,.1);color:#F2C46B}.nban.grey{background:rgba(255,255,255,.04)}
.light .rule,.light .part{background:rgba(255,255,255,.04);color:#A7B0C0}
.light .say{font-weight:600}
.filter{color:#A7B0C0}
.xhead,.ev.xw{display:grid;grid-template-columns:86px 46px 26px minmax(0,1fr) 32px 86px 76px 84px;gap:8px;align-items:center}
.ev.xw{align-items:start}.ev.xw .sig{margin-top:6px}.ev.xw .num{padding-top:2px}.ev.xw .cur-pill{margin-top:3px}.ev.xw .bell-btn{margin-top:1px}
.xhead{font-size:12px;color:#6E788A;border-bottom:1px solid rgba(255,255,255,.07);padding:6px 0 8px;margin-top:6px}
.xhead span:nth-child(n+6){text-align:right}
.xhead span:nth-child(5){text-align:center}
.xday{font-size:12px;color:#6E788A;letter-spacing:.04em;text-transform:uppercase;padding:14px 0 6px}
.ev.xw{border-top:0;border-bottom:1px solid rgba(255,255,255,.07);border-radius:0;padding:12px 0;min-height:58px}
.ev.xw:hover{background:rgba(255,255,255,.025)}
.ev.xw .bar{display:none}
.ev.xw.next,.ev.xw.sel{background:linear-gradient(90deg,rgba(79,140,255,.12),transparent 70%);box-shadow:inset 2px 0 0 #4F8CFF;padding-left:12px;margin-left:-12px}
.xt b{display:block;font-size:15px;font-weight:500}.xt small{font-size:12px;color:#6E788A}.xt small.soon{color:#F2B544}
.sig{display:flex;gap:2px;align-items:flex-end;height:16px}.sig i{width:4px;border-radius:1px;background:rgba(255,255,255,.12)}.sig i:nth-child(1){height:6px}.sig i:nth-child(2){height:11px}.sig i:nth-child(3){height:16px}
.sig.hi i{background:#F0564F}.sig.md i:nth-child(-n+2){background:#F2B544}.sig.lo i:nth-child(1){background:#8892A3}
.xn .t{font-size:15px;font-weight:500}.xn .xm{font-size:12px;color:#6E788A;margin-top:3px}.xn .xm .chip.ok{font-size:12px}
.num{text-align:right;font-size:15px}.num.mut{color:#6E788A}.num small{display:block;font-size:11px;color:#A7B0C0}
.ev.xw .det{grid-column:3/-1}
.det{background:rgba(255,255,255,.025);border:1px solid rgba(255,255,255,.06)}
.cases{grid-template-columns:repeat(3,minmax(0,1fr))}
.cases div,.mv div,.happened,.sum,.spk,.plan input[type=text]{background:rgba(255,255,255,.03);box-shadow:inset 0 0 0 1px rgba(255,255,255,.07);color:#EEF2F8}
.cases div.on,.mv div.sel{box-shadow:inset 0 0 0 1.5px #4F8CFF}
.cases div:first-child b{color:#F0564F}.cases div:last-child b{color:#2FBF9B}
.plan label.opt{background:transparent;box-shadow:inset 0 0 0 1px rgba(255,255,255,.08);color:#A7B0C0;font-weight:500;font-size:14px}
.plan label.opt:has(input:checked){box-shadow:inset 0 0 0 1px rgba(79,140,255,.6);background:rgba(79,140,255,.08);color:#EEF2F8}
.saved{color:#2FBF9B}
.why{background:rgba(255,255,255,.03)}.why.dn{background:rgba(240,86,79,.08)}.why.up{background:rgba(47,191,155,.08)}.why.wait{background:rgba(79,140,255,.08)}
.wi{background:rgba(255,255,255,.06)}
.spk .sl{color:#A7B0C0}
.fchip{background:rgba(255,255,255,.04);color:#A7B0C0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.08);font-weight:500}
.fchip[aria-pressed=true]{background:rgba(79,140,255,.14);color:#EEF2F8;box-shadow:inset 0 0 0 1px rgba(79,140,255,.35)}
.filters,.rdr,.more li,.gls div,.kpis div,.verdict,.tags i{background:rgba(255,255,255,.03)}
.filters .fchip{background:rgba(255,255,255,.04)}
.nsearch input,.form select,.fcrow input{background:rgba(255,255,255,.04);color:#EEF2F8;border-color:rgba(255,255,255,.08)}
.badge.off{background:rgba(47,191,155,.12);color:#2FBF9B}
.rx.dn{background:rgba(240,86,79,.12);color:#F0564F}.rx.up{background:rgba(47,191,155,.12);color:#2FBF9B}
.tags i.sx.hot{background:rgba(240,86,79,.12);color:#F0564F}.tags i.sx.cool,.tags i.cl{background:rgba(79,140,255,.12);color:#8FB3FF}.tags i.sx.inline{background:rgba(47,191,155,.12);color:#2FBF9B}
.sev .pause{background:rgba(240,86,79,.12);color:#FFB4B0}
.side{display:flex;flex-direction:column;gap:10px;position:sticky;top:10px}
.sd{padding:18px}
.sd h3{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:12px;font-weight:500;color:#6E788A;letter-spacing:.06em;text-transform:uppercase}
.sd-ai{width:20px;height:20px;border-radius:6px;display:grid;place-items:center;background:linear-gradient(135deg,#4F8CFF,#8B5CF6);font-size:11px;color:#fff;font-weight:700;letter-spacing:0}
.sd-for{margin:0 0 4px;font-size:12px;color:#A7B0C0}
.sd-big{margin:0 0 10px;font-size:17px;font-weight:500;line-height:1.4}
.sd .spk{height:96px;margin:6px 0}
.sd-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px}
.sd-stats div{padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.03)}.sd-stats small{display:block;color:#6E788A;font-size:11px;line-height:1.3}.sd-stats b{font-size:17px;font-weight:500}
.sd.plan{display:flex;flex-direction:column;gap:6px}
.sd-save{margin-top:6px;height:42px}
.sd-cov{display:flex;flex-direction:column;gap:7px;font-size:13px;color:#A7B0C0}.sd-cov div{display:flex;justify-content:space-between;gap:8px}.sd-cov .ok{color:#2FBF9B}.sd-cov .no{color:#F2B544}
.hint{color:#6E788A}.meta{color:#A7B0C0}
}
.toast{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);background:#0b2a24;color:#fff;border-radius:12px;padding:10px 14px;font-size:14px;z-index:6;max-width:92vw;box-shadow:0 8px 24px rgba(0,0,0,.3)}
`;
  const XCSS = `
.evx-ws{position:relative}
.evx-ws[hidden]{display:none!important}
.evx-ws i{position:absolute;top:7px;right:9px;width:9px;height:9px;border-radius:50%;background:#9aa6a2;box-shadow:0 0 0 2px var(--bg-1,#0b0f14)}
.evx-ws .evx-t{font-size:11px;font-weight:700;line-height:1;color:var(--tx-1,#fff)}
.evx-ws.calm i{background:#2bb673}.evx-ws.sched i{background:#4a7fd6}.evx-ws.elev i,.evx-ws.react i{background:#f5b63a}.evx-ws.win i{background:#f23645}
.evx-bstab{display:none}
.evx-bstab i{width:8px;height:8px;border-radius:50%;background:#9aa6a2;flex:none}
.evx-bstab.calm i{background:#2bb673}.evx-bstab.sched i{background:#4a7fd6}.evx-bstab.elev i,.evx-bstab.react i{background:#f5b63a}.evx-bstab.win i{background:#f23645}
@media(max-width:700px){.evx-bstab{display:inline-flex;align-items:center;gap:6px;margin-left:auto}.evx-bstab[hidden]{display:none!important}}
#evx{position:fixed;inset:0;z-index:9500;overflow:auto;background:#05443a;color:#fff;font:15px/1.5 Geist,Inter,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
#evx[hidden]{display:none}
@media(min-width:1000px){#evx{background:radial-gradient(1200px 600px at 60% -10%,#121a2b 0%,#06080D 55%) fixed,#06080D;color:#EEF2F8;font-size:14px;font-feature-settings:'tnum' 1}}
.ot-events .evx-tick{display:flex;gap:8px;align-items:flex-start;margin-top:6px;font-weight:600}
.ot-events .evx-tick input{width:18px;height:18px;flex:none;margin-top:1px}
.ot-events .evx-more{border:0;background:none;padding:0;color:inherit;text-decoration:underline;font-weight:700;cursor:pointer;font-size:inherit}
#evxOracle:empty{display:none}
#evxOracle{margin:8px;border-left:3px solid #f5b63a;padding:8px 10px;background:rgba(245,182,58,.12);border-radius:0 10px 10px 0;font-size:13px;line-height:1.4}
#evxOracle b{font-weight:800}
`;
  function scope(css, pre) {
    return css.replace(/(^|[{}])\s*([^{}@]+)\{/g, (m, c, sel) => `${c}${sel.split(',').map(s => s.trim()).map(s => s === ':root' ? pre : `${pre} ${s}`).join(',')}{`);
  }

  /* ── small helpers ── */
  const LS = {mode: 'protrader.news.mode.v1', policy: 'protrader.news.policy.v1', plans: 'protrader.news.plans.v1', log: 'protrader.news.log.v1', intro: 'protrader.news.intro.v1', alerts: 'protrader.news.alerts.v1'};
  const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const MINUS = '−';
  const fD = new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short'});
  const fH = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit', hour12: false});
  const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'your time zone'; } catch (_) { return 'your time zone'; } })();
  const hhmm = t => fH.format(new Date(t * 1000));
  const dayOf = t => fD.format(new Date(t * 1000));
  const fmt = t => `${dayOf(t)}, ${hhmm(t)}`;
  const dayKey = t => new Date(t * 1000).toDateString();
  const hm = s => { const m = Math.max(0, Math.round(s / 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : ''); };
  const cap = t => t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  const sgn = (v, dp, u) => (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toFixed(dp) + (u || '');
  const IMP = {hi: 'High', md: 'Medium', lo: 'Low'};
  const BIG = {hi: 'Big news', md: 'Medium news', lo: 'Small news'};
  const DEF = {before: 30, after: 15, thr: 'hi', action: 'warn', evMax: 1};
  const ACTIONS = [['out', 'Stay out until the pause ends'], ['after', 'Trade only after the first 15-minute candle closes'], ['half', 'Trade at half size'], ['close', 'Close or protect my open trade before']];
  const AREA = {
    USD: {area: 'US', ccy: 'dollar', bank: 'The Fed'},
    EUR: {area: 'euro-area', ccy: 'euro', bank: 'The ECB'},
    GBP: {area: 'UK', ccy: 'pound', bank: 'The Bank of England'},
    JPY: {area: 'Japan', ccy: 'yen', bank: 'The Bank of Japan'},
    AUD: {area: 'Australia', ccy: 'Australian dollar', bank: 'The RBA'},
    CAD: {area: 'Canada', ccy: 'Canadian dollar', bank: 'The Bank of Canada'},
    CHF: {area: 'Switzerland', ccy: 'Swiss franc', bank: 'The SNB'},
    NZD: {area: 'New Zealand', ccy: 'New Zealand dollar', bank: 'The RBNZ'},
    CNY: {area: 'China', ccy: 'yuan', bank: 'The PBOC'},
  };
  const ALL_CURS = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD', 'CNY'];

  const D = {on: false, status: null, cov: {}, needNames: {}, events: [], usual: {}, normal: {}, items: [], prefs: {policy: Object.assign({}, DEF), plans: {}, log: []}, alerts: lsGet(LS.alerts, {}), alertFired: {}, at: 0};
  const ST = {mode: lsGet(LS.mode, 'simple'), tab: 'events', mkt: null, open: null, nOpen: null, nMore: null, nf: {mine: true, big: false, small: false},
    pf: {scope: 'mkt', topics: [], imp: [], src: [], q: '', sort: 'new'},
    ef: {scope: 'mkt', range: 'week', curs: [], imp: []},
    hiOnly: false, intro: !lsGet(LS.intro, false), ticked: false, tickKey: ''};
  const now = () => (EVX._now != null ? EVX._now : Date.now() / 1000);
  const pol = () => Object.assign({}, DEF, D.prefs.policy || {});
  const curMkt = () => ST.mkt || (typeof S !== 'undefined' && S && S.sym) || 'frxEURUSD';
  const cov = m => D.cov[m] || null;
  const label = m => (cov(m) && cov(m).label) || m;
  const rel = m => { const c = cov(m); return c && c.need && c.need.length ? D.events.filter(e => c.need.includes(e.cur)) : []; };
  const highEnough = e => pol().thr === 'md' ? e.imp !== 'lo' : e.imp === 'hi';
  const short = e => e.short || e.title;
  const hourUTC = t => new Date(t * 1000).getUTCHours();
  const normalOf = (m, t) => { const x = D.normal[`${m}|${hourUTC(t)}`]; return x && x.value > 0 ? x.value : null; };
  const usualOf = (e, m) => { const u = (D.usual[e.series] || {})[m]; return u || {median: null, n: 0}; };
  const known = e => e && e.actual != null && e.forecast != null;
  function val(e, x) {
    if (x == null) return '—';
    if (e.unit === '%') return (+x).toFixed(1) + '%';
    if (e.unit === 'k') {
      const signed = e.series === 'us-jobs' || /change|payroll/i.test(e.title || '');
      return (x > 0 && signed ? '+' : x < 0 ? MINUS : '') + Math.abs(Math.round(x)) + 'k';
    }
    if (e.unit === 'm') return (+x).toFixed(2) + 'm';
    if (e.unit === 'B') return (+x).toFixed(1) + 'B';
    return String(x);
  }
  function diffTxt(e) { const d = e.actual - e.forecast; return e.unit === '%' ? sgn(d, 1, ' pts') : e.unit === 'k' ? sgn(d, 0, 'k') : sgn(d, 2, ''); }
  function band(e) {
    if (!known(e)) return null;
    const d = e.actual - e.forecast, tol = e.unit === '%' ? 0.05 : e.unit === 'k' ? 0.5 : 1e-9;
    return d > tol ? 'hot' : d < -tol ? 'cool' : 'inline';
  }
  const bandWord = b => ({hot: 'higher than expected', cool: 'lower than expected', inline: 'as expected'}[b]);
  const isInvertedEv = e => !!(e && /unemploy|jobless|claimant|claims/i.test((e.title || '') + ' ' + (e.short || '')));
  function actualPolarity(e) {
    const b = band(e);
    if (!b) return null;
    if (b === 'inline') return 'inline';
    const inv = isInvertedEv(e);
    return (b === 'hot') !== inv ? 'better' : 'worse';
  }
  function revHtml(e) {
    if (e.prev == null) return '—';
    let s = val(e, e.prev);
    if (e.prev_orig != null && e.prev_orig !== e.prev) {
      const inv = isInvertedEv(e);
      const better = (e.prev > e.prev_orig) !== inv;
      s += `<span class="rev-tri ${better ? 'up' : 'dn'}" title="Revised from ${esc(val(e, e.prev_orig))} to ${esc(val(e, e.prev))}">◄</span>`;
    }
    return s;
  }
  function pairImpactChip(e, m) {
    const pol2 = actualPolarity(e);
    if (!pol2 || pol2 === 'inline') return '';
    const d = isIndex(m) ? -1 : effect(m, e.cur);
    if (!d) return '';
    const mktUp = (pol2 === 'better' ? 1 : -1) * d > 0;
    return `<span class="mkt-dir ${mktUp ? 'up' : 'dn'}" title="Typical directional impulse for ${esc(label(m))}">${esc(label(m))} ${mktUp ? '▲' : '▼'}</span>`;
  }
  function usualEffectLine(e, m) {
    const inv = isInvertedEv(e), cur = e.cur || '';
    const ccyRule = inv ? `Actual less than Forecast is good for ${cur}` : `Actual greater than Forecast is good for ${cur}`;
    const d = isIndex(m) ? -1 : effect(m, cur);
    if (!d) return `${ccyRule}.`;
    const mktTxt = d < 0 ? `typically downward pressure on ${label(m)}` : `typically upward support for ${label(m)}`;
    return `${ccyRule} — ${mktTxt}.`;
  }
  function playAlertChime() {
    if (typeof window !== 'undefined' && window.ALERT_ENGINE && typeof window.ALERT_ENGINE.playTone === 'function') {
      return window.ALERT_ENGINE.playTone('news');
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC(), o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(1046.5, ctx.currentTime);
      o.frequency.exponentialRampToValueAtTime(1568.0, ctx.currentTime + 0.14);
      g.gain.setValueAtTime(0.28, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.38);
      o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.4);
    } catch (_) {}
  }
  function isEventArmed(e) {
    if (!e || !e.id) return false;
    if (D.alerts && D.alerts[e.id]) return true;
    const ae = typeof window !== 'undefined' ? window.ALERT_ENGINE : null;
    const hiAuto = ae && typeof ae.config === 'function' ? !!ae.config().news.highImpactAuto : true;
    return hiAuto && e.imp === 'hi';
  }
  function newsPreMin() {
    const ae = typeof window !== 'undefined' ? window.ALERT_ENGINE : null;
    return ae && typeof ae.config === 'function' ? Number(ae.config().news.preReleaseMin || 0) : 5;
  }
  function fireEventAlert(eOrMsg, kind) {
    if (typeof eOrMsg === 'string') {
      toast(eOrMsg);
      playAlertChime();
      return;
    }
    const e = eOrMsg;
    const ccy = String(e.cur || e.currency || 'NEWS').toUpperCase();
    const ae = typeof window !== 'undefined' ? window.ALERT_ENGINE : null;
    const preMin = newsPreMin();
    let title = `${ccy} News Released · ${e.title}`;
    let body = 'Release time reached';
    if (kind === 'pre') {
      title = `${ccy} Release in ${preMin || 5}m · ${e.title}`;
      body = (IMP[e.imp] || 'Scheduled') + ' impact' + (e.forecast != null ? ` · Forecast ${val(e, e.forecast)}` : '');
    } else if (kind === 'actual') {
      const pol2 = actualPolarity(e);
      const tagTxt = pol2 === 'better' ? 'Beat' : pol2 === 'worse' ? 'Miss' : 'Actual';
      title = `${ccy} ${tagTxt}: ${val(e, e.actual)} · ${e.title}`;
      body = `Actual ${val(e, e.actual)}` + (e.forecast != null ? ` vs ${val(e, e.forecast)} forecast` : '') + (e.prev != null ? ` · Prev ${val(e, e.prev)}` : '');
    } else {
      const parts = ['Exact release time reached'];
      if (e.forecast != null) parts.push(`Forecast ${val(e, e.forecast)}`);
      if (e.prev != null) parts.push(`Prev ${val(e, e.prev)}`);
      body = parts.join(' · ');
    }
    if (ae && typeof ae.fire === 'function') {
      ae.fire({
        category: 'news',
        id: e.id,
        tag: `news:${e.id}:${kind}`,
        title,
        body,
        eventId: e.id,
        url: `/app?open=events&ev=${encodeURIComponent(e.id)}`,
        renotify: kind === 'actual',
      });
      return;
    }
    toast(`🔔 ${title} — ${body}`);
    playAlertChime();
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(title, { body, tag: `news:${e.id}:${kind}` });
      }
    } catch (_) {}
  }
  function checkEventAlerts() {
    if (!D.events || !D.events.length) return;
    const t = now();
    const preMin = newsPreMin();
    const ae = typeof window !== 'undefined' ? window.ALERT_ENGINE : null;
    const hasFired = k => !!D.alertFired[k] || !!(ae && typeof ae.hasFired === 'function' && ae.hasFired('news:' + k));
    D.events.forEach(e => {
      if (!isEventArmed(e)) return;
      const diff = e.t - t;
      // Pre-release warning (5m or 15m before)
      if (preMin > 0 && diff > 15 && diff <= preMin * 60 && !hasFired(e.id + ':pre')) {
        D.alertFired[e.id + ':pre'] = true;
        fireEventAlert(e, 'pre');
      }
      // Exact release timestamp alert (fires right at e.t even before actual number prints)
      if (t >= e.t && t - e.t <= 120 && !hasFired(e.id + ':release')) {
        D.alertFired[e.id + ':release'] = true;
        fireEventAlert(e, 'release');
      }
      // Instant actual number drop
      const actWin = (D.alerts && D.alerts[e.id]) ? 21600 : 3600;
      if (t >= e.t && t - e.t <= actWin && e.actual != null && !hasFired(e.id + ':actual')) {
        D.alertFired[e.id + ':actual'] = true;
        fireEventAlert(e, 'actual');
      }
    });
  }
  let _releaseTimers = [];
  function scheduleReleaseTimers() {
    while (_releaseTimers.length) clearTimeout(_releaseTimers.pop());
    if (!D.on || !D.events || !D.events.length) return;
    const msNow = Date.now();
    const preMin = newsPreMin();
    D.events.forEach(e => {
      if (!isEventArmed(e)) return;
      const relMs = e.t * 1000;
      const delay = relMs - msNow;
      if (delay >= -2000 && delay <= 7200000) {
        const tId = setTimeout(() => {
          checkEventAlerts();
          [3000, 9000, 20000].forEach(d => {
            const pId = setTimeout(() => { if (D.on) checkPulse(); }, d);
            _releaseTimers.push(pId);
          });
        }, Math.max(0, delay));
        _releaseTimers.push(tId);
      }
      if (preMin > 0) {
        const preDelay = (relMs - preMin * 60 * 1000) - msNow;
        if (preDelay >= 0 && preDelay <= 7200000) {
          _releaseTimers.push(setTimeout(() => checkEventAlerts(), preDelay));
        }
      }
    });
  }
  function liveClockText() {
    try { return new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false}).format(new Date()); }
    catch (_) { return hhmm(now()); }
  }
  function renderSessionsCard() {
    const h = new Date().getUTCHours();
    const sessions = [
      {name: 'Sydney', tz: 'Australia/Sydney', open: h >= 22 || h < 7},
      {name: 'Tokyo', tz: 'Asia/Tokyo', open: h >= 0 && h < 9},
      {name: 'London', tz: 'Europe/London', open: h >= 8 && h < 17},
      {name: 'New York', tz: 'America/New_York', open: h >= 13 && h < 22},
    ];
    const fmtTz = tz => { try { return new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz}).format(new Date()); } catch (_) { return ''; } };
    return `<div class="sd"><h3>Market sessions (live)</h3><div class="sess-grid">${sessions.map(s => `<div class="sess-item ${s.open ? 'open' : ''}"><span><i class="sess-dot"></i><b>${s.name}</b></span><span class="meta">${esc(fmtTz(s.tz))}${s.open ? ' · Open' : ''}</span></div>`).join('')}</div></div>`;
  }
  function toast(t) { const r = root(); const host = (r && !r.hidden ? r : document.body); host.querySelectorAll(':scope > .toast').forEach(x => x.remove()); const el = document.createElement('div'); el.className = 'toast'; el.textContent = t; host.appendChild(el); setTimeout(() => el.remove(), 3800); }

  /* ── data ── */
  async function getJSON(url, opts) {
    const r = await fetch(url, Object.assign({credentials: 'same-origin', headers: {'Content-Type': 'application/json'}}, opts || {}));
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }
  async function load(full) {
    try {
      if (full || !D.status) {
        D.status = await getJSON('/api/events/status');
        D.on = !!(D.status && D.status.enabled);
        EVX.on = D.on;
        if (!D.on) { chip(); return; }
        const c = await getJSON('/api/events/coverage');
        D.cov = c.markets || {}; D.needNames = c.needNames || {};
        if (D.status.signedIn) {
          try { const p = await getJSON('/api/events/prefs'); D.prefs = {policy: Object.assign({}, DEF, p.policy), plans: p.plans || {}, log: p.log || []}; } catch (_) {}
        } else D.prefs = {policy: Object.assign({}, DEF, lsGet(LS.policy, {})), plans: lsGet(LS.plans, {}), log: lsGet(LS.log, [])};
      }
      if (!D.on) return;
      const t = Math.floor(now());
      const prevIds = new Set((D.items || []).map(x => x.id));
      const prevEvMap = {};
      (D.events || []).forEach(e => { prevEvMap[e.id] = {actual: e.actual, forecast: e.forecast, prev: e.prev}; });
      const hadItems = D.at > 0;
      const [cal, feed] = await Promise.all([getJSON(`/api/events/calendar?start=${t - 21 * 86400}&end=${t + 35 * 86400}`), getJSON(`/api/news/feed?since=${t - 21 * 86400}`)]);
      D.events = (cal.events || []).filter(e => e && e.cur && e.t); D.usual = cal.usual || {}; D.normal = cal.normal || {};
      D.items = feed.items || []; D.health = feed.health || {}; D.at = Date.now();
      if (feed.rev) D.rev = feed.rev;
      if (hadItems) {
        const fresh = D.items.filter(x => !prevIds.has(x.id));
        const changedEvs = [];
        let releasedActualEv = null;
        D.events.forEach(e => {
          const old = prevEvMap[e.id];
          if (!old || old.actual !== e.actual || old.forecast !== e.forecast || old.prev !== e.prev) {
            D.freshEvs = D.freshEvs || {};
            D.freshEvs[e.id] = Date.now();
            changedEvs.push(e);
            if ((!old || old.actual == null) && e.actual != null) releasedActualEv = e;
          }
        });
        const r = root();
        if (fresh.length) {
          D.freshIds = D.freshIds || {};
          fresh.forEach(x => { D.freshIds[x.id] = Date.now(); });
          if (r && !r.hidden) toast(`${fresh.length} new news release${fresh.length > 1 ? 's' : ''} loaded automatically`);
        } else if (releasedActualEv && r && !r.hidden) {
          toast(`${short(releasedActualEv)} actual released: ${val(releasedActualEv, releasedActualEv.actual)}`);
        } else if (changedEvs.length && r && !r.hidden) {
          toast(`Calendar updated automatically (${changedEvs.length} event${changedEvs.length > 1 ? 's' : ''})`);
        }
      }
    } catch (_) { /* keep what we had; the page says when data is old */ }
    checkEventAlerts();
    scheduleReleaseTimers();
    refreshAll();
  }
  async function checkPulse() {
    if (!D.on || document.hidden) return;
    try {
      const p = await getJSON('/api/events/pulse');
      D.nearRelease = !!(p && p.near_release);
      if (p && p.rev && p.rev !== D.rev) {
        D.rev = p.rev;
        await load(false);
      } else {
        document.querySelectorAll('#evx [data-k="liveAge"]').forEach(lp => {
          if (D.at) lp.textContent = liveStatusText();
        });
      }
    } catch (_) {}
  }
  function liveStatusText() {
    if (!D.at) return 'Connecting…';
    const sec = Math.max(0, Math.floor((Date.now() - D.at) / 1000));
    if (sec < 15) return 'Auto-updating · Just updated';
    if (sec < 60) return `Auto-updating · Updated ${sec}s ago`;
    return `Auto-updating · Updated ${Math.floor(sec / 60)}m ago`;
  }

  /* ── the event-risk label for a market ── */
  function riskLabel(m, t) {
    const c = cov(m);
    if (!c || c.status === 'na') return {cls: 'na', name: 'Not affected', text: `${label(m)} is not moved by economic news.`};
    if (c.status === 'none') return {cls: 'none', name: 'Not covered yet', text: c.text};
    const P = pol(), ev = rel(m).filter(highEnough);
    const inWin = ev.find(e => t >= e.t - P.before * 60 && t <= e.t + P.after * 60);
    if (inWin) return {cls: 'win', name: 'Inside your pause', ev: inWin, partial: c.status === 'partial'};
    const just = ev.find(e => t > e.t + P.after * 60 && t <= e.t + 3600);
    if (just) return {cls: 'react', name: 'Reacting', ev: just, partial: c.status === 'partial'};
    const next24 = ev.filter(e => e.t > t && e.t - t <= 86400).sort((a, b) => a.t - b.t);
    if (next24.length && (next24.some(e => e.kind === 'cb') || next24.length >= 2)) return {cls: 'elev', name: 'Busy news day', ev: next24[0], partial: c.status === 'partial'};
    if (next24.length) return {cls: 'sched', name: 'Scheduled', ev: next24[0], partial: c.status === 'partial'};
    return {cls: 'calm', name: 'Calm', partial: c.status === 'partial'};
  }
  function riskScore(m, t) {
    const r = riskLabel(m, t), ev = r.ev, out = {r, score: null, parts: []};
    if (r.cls === 'na' || r.cls === 'none') return out;
    out.parts.push([r.name, {calm: 10, sched: 25, elev: 45, react: 65, win: 80}[r.cls]]);
    if (ev && ev.t > t && r.cls !== 'win') out.parts.push([`${hm(ev.t - t)} to go`, Math.round(15 * Math.max(0, 1 - (ev.t - t) / 86400))]);
    if (ev) { const u = usualOf(ev, m), n = normalOf(m, ev.t); if (u.median != null && n) out.parts.push([`usual move ${u.median.toFixed(2)}% vs ${n.toFixed(2)}% normally`, Math.min(20, Math.round(5 * Math.max(0, u.median / n - 1)))]); }
    out.score = Math.min(100, out.parts.reduce((a, x) => a + x[1], 0));
    return out;
  }
  function quietWindow(m, t) {
    const P = pol(), w = rel(m).filter(highEnough).map(e => [e.t - P.before * 60, e.t + P.after * 60]).sort((a, b) => a[0] - b[0]);
    let start = t;
    for (const [a, b] of w) { if (b < start) continue; if (a - start >= 7200) return [start, a]; start = Math.max(start, b); }
    return [start, null];
  }
  const pauseTxt = e => { const P = pol(); return `No new trades ${hhmm(e.t - P.before * 60)}–${hhmm(e.t + P.after * 60)}`; };

  /* ── what news usually means for a market (PROTrader's own wording, never from an article) ── */
  function effect(m, cur) {   // +1: a stronger `cur` usually lifts m; -1: weighs on it; 0: not direct
    const fx = /^frx([A-Z]{3})([A-Z]{3})$/.exec(m);
    if (fx) { if (['XAU', 'XAG', 'XPT', 'XPD'].includes(fx[1])) return cur === 'USD' ? -1 : 0; return fx[1] === cur ? 1 : fx[2] === cur ? -1 : 0; }
    if (m === 'WLD' + cur) return 1;
    if (m === 'WLDXAU' || /^cry/.test(m)) return cur === 'USD' ? -1 : 0;
    return 0;
  }
  const isIndex = m => /^(OTC_|frxNAS100|frxSPX500|frxUS30)/.test(m);
  function meansFor(item, m) {
    const c = cov(m), cur = (item.cur || [])[0];
    if (!c || !c.need || !c.need.includes(cur) || !AREA[cur]) return null;
    const A = AREA[cur], L = label(m), tp = (item.topics || [])[0];
    const lead = tp === 'infl' ? `Hotter ${A.area} inflation usually means higher ${A.area} interest rates for longer` :
      tp === 'jobs' ? `A stronger ${A.area} jobs report usually supports higher interest rates` :
      tp === 'growth' ? `Stronger ${A.area} growth or spending usually supports the ${A.ccy}` :
      tp === 'cb' || tp === 'rates' ? `${A.bank} sets ${A.area} interest rates: a tougher tone (higher rates) usually strengthens the ${A.ccy}` : null;
    if (!lead) return null;
    if (isIndex(m)) return `${lead}, which tends to weigh on shares such as ${L}. Softer numbers tend to do the opposite.`;
    const d = effect(m, cur);
    if (!d) return null;
    const metal = /^frxX(AU|AG|PT|PD)/.test(m);
    return `${lead}${metal ? `, which tends to weigh on ${L}` : `, so ${L} often ${d > 0 ? 'rises' : 'falls'}`}. Softer numbers tend to do the opposite.`;
  }

  /* ── Two-sided scenario trade projections ("What it means for XAU/USD" & all covered markets) ── */
  function scenarioProjections(item, m) {
    const c = cov(m);
    const cur = (item && item.cur && item.cur[0]) || (item && item.ev && item.ev.cur) || '';
    if (!cur || !AREA[cur]) return null;
    if (c && c.need && c.need.length && !c.need.includes(cur)) return null;
    const A = AREA[cur], L = label(m);
    const tp = (item && item.topics && item.topics[0]) || (item && item.ev && item.ev.kind) || '';
    const rawName = (item && item.ev && short(item.ev)) || (item && item.title) || `${A.area} ${tp || 'news'}`;
    const evName = rawName.length > 52 ? rawName.slice(0, 50) + '…' : rawName;
    const lowTitle = rawName.toLowerCase();
    const invertedLabor = /unemploy|jobless|claims/i.test(lowTitle);

    const metal = /^frxX(AU|AG|PT|PD)|^WLDXAU/.test(m);
    const idx = isIndex(m);
    const eff = idx ? -1 : effect(m, cur);
    if (!eff) return null;

    const moveStrongCcy = eff < 0
      ? { dir: 'dn', badge: '▼ Downward pressure', text: `${L} is likely to face downward pressure` }
      : { dir: 'up', badge: '▲ Likely to gain', text: `${L} is likely to gain` };
    const moveWeakCcy = eff < 0
      ? { dir: 'up', badge: '▲ Likely to gain', text: `${L} is likely to gain` }
      : { dir: 'dn', badge: '▼ Downward pressure', text: `${L} is likely to face downward pressure` };

    const ccyLabel = cur === 'USD' ? 'USD' : (cur === 'EUR' ? 'EUR' : (cur || A.ccy));
    let s1, s2;
    if (tp === 'infl' || /cpi|pce|ppi|inflation|hicp/i.test(lowTitle)) {
      s1 = {
        key: 'hot',
        condition: `If ${evName} comes in hotter than expected`,
        mechanism: `${ccyLabel} and yields likely rise`,
        impact: moveStrongCcy.text,
        dir: moveStrongCcy.dir,
        badge: moveStrongCcy.badge,
      };
      s2 = {
        key: 'cool',
        condition: `If ${evName} comes in cooler than expected`,
        mechanism: `${ccyLabel} and yields likely fall`,
        impact: moveWeakCcy.text,
        dir: moveWeakCcy.dir,
        badge: moveWeakCcy.badge,
      };
    } else if (tp === 'jobs' || /payroll|nfp|employment|unemploy|jobless|claims/i.test(lowTitle)) {
      if (invertedLabor) {
        s1 = {
          key: 'hot',
          condition: `If ${evName} comes in higher than expected`,
          mechanism: `Labor slack rises and ${ccyLabel} / yields likely fall`,
          impact: moveWeakCcy.text,
          dir: moveWeakCcy.dir,
          badge: moveWeakCcy.badge,
        };
        s2 = {
          key: 'cool',
          condition: `If ${evName} comes in lower than expected`,
          mechanism: `A tighter jobs market pushes ${ccyLabel} and yields higher`,
          impact: moveStrongCcy.text,
          dir: moveStrongCcy.dir,
          badge: moveStrongCcy.badge,
        };
      } else {
        s1 = {
          key: 'hot',
          condition: `If ${evName} comes in stronger than expected`,
          mechanism: `${ccyLabel} and yields likely rise on firmer rate expectations`,
          impact: moveStrongCcy.text,
          dir: moveStrongCcy.dir,
          badge: moveStrongCcy.badge,
        };
        s2 = {
          key: 'cool',
          condition: `If ${evName} comes in weaker than expected`,
          mechanism: `${ccyLabel} and yields likely fall on rate-cut expectations`,
          impact: moveWeakCcy.text,
          dir: moveWeakCcy.dir,
          badge: moveWeakCcy.badge,
        };
      }
    } else if (tp === 'cb' || tp === 'rates' || /fomc|fed|ecb|rate|powell|lagarde|minutes|monetary/i.test(lowTitle)) {
      s1 = {
        key: 'hot',
        condition: `If ${A.bank} is more hawkish (or holds rates higher)`,
        mechanism: `${ccyLabel} and real yields likely rise`,
        impact: moveStrongCcy.text,
        dir: moveStrongCcy.dir,
        badge: moveStrongCcy.badge,
      };
      s2 = {
        key: 'cool',
        condition: `If ${A.bank} is more dovish (or signals rate cuts)`,
        mechanism: `${ccyLabel} and real yields likely fall`,
        impact: moveWeakCcy.text,
        dir: moveWeakCcy.dir,
        badge: moveWeakCcy.badge,
      };
    } else if (tp === 'growth' || /gdp|retail|pmi|ism|sales|production|durable/i.test(lowTitle)) {
      s1 = {
        key: 'hot',
        condition: `If ${evName} beats expectations`,
        mechanism: `${ccyLabel} and yields likely rise on stronger growth`,
        impact: moveStrongCcy.text,
        dir: moveStrongCcy.dir,
        badge: moveStrongCcy.badge,
      };
      s2 = {
        key: 'cool',
        condition: `If ${evName} misses expectations`,
        mechanism: `${ccyLabel} and yields likely fall${metal ? ' (supporting safe-haven demand)' : ''}`,
        impact: moveWeakCcy.text,
        dir: moveWeakCcy.dir,
        badge: moveWeakCcy.badge,
      };
    } else {
      return null;
    }

    const activeBand = item && item.ev ? band(item.ev) : null;
    return {
      market: L,
      eventName: evName,
      triggered: activeBand === 'hot' || activeBand === 'cool' ? activeBand : null,
      scenarios: [s1, s2],
      disclaimer: 'Projections are probabilistic tendencies based on macro relationships, not guarantees or financial advice.',
    };
  }

  function renderScenarios(item, m) {
    const proj = scenarioProjections(item, m);
    if (!proj) return '';
    return `<div class="sc-box" data-scenarios="1">${proj.scenarios.map(s => {
      const hit = proj.triggered === s.key;
      return `<div class="sc-row ${hit ? 'is-hit' : ''}">
        <div class="sc-hd"><span class="sc-cond">${esc(s.condition)}:</span><span class="sc-dir ${s.dir}">${esc(s.badge)}${hit ? ' · Occurred' : ''}</span></div>
        <div>${esc(s.mechanism)}, so <b>${esc(s.impact)}</b>.</div>
      </div>`;
    }).join('')}<p class="sc-note">${esc(proj.disclaimer)}</p></div>`;
  }
  function plainOf(it) {
    const e = it.ev;
    if (!e) return null;
    const base = e.what || '';
    if (known(e)) return `${base} It came in at ${val(e, e.actual)}, ${bandWord(band(e))} (forecast ${val(e, e.forecast)}${e.prev != null ? `, previous ${val(e, e.prev)}` : ''}).`;
    if (e.actual != null) return `${base} It came in at ${val(e, e.actual)}. No forecast was entered, so there is no surprise to read.`;
    return null;
  }

  /* ── markup ── */
  function root() { return document.getElementById('evx'); }
  function ensureModalCss() {
    if (document.getElementById('evxModalCss')) return;
    const st = document.createElement('style');
    st.id = 'evxModalCss';
    st.textContent = scope(CSS, '#evx');
    document.head.appendChild(st);
  }
  function ensureRoot() {
    ensureModalCss();
    let r = root();
    if (r) return r;
    r = document.createElement('div');
    r.id = 'evx'; r.hidden = true; r.setAttribute('role', 'dialog'); r.setAttribute('aria-label', 'News and events');
    r.innerHTML = `<header class="top wrap"><div class="toprow"><button class="back" type="button" data-evxclose="1" aria-label="Back to the chart"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>Chart</button><h1>News and events</h1><div class="mrow" data-k="mrow"></div><div class="row"><div class="modes" data-k="modes" role="group" aria-label="View"></div><button class="close" type="button" data-evxclose="1" aria-label="Close news and events">✕</button></div></div>
      <p class="sub" data-k="sub"></p></header>
      <div class="lay wrap"><div class="lcol"><div data-k="hero"></div><section class="bd"><div class="tabs" role="tablist" data-k="tabs"></div><main data-k="board"></main></section></div><aside class="side" data-k="side" aria-label="What it means, your plan and coverage"></aside></div>`;
    document.body.appendChild(r);
    r.addEventListener('click', onClick);
    r.addEventListener('change', onChange);
    r.addEventListener('input', onInput);
    return r;
  }
  const q = k => root().querySelector(`[data-k="${k}"]`);
  const GLOSS = {
    forecast: ['Forecast', 'What economists expect the number to be. Prices usually already reflect it. PROTrader syncs market consensus forecasts automatically, and instructors can also override them.'],
    actual: ['Actual', 'The real number when it comes out.'],
    surprise: ['Surprise', 'How far the real number is from the forecast. Surprises move prices; numbers that match the forecast often don\'t.'],
    pause: ['News pause', 'The minutes before and after big news when your rule says: don\'t open new trades. Prices can jump suddenly then.'],
    impact: ['Impact', 'How much this kind of news usually moves prices: high, medium or low.'],
    rates: ['Interest rates', 'Set by central banks like the Fed and the ECB. Higher rates usually make a currency stronger and weigh on gold and shares.'],
    stop: ['Stop loss', 'The price where your trade closes by itself to limit a loss.'],
    quiet: ['Quiet time', 'A stretch of at least two hours with no big news for your market.'],
    move: ['Usual move', 'How far price usually moves in the 15 minutes after this news, measured by PROTrader after each release.'],
    official: ['Official', 'Published by the agency or central bank itself, such as the US Bureau of Labor Statistics or the Fed: the announcement, not someone\'s opinion of it.'],
    normal: ['Normal move', 'How far this market usually moves in 15 minutes at that hour when there is no news. "5× normal" means five times that.'],
    coverage: ['Coverage', 'Which news PROTrader watches for this market. "Partly covered" means some news that moves it is not included yet, so check those yourself.'],
  };
  const gl = k => `<button class="gl" data-gl="${k}" aria-label="What does ${GLOSS[k][0].toLowerCase()} mean?">?</button>`;
  const ICON = {go: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    wait: '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1.5" fill="#fff"/><rect x="14" y="5" width="4" height="14" rx="1.5" fill="#fff"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="#fff" stroke-width="2.6"/><path d="M12 7.5V12l3 2" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg>',
    wave: '<svg viewBox="0 0 24 24"><path d="M3 13c2.5-5 4.5-5 6 0s3.5 5 6 0 3.5-5 6 0" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg>',
    q: '<svg viewBox="0 0 24 24"><path d="M9.2 9a3 3 0 115 2.2c-1.2.8-2.2 1.4-2.2 3" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><circle cx="12" cy="18" r="1.5" fill="#fff"/></svg>'};

  function renderTop() {
    const m = curMkt(), c = cov(m);
    q('modes').innerHTML = [['simple', 'Simple'], ['pro', 'Pro']].map(([k, t]) => `<button data-mode="${k}" aria-pressed="${ST.mode === k}">${t}</button>`).join('');
    const age = D.at ? Math.round((Date.now() - D.at) / 60000) : null;
    q('sub').innerHTML = `${ST.mode === 'simple' ? 'Big news, what it means for your market, and what your rules say.' : 'Official calendar and news for the market on your chart.'} Times in ${esc(TZ)}.${age != null && age > 10 ? ` <b>Last updated ${age} min ago.</b>` : ''} Education, not advice to buy or sell.`;
    const opts = Object.values(D.cov).filter(x => x.status !== 'na').sort((a, b) => a.label.localeCompare(b.label));
    const ico = typeof pairIcon === 'function' && typeof PAIR_MAP !== 'undefined' && PAIR_MAP[m] ? pairIcon(PAIR_MAP[m]) : '';
    q('mrow').innerHTML = `${ico}<label><span class="mlbl">Market</span> <select data-k="msel" aria-label="Market">${(c && c.status === 'na' ? [c] : []).concat(opts).map(x => `<option value="${esc(x.market)}" ${x.market === m ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      ${c ? `<span class="covl ${c.status}">${{main: 'Main news covered', partial: 'Partly covered', none: 'Not covered yet', na: 'Not affected'}[c.status]}</span>${gl('coverage')}` : ''}`;
    const T = ST.mode === 'simple' ? [['events', 'This week'], ['news', 'News'], ['rules', 'My rules'], ['learn', 'Learn']]
      : [['events', 'Events'], ['news', 'News'], ['forecasts', 'Forecasts'], ['rules', 'Your rule'], ['data', 'Coverage and sources']];
    if (!T.some(x => x[0] === ST.tab)) ST.tab = 'events';
    q('tabs').innerHTML = T.map(([k, t]) => `<button class="tab" role="tab" data-tab="${k}" aria-selected="${ST.tab === k}">${t}</button>`).join('');
  }

  function renderLight() {
    const m = curMkt(), L = label(m), t = now(), r = riskLabel(m, t), e = r.ev, c = cov(m);
    const X = {
      na: ['green', 'go', `News doesn't affect ${L}`, 'Deriv generates it from random numbers, so economic news does not move it. No news pause applies.'],
      none: ['grey', 'q', `News for ${L} isn't covered yet`, `${c ? c.text : ''} Check the calendar yourself before big ${c ? c.missing.map(x => D.needNames[x] || x).join(' or ') : ''} releases.`],
      calm: [r.partial ? 'grey' : 'green', r.partial ? 'q' : 'go', r.partial ? 'No big covered news soon' : 'All clear: no big news', r.partial ? `No big ${c.covered.map(x => D.needNames[x] || x).join(' or ')} news for ${L} in the next 24 hours.` : `No high-impact news for ${L} in the next 24 hours. Trade your plan as usual.`],
      sched: ['blue', 'clock', `Big news later: ${e ? hhmm(e.t) : ''}`, e ? `${cap(short(e))} in ${hm(e.t - t)}${dayKey(e.t) !== dayKey(t) ? ` (${dayOf(e.t)})` : ''}. You can trade now, but make a plan for it.` : ''],
      elev: ['amber', 'clock', 'Busy news day: plan first', e ? `${cap(short(e))} at ${hhmm(e.t)}${dayKey(e.t) !== dayKey(t) ? ` (${dayOf(e.t)})` : ''}. Keep trades small and make a plan.` : ''],
      win: ['red', 'wait', 'Wait: big news now', e ? `${cap(short(e))} ${t < e.t ? 'in ' + hm(e.t - t) : hm(t - e.t) + ' ago'}. Prices can jump suddenly.` : ''],
      react: ['amber', 'wave', 'Prices are still settling', e ? `${cap(short(e))} came out ${hm(t - e.t)} ago. Wait for calmer candles before a new trade.` : ''],
    }[r.cls];
    const rule = e && highEnough(e) && ['sched', 'elev', 'win'].includes(r.cls) ? `<div class="rule"><b>Your rule:</b> ${pauseTxt(e)}${r.cls === 'win' ? '. You are inside it now.' : '.'} ${gl('pause')}</div>` : '';
    const part = r.partial && r.cls !== 'calm' ? `<div class="part">${esc(c.text)}</div>` : '';
    const btn = e && ['sched', 'elev', 'win'].includes(r.cls) ? `<button class="btn pri" data-openev="${e.id}">${D.prefs.plans[e.id] ? 'See my plan' : 'Make a plan for it'}</button>` : '';
    const qw = ['sched', 'elev', 'win', 'react'].includes(r.cls) ? quietWindow(m, t) : null;
    q('hero').innerHTML = `${ST.intro ? `<div class="steps3"><div><b>1. Pick your market</b>The one on your chart is chosen for you.</div><div><b>2. Check the light</b>Green: trade as usual. Red: wait.</div><div><b>3. Plan for big news</b>Decide before, not during. <a href="#" data-hideintro="1" style="color:var(--mint)">Got it</a></div></div>` : ''}
      <div class="light ${X[0]}"><span class="dot">${ICON[X[1]]}</span><div><div class="say">${esc(X[2])}</div><div class="sub2">${esc(X[3])}</div></div>${rule}${part}
      ${btn || qw ? `<div class="do">${btn}${qw ? `<span class="meta">Next quiet time: <b>${fmt(qw[0])}${qw[1] != null ? '–' + (dayKey(qw[1]) === dayKey(qw[0]) ? hhmm(qw[1]) : fmt(qw[1])) : ' onward'}</b> ${gl('quiet')}</span>` : ''}</div>` : ''}</div>`;
  }

  function renderHero() {
    const m = curMkt(), L = label(m), t = now(), Sx = riskScore(m, t), r = Sx.r;
    const col = {calm: '#5fd3a8', sched: '#8fb3ff', elev: '#f5b63a', react: '#ff8a93', win: '#f23645'}[r.cls] || 'rgba(255,255,255,.35)';
    const C = 2 * Math.PI * 36, dash = ((Sx.score || 0) / 100) * C;
    const ring = `<div class="ring"><svg viewBox="0 0 84 84"><circle cx="42" cy="42" r="36" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="8"/><circle cx="42" cy="42" r="36" fill="none" stroke="${col}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${C.toFixed(1)}"/></svg><b>${Sx.score == null ? '—' : Sx.score}</b><small>EVENT RISK</small></div>`;
    const cd = r.ev ? (t < r.ev.t ? `${esc(r.ev.title)} in <span class="cdn">${hm(r.ev.t - t)}</span>` : `${esc(r.ev.title)} <span class="cdn">${hm(t - r.ev.t)}</span> ago`) : esc(r.text || (r.partial ? cov(m).text : 'No high-impact covered news in the next 24 hours.'));
    const parts = Sx.parts.length ? `<details class="why2"><summary>How this score is worked out</summary><ul>${Sx.parts.map(([x, v]) => `<li>${esc(x)}: +${v}</li>`).join('')}</ul>0 to 100. It describes event risk for ${esc(L)}, not where price will go.${r.partial ? ' ' + esc(cov(m).text) : ''}</details>` : '';
    // the next five days, each release's pause shaded, the clock marked
    const d0 = new Date(t * 1000); d0.setHours(0, 0, 0, 0); const s0 = d0.getTime() / 1000, span = 5 * 86400, W = 1000, H = 74, X = x => ((x - s0) / span) * W, P = pol();
    let tl = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="The next five days of covered events for ${esc(L)}">`;
    for (let d = 0; d < 5; d++) tl += `<rect x="${X(s0 + d * 86400) + 1}" y="22" width="${X(s0 + 86400) - 2}" height="30" rx="6" fill="rgba(255,255,255,.06)"/>`;
    rel(m).filter(e => e.t >= s0 && e.t < s0 + span).forEach(e => { const c = e.imp === 'hi' ? '#f23645' : e.imp === 'md' ? '#f5b63a' : 'rgba(255,255,255,.35)';
      if (highEnough(e)) tl += `<rect x="${X(e.t - P.before * 60)}" y="22" width="${Math.max(3, X(s0 + (P.before + P.after) * 60))}" height="30" fill="${c}" opacity=".28"/>`;
      tl += `<rect x="${X(e.t) - 2}" y="18" width="4" height="38" rx="2" fill="${c}"><title>${esc(e.title)}, ${fmt(e.t)}</title></rect>`; });
    tl += `<line x1="${X(t)}" x2="${X(t)}" y1="6" y2="${H - 4}" stroke="${wide() ? '#4F8CFF' : '#c9f2dc'}" stroke-width="2.5"/></svg>`;
    const qw = r.cls !== 'na' && r.cls !== 'none' ? quietWindow(m, t) : null;
    q('hero').innerHTML = `<div class="hero"><div class="gauge">${ring}<div class="gtxt"><div class="glv">${esc(L)}</div><div class="nm">${esc(r.name)}</div><div class="cd">${cd}</div>${parts}</div></div>
      <div class="tl"><div class="tldays">${[0, 1, 2, 3, 4].map(d => `<span>${esc(dayOf(s0 + d * 86400 + 3600))}</span>`).join('')}</div>${tl}<div class="tlnote">${r.cls === 'na' || r.cls === 'none' ? esc(r.text) : `Red: high impact · amber: medium · shaded: your pause (${P.before} min before, ${P.after} after).${qw ? ` Next quiet stretch: <b>${fmt(qw[0])}${qw[1] != null ? ' – ' + fmt(qw[1]) : ' onward'}</b>.` : ''}`}</div></div></div>`;
  }

  /* ── This week / Events ── */
  function srcChip(e) { const s = (D.status && D.status.sources || {})[e.src]; return `<span class="chip ok">✓ ${esc(s ? s.name.replace(' (dates from the ECB statistical calendar)', '') : e.src)}</span>`; }
  function eventRowSimple(e, nextId) {
    const t = now(), past = t >= e.t, soon = !past && e.t - t <= 86400, b = band(e), pol2 = actualPolarity(e), m = curMkt();
    const isFreshEv = !!(D.freshEvs && D.freshEvs[e.id] && (Date.now() - D.freshEvs[e.id]) < 180000);
    const hasAlert = !!(D.alerts && D.alerts[e.id]);
    const actCls = pol2 === 'better' ? 'act-better' : pol2 === 'worse' ? 'act-worse' : '';
    let h = `<div class="sev" data-ev="${e.id}" role="button" tabindex="0" aria-expanded="${ST.open === e.id}"><span class="bar ${e.imp}"></span>
      <div class="row" style="justify-content:space-between"><div class="when ${soon ? 'soon' : ''}">${isFreshEv ? '<span class="badge-new">UPDATED</span> ' : ''}${nextId === e.id ? '<span class="nxt-tag">▸ NEXT</span> ' : ''}${fmt(e.t)}${soon ? ' · in ' + hm(e.t - t) : past ? ' · done' : ''} · ${esc(e.cur)} · ${IMP[e.imp]} impact${gl('impact')}</div>${!past ? `<button class="bell-btn" type="button" data-alert="${e.id}" aria-pressed="${hasAlert}" title="${hasAlert ? 'Alert armed (5m before & on release)' : 'Notify me before & on release'}">${hasAlert ? '🔔' : '🔕'}</button>` : ''}</div>
      <div class="nm">${esc(e.title)}${e.period ? ` <span class="meta">(${esc(e.period)})</span>` : ''}${past ? pairImpactChip(e, m) : ''}</div><div class="what">${esc(e.what)}</div>
      ${!past && highEnough(e) ? `<span class="pause">${pauseTxt(e)}</span>` : ''}`;
    if (past && b) h += `<div class="res">Came out <b class="${actCls}">${val(e, e.actual)}</b>, ${bandWord(b)} (forecast ${val(e, e.forecast)}, prev ${revHtml(e)}).</div>`;
    else if (past && e.actual != null) h += `<div class="res">Came out <b>${val(e, e.actual)}</b>.</div>`;
    if (ST.open === e.id) h += detail(e, true);
    return h + '</div>';
  }
  function eventRow(e, nextId) {
    const t = now(), past = t >= e.t, r = riskLabel(curMkt(), t), b = band(e), pol2 = actualPolarity(e), m = curMkt();
    const isFreshEv = !!(D.freshEvs && D.freshEvs[e.id] && (Date.now() - D.freshEvs[e.id]) < 180000);
    const actCls = pol2 === 'better' ? 'act-better' : pol2 === 'worse' ? 'act-worse' : '';
    const nums = e.forecast == null && e.prev == null && e.actual == null ? (e.unit ? '<span>No forecast yet</span>' : '') :
      `<span>Actual <b class="${actCls}">${past ? val(e, e.actual) : '—'}</b>${b ? ` · <b>${diffTxt(e)}</b>` : ''}</span><br><span>Forecast <b>${val(e, e.forecast)}</b> · Prev <b>${revHtml(e)}</b></span>`;
    return `<div class="ev ${r.ev === e || nextId === e.id ? 'next' : ''}" data-ev="${e.id}" role="button" tabindex="0" aria-expanded="${ST.open === e.id}"><span class="bar ${e.imp}"></span><time>${esc(dayOf(e.t))}<br>${hhmm(e.t)}${nextId === e.id ? '<span class="nxt-tag">▸ NEXT</span>' : !past && e.t - t <= 86400 ? `<span class="cdn">in ${hm(e.t - t)}</span>` : ''}</time>
      <div><div class="t">${isFreshEv ? '<span class="badge-new">UPDATED</span> ' : ''}${esc(e.title)} <span class="chip ${e.imp}">${IMP[e.imp]}</span><span class="chip cur">${esc(e.cur)}</span>${past ? pairImpactChip(e, m) : ''}${srcChip(e)}${e.forecast_by ? `<span class="chip inst">forecast: ${esc(e.forecast_by)}</span>` : ''}</div>
        <div class="why">${esc(e.period || '')}${e.usual_time ? ' · usual release time' : ''}${e.note ? ' · ' + esc(e.note) : ''}</div></div>
      <div class="nums">${nums}</div>${ST.open === e.id ? detail(e, false) : ''}</div>`;
  }
  const wide = () => typeof matchMedia === 'function' && matchMedia('(min-width:1000px)').matches;
  function eventRowWide(e, nextId) {
    const t = now(), past = t >= e.t, r = riskLabel(curMkt(), t), b = band(e), pol2 = actualPolarity(e), soon = !past && e.t - t <= 86400, m = curMkt();
    const isFreshEv = !!(D.freshEvs && D.freshEvs[e.id] && (Date.now() - D.freshEvs[e.id]) < 180000);
    const hasAlert = !!(D.alerts && D.alerts[e.id]);
    const actCls = pol2 === 'better' ? 'act-better' : pol2 === 'worse' ? 'act-worse' : '';
    const actHtml = past && e.actual != null ? `${val(e, e.actual)}${b ? `<small>${diffTxt(e)}</small>` : ''}` : '—';
    const fcHtml = val(e, e.forecast);
    const pvHtml = revHtml(e);
    return `<div class="ev xw ${r.ev === e || nextId === e.id ? 'next' : ''} ${ST.open === e.id ? 'sel' : ''}" data-ev="${e.id}" role="button" tabindex="0" aria-expanded="${ST.open === e.id}">
      <div class="xt"><b>${hhmm(e.t)}</b>${nextId === e.id ? `<span class="nxt-tag">▸ ${hm(e.t - t)}</span>` : `<small class="${soon ? 'soon' : ''}">${past ? 'done' : 'in ' + hm(e.t - t)}</small>`}</div>
      <div><span class="cur-pill">${esc(e.cur)}</span></div>
      <div class="sig ${e.imp}" title="${IMP[e.imp]} impact"><i></i><i></i><i></i></div>
      <div class="xn"><div class="t">${isFreshEv ? '<span class="badge-new">UPDATED</span> ' : ''}${esc(e.title)}${past ? pairImpactChip(e, m) : ''}</div><div class="xm">${e.period ? esc(e.period) + ' · ' : ''}${srcChip(e)}${e.forecast_by ? ` · forecast: ${esc(e.forecast_by)}` : ''}</div></div>
      <div>${!past ? `<button class="bell-btn" type="button" data-alert="${e.id}" aria-pressed="${hasAlert}" title="${hasAlert ? 'Alert armed (5m before & on release)' : 'Set alert for this release'}">${hasAlert ? '🔔' : '🔕'}</button>` : ''}</div>
      <div class="num ${actHtml === '—' ? 'mut' : actCls}">${actHtml}</div>
      <div class="num ${fcHtml === '—' ? 'mut' : ''}">${fcHtml}</div>
      <div class="num ${pvHtml === '—' ? 'mut' : ''}">${pvHtml}</div>
      ${ST.open === e.id ? detail(e, false) : ''}</div>`;
  }
  function openStopPct(m) {
    try { const p = (typeof TR !== 'undefined' && TR.positions || []).find(x => x.symbol === m && x.sl != null && x.entry);
      return p ? {pct: Math.abs(p.entry - p.sl) / p.entry * 100, side: p.side} : null; } catch (_) { return null; }
  }
  function detail(e, simple) {
    const t = now(), past = t >= e.t, m = curMkt(), L = label(m), b = band(e), pl = D.prefs.plans[e.id];
    let h = `<div class="det" data-stop="1"><p class="eff-line"><b>Usual effect:</b> ${esc(usualEffectLine(e, m))}</p>`;
    if (e.unit || e.forecast != null || e.actual != null) {
      if (e.forecast != null) {
        const hw = meansFor({cur: [e.cur], topics: [e.kind]}, m);
        h += `<div><h4>What to watch for</h4><p class="meta" style="margin:0 0 6px">Expected: <b>${val(e, e.forecast)}</b>${e.forecast_by ? ` (${esc(e.forecast_by)}${e.forecast_note ? ': ' + esc(e.forecast_note) : ''})` : ''} ${gl('forecast')} · prices move most on a surprise ${gl('surprise')}</p><div class="cases">
          <div class="${b === 'hot' ? 'on' : ''}"><b>Above ${val(e, e.forecast)}: higher than expected</b>${hw ? esc(hw.split('. ')[0]) + '.' : 'A bigger number than expected.'}</div>
          <div class="${b === 'inline' ? 'on' : ''}"><b>At ${val(e, e.forecast)}: as expected</b>Usually little reaction. Your chart plan matters most.</div>
          <div class="${b === 'cool' ? 'on' : ''}"><b>Below ${val(e, e.forecast)}: lower than expected</b>${hw ? 'Usually the opposite.' : 'A smaller number than expected.'}</div></div>
          <p class="hint">"Usually" is not "always": these are tendencies, not predictions.</p></div>`;
      } else h += `<p class="meta">No consensus forecast published yet — updates automatically when available (instructors can also enter one).</p>`;
    }
    const u = usualOf(e, m), n = normalOf(m, e.t), op = openStopPct(m);
    h += `<div><h4>How much it usually moves ${esc(L)}${gl('move')}</h4>${u.median != null ? `<p style="margin:0;font-size:15px">About <b>${u.median.toFixed(2)}%</b> in the first 15 minutes${n ? `: <b>${(u.median / n).toFixed(1)}×</b> a normal 15 minutes at that hour` : ''} (last ${u.n} releases).</p>` +
      (op ? `<p style="margin:6px 0 0;font-size:14px;color:${u.median > op.pct ? 'var(--down)' : '#06705e'}">Your open trade's stop${gl('stop')} is ${op.pct.toFixed(2)}% away: ${u.median > op.pct ? 'closer than that move, so the jump alone could close your trade.' : 'wider than that move.'}</p>` : '')
      : `<p class="meta" style="margin:0">Not enough history yet: PROTrader measures every release and shows this after 3 (${u.n} so far).</p>`}</div>`;
    if (!past) {
      h += `<div class="plan"><h4>My plan</h4>${ACTIONS.map(([v, x]) => `<label class="opt"><input type="radio" name="pl-${e.id}" data-plan="${e.id}" data-pk="act" value="${v}" ${(pl ? pl.act : 'out') === v ? 'checked' : ''}> ${x}</label>`).join('')}
        <details><summary style="cursor:pointer;font-size:13px;font-weight:700;color:var(--up)">Add details (optional)</summary>${e.unit ? `<label>If it's higher than expected<input type="text" data-plan="${e.id}" data-pk="hot" value="${esc(pl ? pl.hot || '' : '')}" placeholder="For example: no buys until the 15-minute candle closes"></label>
          <label>If it's lower<input type="text" data-plan="${e.id}" data-pk="cool" value="${esc(pl ? pl.cool || '' : '')}" placeholder="For example: my buy setup is back on"></label><label>If as expected<input type="text" data-plan="${e.id}" data-pk="inline" value="${esc(pl ? pl.inline || '' : '')}" placeholder="For example: follow my chart plan"></label>` : `<label>Notes<input type="text" data-plan="${e.id}" data-pk="inline" value="${esc(pl ? pl.inline || '' : '')}" placeholder="What you will do"></label>`}</details>
        <div><button class="btn pri" data-saveplan="${e.id}">Save my plan</button> ${pl ? '<span class="saved">Saved.</span>' : ''}</div></div>`;
    } else if (b) {
      h += `<div class="happened"><b>It came out ${val(e, e.actual)}: ${bandWord(b)}.</b><br>${pl ? `Your plan: ${esc((pl[b] || '').trim() || (ACTIONS.find(a => a[0] === pl.act) || [, ''])[1])}.` : 'You did not save a plan for this one.'}</div>`;
    } else if (e.unit && e.actual == null) h += `<p class="meta">Result not entered yet.${D.status && D.status.blsApi && e.src === 'bls' ? ' It fills in from the BLS data API within minutes.' : ''}</p>`;
    h += `<p class="hint">Source: <a href="${esc(e.source_url)}" target="_blank" rel="noopener">${esc(((D.status && D.status.sources || {})[e.src] || {}).name || e.src)}</a>${e.usual_time ? '. The time is this publisher\'s usual release time.' : '.'}</p>`;
    return h + '</div>';
  }
  function renderEvents() {
    const m = curMkt(), L = label(m), c = cov(m), t = now(), ef = ST.ef;
    const isAll = ef.scope === 'all';
    const hdrTitle = isAll ? 'Global Economic Calendar (9 currencies)' : `${ST.mode === 'simple' ? 'This week' : 'Events'} for ${esc(L)}`;
    let h = `<div class="card"><div class="row" style="justify-content:space-between"><h2>${hdrTitle}</h2><div class="row"><span class="live-clk" data-k="liveClk">${esc(liveClockText())}</span><span class="live-pill"><span class="live-dot"></span><span data-k="liveAge">${esc(liveStatusText())}</span></span></div></div><p class="meta">${ST.mode === 'simple' ? 'Tap any news to see what to watch for and make a plan. Forecasts and actuals update automatically.' : 'Green actual = currency beat · red = miss (auto-flipped for unemployment/claims). Tap any row to sync the right-hand trade analysis panel.'}</p>`;
    if (!isAll && (!c || c.status === 'na')) return h + `<div class="ff-bar"><button class="fchip" data-ef="scope" data-v="all" aria-pressed="false">View all 9 currencies</button></div><p class="empty">${esc(L)} is not moved by economic news, so no events apply.</p></div>`;
    if (!isAll && c.status === 'none') return h + `<div class="ff-bar"><button class="fchip" data-ef="scope" data-v="all" aria-pressed="false">View all 9 currencies</button></div><p class="empty">${esc(c.text)}</p></div>`;
    if (!isAll && c.status === 'partial') h += `<div class="nban amber">${esc(c.text)}</div>`;

    // Forex-Factory-grade filter bar (Scope · Date range · Impact · Currencies)
    const chip = (k, v, lbl, pressed) => `<button class="fchip" type="button" data-ef="${k}" data-v="${v}" aria-pressed="${pressed}">${lbl}</button>`;
    h += `<div class="ff-bar" role="group" aria-label="Calendar filters">
      ${chip('scope', 'mkt', esc(L), !isAll)}${chip('scope', 'all', 'All 9 currencies', isAll)}
      <span class="ff-sep"></span>
      ${chip('range', 'today', 'Today', ef.range === 'today')}${chip('range', 'week', 'This week', ef.range === 'week')}${chip('range', '14d', '14 days', ef.range === '14d')}
      <span class="ff-sep"></span>
      ${chip('imp', 'hi', '🔴 High', ef.imp.includes('hi'))}${chip('imp', 'md', '🟠 Med', ef.imp.includes('md'))}${chip('imp', 'lo', '⚪ Low', ef.imp.includes('lo'))}
      <span class="ff-sep"></span>
      <button class="fchip" type="button" data-alert-cfg="1" title="Configure news alert tones, volume and push notifications">🔔 Alert settings</button>
    </div>`;
    if (isAll) {
      h += `<div class="ff-ccy" role="group" aria-label="Currency filter">${chip('cur', 'ALL', 'All', !ef.curs.length)}${ALL_CURS.map(cc => chip('cur', cc, cc, ef.curs.includes(cc))).join('')}</div>`;
    }

    const dStart = new Date(t * 1000); dStart.setHours(0, 0, 0, 0);
    const today0 = dStart.getTime() / 1000;
    const tMin = ef.range === 'today' ? today0 : t - 2 * 86400;
    const tMax = ef.range === 'today' ? today0 + 86400 : ef.range === 'week' ? t + 6 * 86400 : t + 14 * 86400;
    const base = isAll ? D.events : rel(m);
    const list = base
      .filter(e => e.t >= tMin && e.t <= tMax)
      .filter(e => !isAll || !ef.curs.length || ef.curs.includes(e.cur))
      .filter(e => !ST.hiOnly || e.imp === 'hi')
      .filter(e => !ef.imp.length || ef.imp.includes(e.imp));
    const nextEv = list.find(e => e.t > t);
    const nextId = nextEv ? nextEv.id : null;

    if (ST.mode !== 'simple' && wide()) {
      let day = '';
      h += list.length ? '<div class="xhead"><span>Time</span><span>Ccy</span><span>Imp</span><span>Event</span><span>🔔</span><span>Actual</span><span>Forecast</span><span>Previous</span></div>' : '';
      h += list.map(e => { const d = new Date(e.t * 1000).toLocaleDateString('en-GB', {weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ}); const hd = d !== day ? `<div class="xday">${esc(d)}</div>` : ''; day = d; return hd + eventRowWide(e, nextId); }).join('') || '<p class="empty">No events match these filters in this window.</p>';
    } else h += list.map(e => (ST.mode === 'simple' ? eventRowSimple : eventRow)(e, nextId)).join('') || '<p class="empty">No events match these filters in this window.</p>';
    return h + `<p class="hint">Official schedules + live consensus &amp; actuals across 9 major currencies. ◄ marks revised previous figures. Times in ${esc(TZ)}.</p></div>`;
  }

  /* ── News ── */
  function allItems() {
    const t = now();
    const rels = D.events.filter(e => e.t <= t && e.t >= t - 21 * 86400).map(e => ({id: 'ev:' + e.id, type: 'release', src: e.src, t: e.t, imp: e.imp, cur: [e.cur], topics: [e.kind],
      title: e.title + (e.period ? ` · ${e.period}` : ''), ev: e, cluster: e.id, link: e.source_url}));
    const arts = D.items.filter(a => a.t <= t).map(a => ({id: a.id, type: 'official', src: a.src, t: a.t, imp: a.imp, cur: a.cur ? [a.cur] : [], topics: a.topics || [],
      title: a.title, descr: a.descr, link: a.link, cluster: a.event_id || a.id, ev: a.event_id ? D.events.find(e => e.id === a.event_id) : null, rights: a.rights}));
    return rels.concat(arts);
  }
  const matches = (it, m) => { const c = cov(m); return !!(c && c.need && it.cur.some(x => c.need.includes(x))); };
  const scopeM = s => s === 'mkt' ? [curMkt()] : s === 'all' ? null : Object.keys(D.cov).filter(k => D.cov[k].status !== 'na');
  function filtered(f) {
    const ms = scopeM(f.scope);
    return allItems().filter(it => {
      if (ms && !ms.some(m => matches(it, m))) return false;
      if (f.topics && f.topics.length && !f.topics.some(x => it.topics.includes(x))) return false;
      if (f.imp && f.imp.length && !f.imp.includes(it.imp)) return false;
      if (f.src && f.src.length && !f.src.includes(it.type === 'release' ? 'data' : 'statement')) return false;
      if (f.q && !(it.title + ' ' + srcName(it)).toLowerCase().includes(f.q.toLowerCase().trim())) return false;
      return true;
    });
  }
  const srcName = it => ((D.status && D.status.sources || {})[it.src] || {}).name || it.src;
  function stories(items, sort) {
    const g = {};
    items.forEach(n => { (g[n.cluster] = g[n.cluster] || []).push(n); });
    const out = Object.values(g).map(a => { a.sort((x, y) => (y.type === 'release') - (x.type === 'release') || x.t - y.t); return {lead: a[0], more: a.slice(1), t: Math.max(...a.map(x => x.t)), w: Math.max(...a.map(x => ({hi: 1, md: 0.6, lo: 0.3}[x.imp] || 0.3) * Math.pow(0.5, Math.max(0, now() - x.t) / 86400)))}; });
    return out.sort((a, b) => sort === 'rel' ? b.w - a.w : b.t - a.t);
  }
  function whyMoving(m, t) {
    const c = cov(m), L = label(m);
    if (!c || c.status === 'na') return {cls: 'na', head: `News doesn't move ${L}`, body: 'Deriv generates it from random numbers, so headlines and economic data never explain its moves.'};
    const e = rel(m).filter(x => x.t <= t && t - x.t <= 7200).sort((a, b) => b.t - a.t)[0];
    if (e) {
      const rx = done((e.reactions || {})[m], e, t), ks = [1, 5, 15, 60].filter(k => rx[k] != null), b = band(e);
      if (!ks.length) return {cls: 'wait', e, head: `${short(e) && cap(short(e))} came out at ${hhmm(e.t)}`, body: `${b ? `It came in ${bandWord(b)} (${val(e, e.actual)} vs ${val(e, e.forecast)} forecast). ` : ''}${m in reactSet() ? 'PROTrader measures the first price reaction one minute after the release.' : `PROTrader doesn't measure the reaction for ${L} yet.`}`};
      const last = ks[ks.length - 1], so = rx[last], n = normalOf(m, e.t), f = rx[15] != null ? rx[15] : so, x = n ? Math.abs(f) / n : null;
      const res = b ? `The number came in ${bandWord(b)} (${val(e, e.actual)} vs ${val(e, e.forecast)} forecast). ` : '';
      if (x != null && x >= 2) return {cls: so < 0 ? 'dn' : 'up', e, rx, head: `${L} ${so < 0 ? 'fell' : 'rose'} ${Math.abs(so).toFixed(2)}% in the ${last} minute${last > 1 ? 's' : ''} after ${short(e)}`, body: `${res}That is about ${Math.round(x)}× a normal 15 minutes at that hour, so the release is the likely reason.`};
      if (x != null) return {cls: 'calm', e, rx, head: `${short(e) && cap(short(e))} moved ${L} only a little`, body: `${res}${Math.abs(f).toFixed(2)}% in ${rx[15] != null ? 15 : last} minutes, about ${x.toFixed(1)}× a normal 15 minutes.`};
      return {cls: 'calm', e, rx, head: `${L} moved ${sgn(so, 2, '%')} in the ${last} minutes after ${short(e)}`, body: `${res}PROTrader hasn't measured a normal 15 minutes for ${L} at that hour yet, so it doesn't name a cause.`};
    }
    const nx = rel(m).filter(x => x.t > t && x.t - t <= 2700 && x.imp !== 'lo').sort((a, b) => a.t - b.t)[0];
    if (nx) return {cls: 'wait', e: nx, head: `${L} is waiting for ${short(nx)} at ${hhmm(nx.t)}`, body: 'Prices often go quiet just before a big release, and spreads can widen around it. The move usually comes after the number.'};
    return {cls: 'calm', head: `No covered release for ${L} in the last two hours`, body: c.status === 'main' ? 'If it is moving a lot, the cause is not a scheduled release we cover: check the headlines.' : `${c.text}`};
  }
  /* only the marks that have passed: a move is never shown before its minute has closed */
  function done(rx, e, t) { const o = {}; [1, 5, 15, 60].forEach(k => { if (rx && rx[k] != null && t >= e.t + k * 60) o[k] = rx[k]; }); return o; }
  const reactSet = () => ({frxXAUUSD: 1, frxXAGUSD: 1, frxEURUSD: 1, frxGBPUSD: 1, frxUSDJPY: 1, frxAUDUSD: 1, frxUSDCAD: 1, frxUSDCHF: 1, frxNAS100: 1, frxSPX500: 1, frxUS30: 1, cryBTCUSD: 1, frxEURGBP: 1, frxEURJPY: 1, OTC_GDAXI: 1, OTC_SX5E: 1, OTC_FCHI: 1});
  function spark(rx) {
    const pts = [[0, 0]].concat([1, 5, 15, 60].filter(k => rx[k] != null).map(k => [k, rx[k]]));
    const ys = pts.map(p => p[1]), lo = Math.min(...ys), hi = Math.max(...ys), span = (hi - lo) || 1, X = k => (k + 10) / 70 * 100, Y = v => 8 + (hi - v) / span * 84;
    const d = [[-10, 0]].concat(pts).map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(2)},${Y(p[1]).toFixed(2)}`).join('');
    const col = pts[pts.length - 1][1] < 0 ? '#f23645' : '#089981';
    return `<div class="spk" role="img" aria-label="Measured price moves after the release"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" x2="100" y1="${Y(0).toFixed(2)}" y2="${Y(0).toFixed(2)}" stroke="#c5ceca" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
      <line x1="${X(0).toFixed(2)}" x2="${X(0).toFixed(2)}" y1="0" y2="100" stroke="#15211e" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
      <path d="${d}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
      <span class="sl" style="left:calc(8px + (100% - 16px) * ${(X(0) / 100).toFixed(3)})">release</span><span class="ax l">−10 min</span><span class="ax r">+60 min</span></div>`;
  }
  function whyCard() {
    const w = whyMoving(curMkt(), now());
    const icon = {dn: '↘', up: '↗', wait: '…', calm: '≈', na: '–'}[w.cls];
    return `<div class="why ${w.cls}"><div class="whyhd"><span class="wi">${icon}</span><div><small>Why is ${esc(label(curMkt()))} moving?</small><b>${esc(w.head)}</b></div></div><p>${esc(w.body)}</p>
      ${w.rx && (w.cls === 'dn' || w.cls === 'up') ? spark(w.rx) + '<p class="hint">Measured from Deriv prices at 1, 5, 15 and 60 minutes after the release. A cause is named only when the move is at least twice the normal size.</p>' : ''}</div>`;
  }
  function ruleBanner() {
    const m = curMkt(), c = cov(m); if (!c || c.status === 'na' || c.status === 'none') return '';
    const t = now(), r = riskLabel(m, t), e = r.ev, P = pol();
    if (r.cls === 'win' && e) return `<div class="nban red"><b>Reading is fine. New trades are paused until ${hhmm(e.t + P.after * 60)}.</b>${esc(cap(short(e)))} ${t < e.t ? 'is at ' + hhmm(e.t) : 'came out at ' + hhmm(e.t)}, inside your news pause.</div>`;
    if (r.cls === 'react' && e) return `<div class="nban amber"><b>Prices are still settling after ${esc(short(e))}.</b>${t < e.t + 900 ? `Wait for the first 15-minute candle to close at ${hhmm(e.t + 900)} before a new trade.` : 'Look for calmer candles before a new trade.'}</div>`;
    return '';
  }
  function upNext() {
    const m = curMkt(), c = cov(m); if (!c || c.status === 'na' || c.status === 'none') return '';
    const t = now(), nx = rel(m).filter(x => x.t > t && x.t - t <= 86400 && x.imp !== 'lo').sort((a, b) => a.t - b.t)[0];
    if (!nx) return `<div class="nnext"><span>Next 24 hours</span><b>No big covered news for ${esc(label(m))}.</b></div>`;
    return `<div class="nnext"><span>${ST.mode === 'simple' ? 'Coming up' : 'Scheduled next'}</span><b>${esc(cap(short(nx)))} · ${hhmm(nx.t)}${dayKey(nx.t) !== dayKey(t) ? ' ' + esc(dayOf(nx.t)) : ''}</b><em>in ${hm(nx.t - t)} · ${nx.imp === 'hi' ? 'big news' : 'medium news'}</em><button class="btn sm" data-openev="${nx.id}">${ST.mode === 'simple' ? 'Plan for it' : 'Open event'}</button></div>`;
  }
  function cardSimple(s) {
    const n = s.lead, m = curMkt(), L = label(m), e = n.ev, open = ST.nOpen === n.id, b = band(e), means = n.imp === 'lo' ? null : meansFor(n, m);
    const rx = e && now() >= e.t + 900 && (e.reactions || {})[m] && e.reactions[m][15] != null ? e.reactions[m][15] : null, nm = e ? normalOf(m, e.t) : null, pl = plainOf(n);
    const isFresh = !!(D.freshIds && D.freshIds[n.id] && (Date.now() - D.freshIds[n.id]) < 180000);
    let h = `<article class="nc"><span class="ibar ${n.imp}"></span><div class="nc-top">${isFresh ? '<span class="badge-new">NEW</span>' : ''}<span>${BIG[n.imp] || ''}</span><span class="badge off">✓ Official</span><span>${esc(srcName(n))}</span><span>${n.t > now() - 86400 ? hm(now() - n.t) + ' ago' : esc(fmt(n.t))}</span></div><h3>${esc(n.title)}</h3>`;
    if (b) h += `<p class="nc-res">Came in <b>${bandWord(b)}</b>: ${val(e, e.actual)} vs ${val(e, e.forecast)} forecast ${gl('surprise')}</p>`;
    else if (n.type === 'release' && e.unit) h += `<p class="nc-res muted">${e.actual != null ? `Came in at <b>${val(e, e.actual)}</b>.` : 'Result not entered yet.'}</p>`;
    const scHtml = n.imp === 'lo' ? '' : renderScenarios(n, m);
    h += (means || scHtml) ? `${means ? `<p class="nc-means"><b>What it means for ${esc(L)}:</b> ${esc(means)}</p>` : `<p class="nc-means"><b>What it means for ${esc(L)}:</b></p>`}${scHtml}` : n.imp === 'lo' ? `<p class="nc-means muted">Usually little effect on prices.</p>` : `<p class="nc-means muted">Not directly about ${esc(L)}.</p>`;
    if (rx != null) h += `<span class="rx ${rx < 0 ? 'dn' : 'up'}">${esc(L)} ${sgn(rx, 2, '%')} in the 15 minutes after${nm ? ` · ${Math.max(1, Math.round(Math.abs(rx) / nm))}× normal` : ''}</span>${nm ? gl('normal') : ''}`;
    h += `<div class="nc-act">${pl || n.descr ? `<button class="btn sm pri" data-nopen="${esc(n.id)}" aria-expanded="${open}">${open ? 'Close' : 'Read it here'}</button>` : ''}<a class="btn sm" href="${esc(n.link)}" target="_blank" rel="noopener">On ${esc(srcName(n).split(' (')[0])}'s site ↗</a>
      ${pl ? `<button class="btn sm" data-listen="${esc(n.id)}">▶ Listen</button>` : ''}${s.more.length ? `<button class="btn sm ghost" data-nmore="${esc(n.id)}" aria-expanded="${ST.nMore === n.id}">+${s.more.length} more from ${esc(srcName(s.more[0]).split(' (')[0])}</button>` : ''}</div>`;
    if (open) h += `<div class="rdr">${pl ? `<div class="sum"><b>In plain words</b>${esc(pl)}</div>` : ''}${n.descr ? `<p class="meta">${esc(n.descr)}</p>` : ''}${n.src === 'ecb' ? '<p class="hint">Source: European Central Bank.</p>' : ''}</div>`;
    if (ST.nMore === n.id) h += `<ul class="more">${s.more.map(x => `<li><b>${esc(srcName(x))}</b> · ${esc(fmt(x.t))}<br>${esc(x.title)} <a href="${esc(x.link)}" target="_blank" rel="noopener">Open ↗</a></li>`).join('')}</ul>`;
    return h + '</article>';
  }
  function newsSimple() {
    const m = curMkt(), L = label(m), f = ST.nf;
    let h = `<div class="card"><div class="row" style="justify-content:space-between"><h2>News</h2><span class="live-pill"><span class="live-dot"></span><span data-k="liveAge">${esc(liveStatusText())}</span></span></div><p class="meta">Official releases and statements, what they mean for ${esc(L)}, and what your rules say. Updates automatically as releases arrive.</p>${whyCard()}${ruleBanner()}${upNext()}
      <div class="nchips" role="group" aria-label="Show"><button class="fchip" data-nf="mine" aria-pressed="${f.mine}">Only ${esc(L)}</button><button class="fchip" data-nf="big" aria-pressed="${f.big}">Only big news</button><button class="fchip" data-nf="small" aria-pressed="${f.small}">Show small news too</button></div>`;
    const c = cov(m);
    if (f.mine && (!c || c.status === 'na' || c.status === 'none')) return h + `<p class="empty">${esc(c ? c.text : '')} Turn off "Only ${esc(L)}" to read US and euro-area news.</p></div>`;
    const S2 = stories(filtered({scope: f.mine ? 'mkt' : 'mine', imp: f.big ? ['hi'] : f.small ? [] : ['hi', 'md']}), 'new');
    h += S2.length ? S2.slice(0, 40).map(cardSimple).join('') : '<p class="empty">Nothing in the last three weeks. Try turning a filter off.</p>';
    return h + `<p class="hint">Stage 1 covers official US and euro-area sources (the Fed, BLS, BEA, Census, the ECB). Publisher headlines come later, once their terms are checked. "What it means" is PROTrader's own explanation, never a buy or sell call.</p></div>`;
  }
  const TOPIC = {infl: 'Inflation', jobs: 'Jobs', cb: 'Central banks', rates: 'Rates', growth: 'Growth'};
  function newsPro() {
    const f = ST.pf, m = curMkt();
    const chip = (k, v, l) => `<button class="fchip" data-pf="${k}" data-v="${v}" aria-pressed="${k === 'scope' ? f.scope === v : f[k].includes(v)}">${l}</button>`;
    let h = `<div class="card"><div class="row" style="justify-content:space-between"><div class="row"><h2>News and releases</h2><span class="live-pill"><span class="live-dot"></span><span data-k="liveAge">${esc(liveStatusText())}</span></span></div><label class="meta">Sort <select data-k="nsort"><option value="new" ${f.sort === 'new' ? 'selected' : ''}>Newest</option><option value="rel" ${f.sort === 'rel' ? 'selected' : ''}>Most relevant</option></select></label></div>
      <p class="meta">Official sources only in stage 1. Each item shows its source.</p>${whyCard()}${ruleBanner()}${upNext()}
      <div class="filters"><div><span>Markets</span>${chip('scope', 'mkt', esc(label(m)))}${chip('scope', 'mine', 'All covered')}</div>
      <div><span>Topic</span>${Object.entries(TOPIC).map(([k, v]) => chip('topics', k, v)).join('')}</div>
      <div><span>Impact</span>${chip('imp', 'hi', 'High')}${chip('imp', 'md', 'Medium')}${chip('imp', 'lo', 'Low')}</div>
      <div><span>Type</span>${chip('src', 'data', 'Data releases')}${chip('src', 'statement', 'Statements and speeches')}</div>
      <div class="nsearch"><input data-k="nq" type="search" placeholder="Search titles and sources" value="${esc(f.q)}" aria-label="Search news"><button class="fchip" data-pfreset="1">Reset</button></div></div>
      <div data-k="nfeed">${feedPro()}</div></div>`;
    return h;
  }
  function feedPro() {
    const S2 = stories(filtered(ST.pf), ST.pf.sort);
    return S2.length ? S2.slice(0, 60).map(rowPro).join('') : '<p class="empty">Nothing matches these filters in the last three weeks.</p>';
  }
  function rowPro(s) {
    const n = s.lead, e = n.ev, open = ST.nOpen === n.id, b = band(e), m = curMkt();
    const isFresh = !!(D.freshIds && D.freshIds[n.id] && (Date.now() - D.freshIds[n.id]) < 180000);
    const sm = e && e.reactions && now() >= e.t + 900 ? ((e.reactions[m] || {})[15] != null ? m : Object.keys(e.reactions).find(k => e.reactions[k][15] != null)) : null;
    const mini = sm ? `<span class="mini ${e.reactions[sm][15] < 0 ? 'dn' : 'up'}"><small>${esc(label(sm))}</small>${sgn(e.reactions[sm][15], 2, '%')}<small>15 min</small></span>` : '';
    return `<article class="nr ${open ? 'open' : ''}"><button class="nr-hd" data-nopen="${esc(n.id)}" aria-expanded="${open}"><time>${hhmm(n.t)}<small>${esc(dayOf(n.t))}</small></time><span class="ibar ${n.imp}"></span>
      <span><span class="nr-src">${isFresh ? '<span class="badge-new">NEW</span>' : ''}${esc(srcName(n))}<span class="chip ok">${n.type === 'release' ? 'Data release' : n.src === 'ecb' ? 'ECB named as source' : 'Official'}</span></span><span class="nr-t">${esc(n.title)}</span>
      <span class="tags">${n.cur.map(c => `<i>${esc(c)}</i>`).join('')}${n.topics.map(x => `<i>${esc(TOPIC[x] || x)}</i>`).join('')}${b ? `<i class="sx ${b}">${bandWord(b)} · ${diffTxt(e)}</i>` : ''}${s.more.length ? `<i class="cl">+${s.more.length} more</i>` : ''}</span></span>${mini}</button>
      ${open ? readerPro(s) : ''}</article>`;
  }
  function expSign(e, mk, b) { if (!b || b === 'inline') return 0; const sg = b === 'hot' ? 1 : -1; return isIndex(mk) ? -sg : effect(mk, e.cur) * sg; }
  function readerPro(s) {
    const n = s.lead, e = n.ev, pl = plainOf(n), b = band(e);
    let h = '<div class="rd">';
    if (e && e.unit) h += `<div><h4>Key numbers</h4><div class="kpis"><div><span>Actual</span><b>${val(e, e.actual)}</b><small>${b ? bandWord(b) : e.actual_by ? esc(e.actual_by) : 'not entered yet'}</small></div><div><span>Forecast</span><b>${val(e, e.forecast)}</b><small>${e.forecast_by ? 'by ' + esc(e.forecast_by) : 'none entered'}</small></div><div><span>Previous</span><b>${val(e, e.prev)}</b><small>${e.prev_by ? esc(e.prev_by) : ''}</small></div><div><span>Surprise</span><b>${b ? diffTxt(e) : '—'}</b><small>actual minus forecast</small></div></div></div>`;
    if (e && e.reactions && Object.keys(e.reactions).length) {
      const since = now() - e.t, RX = {}; Object.keys(e.reactions).forEach(k => { RX[k] = done(e.reactions[k], e, now()); }); const mks = Object.keys(RX);
      h += `<div><h4>Reaction (Deriv prices)</h4><div class="scroll"><table class="kn"><thead><tr><th>Market</th><th>+1 min</th><th>+5</th><th>+15</th><th>+60</th></tr></thead><tbody>${mks.map(k => { const rx = RX[k], nm = normalOf(k, e.t);
        return `<tr><td>${esc(label(k))}</td>${[1, 5, 15, 60].map(x => rx[x] != null ? `<td class="${rx[x] < 0 ? 'neg' : 'pos'}">${sgn(rx[x], 2, '%')}${x === 15 && nm ? `<small class="xn">${(Math.abs(rx[x]) / nm).toFixed(1)}× normal</small>` : ''}</td>` : `<td class="muted">${since < x * 60 + 120 ? '…' : '—'}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div>`;
      if (b && b !== 'inline') {
        const ck = mks.map(k => [k, expSign(e, k, b), RX[k][15]]).filter(c => c[1] !== 0 && c[2] != null);
        const ag = ck.filter(c => Math.sign(c[2]) === c[1] && Math.abs(c[2]) >= 0.05).length;
        if (ck.length) h += `<div class="verdict"><b>${ag === ck.length ? 'Markets agree' : ag >= Math.ceil(ck.length / 2) ? 'Mostly agree' : 'Markets disagree'}</b>${ag} of ${ck.length} moved the way a number ${bandWord(b)} usually pushes them.</div>`;
      }
      h += '</div>';
    }
    if (n.descr) h += `<div><h4>${n.src === 'ecb' ? 'From the ECB' : 'From the release'}</h4><p class="meta" style="margin:0">${esc(n.descr)}</p></div>`;
    const m = curMkt(), scHtml = renderScenarios(n, m);
    if (scHtml) h += `<div><h4>What it means for ${esc(label(m))} — Scenario projections</h4>${scHtml}</div>`;
    if (pl) h += `<div class="sum"><b>In plain words</b>${esc(pl)}</div>`;
    if (s.more.length) h += `<div><h4>Story timeline</h4><ol class="stl">${[n].concat(s.more).sort((a, b2) => a.t - b2.t).map(x => `<li><time>${esc(fmt(x.t))}</time>${esc(srcName(x))}: <a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.title)}</a></li>`).join('')}</ol></div>`;
    h += `<div class="row"><a class="btn sm" href="${esc(n.link)}" target="_blank" rel="noopener">Open on ${esc(srcName(n).split(' (')[0])}'s site ↗</a>${e ? `<button class="btn sm" data-openev="${e.id}">Open the event</button>` : ''}${pl ? `<button class="btn sm" data-listen="${esc(n.id)}">▶ Listen</button>` : ''}</div>`;
    return h + '</div>';
  }

  /* ── My rules ── */
  function renderRules() {
    const P = pol(), lg = (D.prefs.log || []).slice(0, 100);
    const opt = (k, items) => `<select data-pol="${k}">${items.map(([v, x]) => `<option value="${v}" ${String(P[k]) === String(v) ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
    const inW = lg.filter(l => l.inWindow), broken = lg.filter(l => !l.kept);
    return `<div class="card"><h2>${ST.mode === 'simple' ? 'My news rules' : 'Your event-risk rule'}</h2><p class="meta">Set once. The order ticket checks it on every new order, and every order records whether it was kept.${D.status && D.status.signedIn ? ' Saved to your account on every device.' : ' Saved on this device: sign in to keep it everywhere.'}</p>
      <div class="form"><label>Pause new trades before big news${opt('before', [[15, '15 minutes'], [30, '30 minutes'], [60, '60 minutes']])}</label><label>…and after it${opt('after', [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes']])}</label>
        <label>Which news counts${opt('thr', [['hi', 'High impact only'], ['md', 'High and medium']])}</label><label>If I try to trade during the pause${opt('action', [['warn', 'Warn me'], ['tick', 'Ask me to tick to confirm'], ['block', 'Block new orders']])}</label>
        <label>Most risk on big-news days${opt('evMax', [[1, '1% (no change)'], [0.5, '0.5% per trade (advice)']])}</label></div>
      <p class="hint">It applies only to markets the news affects; synthetic indices are never paused. Closing or protecting an open trade is never blocked.</p>
      <h3>Kept or broken</h3>${lg.length ? `<p class="meta">${inW.length} of ${lg.length} recorded orders were inside your pause; ${broken.length} broke your rule.</p><div class="scroll"><table><thead><tr><th>Order</th><th>News at the time</th><th>Rule</th></tr></thead><tbody>
      ${lg.map(l => { const e = D.events.find(x => x.id === l.event);
        return `<tr><td>${esc(fmt(l.t))}<br><span class="meta">${esc(label(l.market))}${l.side ? ' · ' + esc(l.side) : ''}${l.account ? ' · ' + esc(l.account) : ''}</span></td><td>${e ? `${esc(cap(short(e)))} ${l.minutes < 0 ? 'in ' + hm(-l.minutes * 60) : hm(l.minutes * 60) + ' ago'}` : 'No covered news within a day'}</td><td>${l.kept ? '<span class="chip ok">kept</span>' : '<span class="chip hi">broken</span>'}</td></tr>`; }).join('')}</tbody></table></div>`
      : '<p class="empty">No orders recorded yet. Each new order you send is recorded here with the news around it.</p>'}</div>`;
  }

  /* ── Pro: forecasts and results ── */
  function renderForecasts() {
    const t = now(), ins = !!(D.status && D.status.instructor);
    const list = D.events.filter(e => (e.unit || e.forecast != null || e.prev != null || e.actual != null) && e.t >= t - 3 * 86400 && e.t <= t + 21 * 86400);
    return `<div class="card"><div class="row" style="justify-content:space-between"><h2>Forecasts and results</h2><span class="live-pill"><span class="live-dot"></span><span data-k="liveAge">${esc(liveStatusText())}</span></span></div><p class="meta">${ins ? 'Consensus forecasts and release actuals sync automatically. As an instructor, any value you enter overrides the automatic feed.' : 'Market consensus forecasts and release actuals update automatically as releases arrive.'}${D.status && D.status.blsApi ? ' Official US BLS data API is active.' : ''}</p>
      ${list.map(e => `<div class="fcrow"><div><b>${esc(e.title)}</b> <span class="chip ${e.imp}">${IMP[e.imp]}</span><div class="meta">${esc(fmt(e.t))}${e.period ? ' · ' + esc(e.period) : ''}${e.forecast_by ? ' · forecast: ' + esc(e.forecast_by) : ''}</div></div>
        ${ins ? `<div class="ins"><label>Forecast${e.unit ? ' (' + esc(e.unit) + ')' : ''}<input inputmode="decimal" data-fv="forecast" data-id="${e.id}" value="${e.forecast != null ? e.forecast : ''}"></label><label>Previous<input inputmode="decimal" data-fv="prev" data-id="${e.id}" value="${e.prev != null ? e.prev : ''}"></label><label>Actual<input inputmode="decimal" data-fv="actual" data-id="${e.id}" value="${e.actual != null ? e.actual : ''}" ${t < e.t ? 'disabled title="After the release"' : ''}></label></div>
          <label class="meta">Where the forecast comes from<input class="note" data-fnote="${e.id}" value="${esc(e.forecast_note || '')}" placeholder="For example: average of published bank previews"></label>`
        : `<div class="meta">Forecast <b>${val(e, e.forecast)}</b> · previous <b>${val(e, e.prev)}</b> · actual <b>${t >= e.t ? val(e, e.actual) : '—'}</b>${e.forecast_note ? ' · ' + esc(e.forecast_note) : ''}</div>`}</div>`).join('') || '<p class="empty">No data releases in the next three weeks.</p>'}
      <p class="hint">Units: % is the month-on-month change unless the release says otherwise; jobs are thousands of jobs added. Every change is logged with its source.</p></div>`;
  }

  /* ── Pro: coverage and sources ── */
  function renderData() {
    const groups = {};
    Object.values(D.cov).filter(c => c.status !== 'na').forEach(c => { (groups[c.group || 'Other'] = groups[c.group || 'Other'] || []).push(c); });
    const cnt = s => Object.values(D.cov).filter(c => c.status === s).length;
    const src = (D.status && D.status.sources) || {}, hl = D.health || (D.status && D.status.health) || {};
    return `<div class="card"><h2>Coverage</h2><p class="meta">Live calendar covers all 9 major currencies (USD, EUR, GBP, JPY, AUD, CAD, CHF, NZD, CNY). ${cnt('main')} markets have their main scheduled news covered, ${cnt('partial')} are partly covered and ${cnt('none')} are not covered yet. Synthetic indices (${cnt('na')}) are left out: news doesn't move them.</p>
      <div class="scroll"><table class="covt"><thead><tr><th>Market</th><th>Status</th><th>What's missing</th></tr></thead><tbody>${Object.keys(groups).sort().map(g => `<tr><td colspan="3" class="meta" style="font-weight:800">${esc(g)}</td></tr>` +
        groups[g].sort((a, b) => a.label.localeCompare(b.label)).map(c => `<tr><td>${esc(c.label)}</td><td><span class="chip ${c.status === 'main' ? 'ok' : c.status === 'partial' ? 'perm' : 'hi'}">${{main: 'Main news', partial: 'Partly', none: 'Not yet'}[c.status]}</span></td><td class="meta">${c.missing.length ? esc(c.missing.map(x => D.needNames[x] || x).join(', ')) : '—'}</td></tr>`).join('')).join('')}</tbody></table></div></div>
      <div class="card"><h2>Sources and what we may do with them</h2><div class="scroll"><table><thead><tr><th>Source</th><th>Rights</th><th>Drives warnings</th></tr></thead><tbody>${Object.values(src).map(s => `<tr><td><b>${esc(s.name)}</b></td><td class="meta">${esc(s.rights)}</td><td>${s.drives ? 'Yes' : 'No'}</td></tr>`).join('')}</tbody></table></div>
      <h3>Feed health</h3><ul class="dl">${Object.keys(hl).length ? Object.entries(hl).map(([k, v]) => `<li><b>${esc(k)}</b>: ${v.misses ? `<span class="neg">${v.misses} missed check${v.misses > 1 ? 's' : ''}</span> (${esc(v.err || '')})` : v.ok_at ? 'working, last checked ' + esc(fmt(v.ok_at)) : 'not checked yet'}</li>`).join('') : '<li>Not checked yet.</li>'}</ul>
      <p class="hint">Calendar built ${esc(D.status && D.status.calendarBuilt || '')} from each publisher's schedule; it runs to ${D.status && D.status.coversUntil ? esc(fmt(D.status.coversUntil)) : '—'}. ${D.status && D.status.blsApi ? 'BLS data API: on.' : 'BLS data API: off (results are entered by your instructor).'}</p></div>`;
  }

  /* ── Learn (Simple) ── */
  function renderLearn() {
    return `<div class="card learn"><h2>Learn: news in plain words</h2>
      <h3>1. Prices already expect the news</h3><p>Before a release, traders guess the number (the forecast) and prices move to match that guess.</p>
      <h3>2. Surprises move prices</h3><p>When the real number is different from the forecast, prices adjust, sometimes very fast. A number that matches the forecast often changes little.</p>
      <h3>3. Interest rates are behind most of it</h3><p>Higher-than-expected inflation usually means higher interest rates. That tends to strengthen the currency and weigh on gold and shares. Lower inflation tends to do the opposite.</p>
      <h3>4. Plan before, not during</h3><p>Prices can jump past your stop in seconds around big news. Decide your plan before the news, and keep your news pause.</p>
      <h3>A real example: the Fed, 9 December 2026</h3><p>The Fed raised interest rates by 0.25 points, as expected. Officials also signalled about two more rises in 2027, but bond traders had already expected about that, so prices moved only a little. The surprise matters, not the headline.</p>
      <h3>Words to know</h3><div class="gls">${Object.values(GLOSS).map(([x, d]) => `<div><b>${x}</b>${d}</div>`).join('')}</div>
      <p class="hint" style="margin-top:12px">Education, not advice to buy or sell.</p></div>`;
  }

  function renderBoard() {
    const b = q('board');
    b.innerHTML = ST.tab === 'news' ? (ST.mode === 'simple' ? newsSimple() : newsPro()) : ST.tab === 'rules' ? renderRules() : ST.tab === 'learn' ? renderLearn()
      : ST.tab === 'forecasts' ? renderForecasts() : ST.tab === 'data' ? renderData() : renderEvents();
  }
  function sideEvent(m, t) {
    if (ST.open) {
      const sel = D.events.find(e => e.id === ST.open);
      if (sel) return sel;
    }
    const r = riskLabel(m, t);
    return r.ev || rel(m).filter(e => e.t > t && e.imp !== 'lo').sort((a, b) => a.t - b.t)[0] || rel(m).filter(e => e.t > t).sort((a, b) => a.t - b.t)[0] || null;
  }
  function renderSide() {
    const el = q('side'); if (!el) return;
    if (!wide()) { el.innerHTML = ''; return; }
    const m = curMkt(), L = label(m), t = now(), c = cov(m), e = sideEvent(m, t);
    if (!c || c.status === 'na' || c.status === 'none') {
      el.innerHTML = `<div class="sd"><h3>${esc(L)}</h3><p class="sd-big">${esc(riskLabel(m, t).text || '')}</p></div>`; return;
    }
    let h = '';
    // 1. what the next release usually means here, and how much it has moved it
    if (e) {
      const sideItem = {cur: [e.cur], topics: [e.kind], title: short(e), ev: e};
      const means = meansFor(sideItem, m), u = usualOf(e, m), n = normalOf(m, e.t);
      const last = D.events.filter(x => x.series === e.series && x.t < t && x.reactions && x.reactions[m]).sort((a, b) => b.t - a.t)[0];
      const rx = last ? done(last.reactions[m], last, t) : null;
      h += `<div class="sd"><h3><span class="sd-ai">A</span>What it means for ${esc(L)}</h3>
        <p class="sd-for">${esc(cap(short(e)))} · ${esc(fmt(e.t))}</p>
        <p class="sd-big">${esc(means || `${cap(short(e))} is ${IMP[e.imp].toLowerCase()}-impact news for the ${esc(e.cur)}. PROTrader has no plain rule for how it moves ${L}, so trade your chart plan.`)}</p>
        ${renderScenarios(sideItem, m)}
        ${rx && Object.keys(rx).length ? spark(rx) + `<p class="hint">Last time (${esc(last.period || fmt(last.t))}): measured from Deriv prices after the release.</p>` : ''}
        <div class="sd-stats"><div><small>Usual move, first 15 min</small><b>${u.median != null ? u.median.toFixed(2) + '%' : '—'}</b></div><div><small>Versus a normal 15 min</small><b>${u.median != null && n ? (u.median / n).toFixed(1) + '×' : '—'}</b></div><div><small>Releases measured</small><b>${u.n || 0}</b></div></div>
        ${u.median == null ? `<p class="hint">PROTrader measures every release and shows the usual move after 3.</p>` : ''}</div>`;
      // 2. my plan for it
      if (e.t > t) {
        const pl = D.prefs.plans[e.id];
        h += `<div class="sd plan"><h3>My plan for ${esc(short(e))}</h3>${ACTIONS.map(([v, x]) => `<label class="opt"><input type="radio" name="spl-${e.id}" data-plan="${e.id}" data-pk="act" value="${v}" ${(pl ? pl.act : 'out') === v ? 'checked' : ''}> ${x}</label>`).join('')}
          <button class="btn pri sd-save" data-saveplan="${e.id}">${pl ? 'Update my plan' : 'Save my plan'}</button>${pl ? '<span class="saved">Saved.</span>' : ''}</div>`;
      }
    }
    // 3. live market sessions (Sydney, Tokyo, London, New York)
    h += renderSessionsCard();
    // 4. what is covered for this market
    const src = (D.status && D.status.sources) || {};
    h += `<div class="sd"><h3>Coverage for ${esc(L)}</h3><div class="sd-cov">${(c.covered || []).map(x => `<div><span>${esc(D.needNames[x] || x)}</span><span class="ok">✓ Covered</span></div>`).join('')}${(c.missing || []).map(x => `<div><span>${esc(D.needNames[x] || x)}</span><span class="no">Not yet</span></div>`).join('')}</div>
      <p class="hint">Sources: ${Object.values(src).map(x => esc(String(x.name || '').replace(' (dates from the ECB statistical calendar)', ''))).filter(Boolean).join(', ') || 'official publishers'}.</p></div>`;
    el.innerHTML = h;
  }
  let _wasWide = null;
  function render() {
    const r = root(); if (!r || r.hidden) return;
    _wasWide = wide();
    renderTop(); (ST.mode === 'simple' ? renderLight : renderHero)(); renderBoard(); renderSide();
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', () => { if (_wasWide !== null && wide() !== _wasWide) render(); });

  /* ── saving ── */
  async function savePrefs(extra) {
    if (D.status && D.status.signedIn) {
      try { const r = await getJSON('/api/events/prefs', {method: 'POST', body: JSON.stringify(Object.assign({policy: D.prefs.policy}, extra || {}))}); if (r && r.policy) { D.prefs.policy = r.policy; D.prefs.plans = r.plans || D.prefs.plans; } }
      catch (_) { toast('Could not save. Check your connection.'); }
    } else { lsSet(LS.policy, D.prefs.policy); lsSet(LS.plans, D.prefs.plans); }
  }
  function listen(id) {
    const it = allItems().find(x => x.id === id), txt = it ? `${it.title}. ${plainOf(it) || ''}` : '';
    try { if (txt && 'speechSynthesis' in window && window.SpeechSynthesisUtterance) { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(txt); u.lang = 'en-GB'; speechSynthesis.speak(u); return toast('Reading it aloud on this device. Nothing is recorded.'); } } catch (_) {}
    toast('Reading aloud is not available in this browser.');
  }

  /* ── events ── */
  const _draft = {};
  function onClick(ev) {
    const t0 = ev.target;
    if (t0.closest('[data-hideintro]')) { ev.preventDefault(); ST.intro = false; lsSet(LS.intro, true); return render(); }
    if (!t0.closest('button,a,input,select,label,details') && !t0.closest('[data-stop]')) { const e = t0.closest('[data-ev]'); if (e) { ST.open = ST.open === e.dataset.ev ? null : e.dataset.ev; renderBoard(); renderSide(); return; } }
    const b = t0.closest('button'); if (!b) return;
    const d = b.dataset;
    if (d.evxclose) return EVX.close();
    if (d.mode) { ST.mode = d.mode; lsSet(LS.mode, ST.mode); return render(); }
    if (d.tab) { ST.tab = d.tab; return render(); }
    if (d.gl) { root().querySelectorAll('.glpop').forEach(x => x.remove()); const [ti, de] = GLOSS[d.gl]; const p = document.createElement('div'); p.className = 'glpop'; p.setAttribute('role', 'dialog'); p.innerHTML = `<button aria-label="Close" data-glclose="1">✕</button><b>${esc(ti)}</b><p>${esc(de)}</p>`; root().appendChild(p); return; }
    if (d.glclose) { b.closest('.glpop').remove(); return; }
    if (d.openev) { ST.tab = 'events'; ST.open = d.openev; render(); const el = root().querySelector(`[data-ev="${d.openev}"]`); if (el) el.scrollIntoView({behavior: 'smooth', block: 'start'}); return; }
    if (d.saveplan) {
      const id = d.saveplan, pl = Object.assign({act: 'out'}, D.prefs.plans[id] || {}, _draft[id] || {});
      D.prefs.plans[id] = pl; delete _draft[id];
      savePrefs({plan: Object.assign({event: id}, pl)}).then(() => { toast('Plan saved.'); render(); });
      return;
    }
    if (d.nf) { ST.nf[d.nf] = !ST.nf[d.nf]; return renderBoard(); }
    if (d.nopen) { ST.nOpen = ST.nOpen === d.nopen ? null : d.nopen; return renderBoard(); }
    if (d.nmore) { ST.nMore = ST.nMore === d.nmore ? null : d.nmore; return renderBoard(); }
    if (d.listen) return listen(d.listen);
    if (d.ef) {
      const k = d.ef, v = d.v;
      if (k === 'scope') ST.ef.scope = v;
      else if (k === 'range') ST.ef.range = v;
      else if (k === 'imp') ST.ef.imp = ST.ef.imp.includes(v) ? ST.ef.imp.filter(x => x !== v) : ST.ef.imp.concat(v);
      else if (k === 'cur') {
        if (v === 'ALL') ST.ef.curs = [];
        else ST.ef.curs = ST.ef.curs.includes(v) ? ST.ef.curs.filter(x => x !== v) : ST.ef.curs.concat(v);
      }
      return renderBoard();
    }
    if (d.alertCfg) { if (typeof window !== 'undefined' && window.NOTIFY && typeof window.NOTIFY.open === 'function') window.NOTIFY.open('news'); return; }
    if (d.alert) {
      const id = d.alert;
      if (typeof window !== 'undefined' && window.ALERT_ENGINE && typeof window.ALERT_ENGINE.unlock === 'function') window.ALERT_ENGINE.unlock();
      if (D.alerts[id]) { delete D.alerts[id]; toast('Event alert removed.'); }
      else {
        D.alerts[id] = true;
        const pre = newsPreMin();
        toast(pre > 0 ? `🔔 Alert armed: ${pre}m before, exact release & actual.` : '🔔 Alert armed: exact release & actual drop.');
        try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); } catch (_) {}
      }
      lsSet(LS.alerts, D.alerts);
      scheduleReleaseTimers();
      checkEventAlerts();
      if (typeof window !== 'undefined' && window.NOTIFY && typeof window.NOTIFY.syncAlerts === 'function') window.NOTIFY.syncAlerts(true);
      return renderBoard();
    }
    if (d.pf) { const k = d.pf, v = d.v; if (k === 'scope') ST.pf.scope = v; else ST.pf[k] = ST.pf[k].includes(v) ? ST.pf[k].filter(x => x !== v) : ST.pf[k].concat(v); return renderBoard(); }
    if (d.pfreset) { ST.pf = {scope: 'mkt', topics: [], imp: [], src: [], q: '', sort: ST.pf.sort}; return renderBoard(); }
  }
  function onChange(ev) {
    const t0 = ev.target, d = t0.dataset || {};
    if (d.k === 'msel') { ST.mkt = t0.value === ((typeof S !== 'undefined' && S && S.sym) || '') ? null : t0.value; ST.open = null; return render(); }
    if (d.hionly) { ST.hiOnly = t0.checked; return renderBoard(); }
    if (d.k === 'nsort') { ST.pf.sort = t0.value; const f = q('nfeed'); if (f) f.innerHTML = feedPro(); return; }
    if (d.plan) { _draft[d.plan] = Object.assign(_draft[d.plan] || {}, {[d.pk]: t0.value}); return; }
    if (d.pol) { const v = t0.value; D.prefs.policy = Object.assign({}, pol(), {[d.pol]: d.pol === 'thr' || d.pol === 'action' ? v : +v}); savePrefs(); refreshAll(); return; }
    if (d.fv || d.fnote) {
      const id = d.fv ? d.id : d.fnote, row = root().querySelector(`[data-fv="forecast"][data-id="${id}"]`);
      const field = d.fv || 'forecast', value = d.fv ? t0.value.trim() : (row ? row.value.trim() : '');
      if (value !== '' && !Number.isFinite(+value)) { toast('That is not a number.'); return; }
      const note = (root().querySelector(`[data-fnote="${id}"]`) || {}).value || '';
      getJSON('/api/events/value', {method: 'POST', body: JSON.stringify({id, field, value: value === '' ? null : +value, note})})
        .then(() => { toast('Saved.'); return load(false); }).catch(() => toast('Could not save. Only an instructor can enter these.'));
    }
  }
  function onInput(ev) {
    const t0 = ev.target, d = t0.dataset || {};
    if (d.k === 'nq') { ST.pf.q = t0.value; const f = q('nfeed'); if (f) f.innerHTML = feedPro(); }
    if (d.plan && t0.type === 'text') _draft[d.plan] = Object.assign(_draft[d.plan] || {}, {[d.pk]: t0.value});
  }
  document.addEventListener('keydown', ev => {
    const r = root(); if (!r || r.hidden) return;
    if (ev.key === 'Escape') { if (r.querySelector('.glpop')) r.querySelectorAll('.glpop').forEach(x => x.remove()); else EVX.close(); }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches && ev.target.matches('[data-ev]')) { ev.preventDefault(); ST.open = ST.open === ev.target.dataset.ev ? null : ev.target.dataset.ev; renderBoard(); renderSide(); }
  });

  /* ── the chip, the ORACLE note and the order ticket ── */
  const NEWS_ICO = window.PTI.rail('news');
  /* The status lives where there is room: the workspace bar on a computer, the sheet's tab row on a phone. */
  function chip() {
    const ws = document.getElementById('evxWsBtn'), dk = document.getElementById('evxDock');
    const m = curMkt(), cv = cov(m);
    if (ws) ws.hidden = !D.on;
    if (!D.on || !cv || cv.status === 'na') {
      if (ws) { ws.className = 'evx-ws'; ws.innerHTML = `${NEWS_ICO}<span class="ws-lbl">News</span>`; ws.title = 'News and events'; ws.setAttribute('aria-label', 'News and events'); }
      if (dk) dk.hidden = true;
      { const sm = document.getElementById('evxSum'); if (sm) sm.hidden = true; }
      return;
    }
    const t = now(), r = riskLabel(m, t), e = r.ev, cls = r.partial && r.cls === 'calm' ? 'none' : r.cls;
    const txt = r.cls === 'none' ? 'News: not covered' : r.cls === 'win' ? `News pause \u00b7 ${e ? hhmm(e.t) : ''}` : r.cls === 'react' ? 'News: settling' : r.cls === 'elev' || r.cls === 'sched' ? `News ${e ? (dayKey(e.t) === dayKey(t) ? hhmm(e.t) : dayOf(e.t)) : ''}` : r.partial ? 'News: partly covered' : 'News: calm';
    const shortTxt = r.cls === 'win' ? 'Wait' : r.cls === 'react' ? 'Settling' : (r.cls === 'elev' || r.cls === 'sched') && e && dayKey(e.t) === dayKey(t) ? hhmm(e.t) : 'News';
    const aria = `News and events for ${label(m)}: ${txt}`;
    const when = ['win', 'sched', 'elev'].includes(r.cls) && e && dayKey(e.t) === dayKey(t) ? hhmm(e.t) : '';
    if (ws) { ws.className = 'evx-ws ' + cls; ws.innerHTML = `${NEWS_ICO}<i></i>${when ? `<b class="evx-t">${when}</b>` : ''}<span class="ws-lbl">${esc(txt)}</span>`; ws.setAttribute('aria-label', aria); ws.title = `${txt} (${label(m)})`; }
    const sm = document.getElementById('evxSum'); if (sm) { sm.hidden = !['win', 'react', 'elev'].includes(cls); sm.className = 'evx-sum evx-bstab ' + cls; sm.setAttribute('aria-label', aria); sm.title = txt; }
    if (dk) { dk.hidden = false; dk.className = 'bstab evx-bstab ' + cls; dk.innerHTML = `<i></i>${esc(shortTxt)}`; dk.setAttribute('aria-label', aria); }
  }
  function oracleNote() {
    const box = document.getElementById('evxOracle'); if (!box) return;
    const m = (typeof S !== 'undefined' && S && S.sym) || '', c = cov(m);
    if (!D.on || !c || c.status === 'na') { box.innerHTML = ''; return; }
    const t = now(), r = riskLabel(m, t), e = r.ev;
    if (r.cls === 'none') { box.innerHTML = `<b>News context:</b> ${esc(c.text)}`; return; }
    if (!e || r.cls === 'calm') { box.innerHTML = ''; return; }
    const when = t < e.t ? `at ${hhmm(e.t)}${dayKey(e.t) !== dayKey(t) ? ' ' + dayOf(e.t) : ''} (in ${hm(e.t - t)})` : `${hm(t - e.t)} ago`;
    box.innerHTML = `<b>News context:</b> ${esc(cap(short(e)))} ${esc(when)}${r.cls === 'win' ? ', inside your news pause' : ''}. The analysis is unchanged; a release can overrun its levels. ${e.forecast != null && t < e.t ? `Forecast ${esc(val(e, e.forecast))}: decide now what you'll do if it's higher, lower or as expected.` : ''}`;
  }
  /* Re-render the ticket only when its news box would change: OT.render also re-sizes an automatic lot. */
  function refreshAll() {
    chip(); oracleNote(); render();
    const box = document.getElementById('otEvents');
    if (!D.on || !box || typeof OT === 'undefined' || !OT || typeof OT.render !== 'function' || typeof S === 'undefined' || !S) return;
    try {
      const g = EVX.ticket(S.sym, S.riskPct), want = g && g.show ? g.html : '';
      if ((box.style.display === 'none') === !!(g && g.show) || (want && box._h !== want)) OT.render();
    } catch (_) {}
  }

  const EVX = window.EVX = {
    on: false, _now: null,
    open(tab) { if (!D.on) return; const r = ensureRoot(); if (tab) ST.tab = tab; ST.mkt = null; r.hidden = false; document.documentElement.style.overflow = 'hidden'; render(); load(false); },
    close() { const r = root(); if (r) r.hidden = true; document.documentElement.style.overflow = ''; try { speechSynthesis.cancel(); } catch (_) {} },
    /* What the order ticket shows for a new order on `sym`, and whether the rule holds it. */
    ticket(sym, riskPct) {
      if (!D.on) return {show: false};
      const c = cov(sym); if (!c || c.status === 'na') return {show: false};
      const t = now(), r = riskLabel(sym, t), e = r.ev, P = pol(), key = `${sym}|${e ? e.id : ''}`;
      if (ST.tickKey !== key) { ST.tickKey = key; ST.ticked = false; }
      const lines = [];
      let block = false, msg = '', title = '';
      if (r.cls === 'none') { title = 'News not covered yet'; lines.push(`${c.text} Check the calendar yourself before you trade.`); }
      else if (r.cls === 'win' && e) {
        title = `News pause: ${cap(short(e))} ${t < e.t ? 'at ' + hhmm(e.t) : hm(t - e.t) + ' ago'}`;
        lines.push(`Your rule: ${pauseTxt(e)}.`);
        if (P.action === 'warn') lines.push('You can still send this order; it will be recorded as breaking your rule.');
        if (P.action === 'block') { block = true; msg = `Your news pause blocks new orders until ${hhmm(e.t + P.after * 60)}. Closing or protecting open trades still works.`; lines.push(msg); }
        if (P.action === 'tick' && !ST.ticked) { block = true; msg = 'Tick the news-pause box to send this order.'; }
      } else if (r.cls === 'react' && e) { title = 'Prices are still settling'; lines.push(`${cap(short(e))} came out at ${hhmm(e.t)}. Look for calmer candles before a new trade.`); }
      else if (e && e.t > t && e.t - t <= 7200 && highEnough(e)) { title = `Big news at ${hhmm(e.t)}`; lines.push(`${cap(short(e))} in ${hm(e.t - t)}. Your pause starts at ${hhmm(e.t - P.before * 60)}.`); }
      const today = rel(sym).filter(highEnough).some(x => dayKey(x.t) === dayKey(t));
      if (today && P.evMax < 1 && Number.isFinite(+riskPct) && +riskPct > P.evMax) lines.push(`Big-news day: your rule says at most ${P.evMax}% per trade; this order risks ${(+riskPct).toFixed(2).replace(/\.?0+$/, '')}%.`);
      if (r.partial && lines.length) lines.push(c.text);
      if (!lines.length && !(r.cls === 'win' && P.action === 'tick')) return {show: false};
      const tick = r.cls === 'win' && P.action === 'tick' ? `<label class="evx-tick"><input type="checkbox" data-evx-tick="1" ${ST.ticked ? 'checked' : ''}> I know big news is inside my pause and want to trade anyway.</label>` : '';
      return {show: true, block, msg, cls: r.cls, inWindow: r.cls === 'win', event: e ? e.id : null,
        html: `<b class="t">${esc(title || 'News')}</b>${lines.map(x => `<div>${esc(x)}</div>`).join('')}${tick}<div class="hint"><button type="button" class="evx-more" onclick="window.EVX&&EVX.open('events')">Open news and events</button></div>`};
    },
    /* The next big release for a market, for the workspace messages. Reads only. */
    nextBig(sym) { if (!D.on) return null; const t = now(), e = riskLabel(sym, t).ev; return e && e.t > t ? {id: e.id, at: e.t * 1000, name: cap(short(e))} : null; },
    setTick(v) { ST.ticked = !!v; },
    policy: () => pol(),
    /* Record a new order with the news around it: inside the pause or not, rule kept or broken. */
    onOrder(info) {
      try {
        if (!D.on || !info || !info.sym) return;
        const c = cov(info.sym); if (!c || c.status === 'na' || c.status === 'none') return;
        const t = now(), r = riskLabel(info.sym, t), P = pol();
        const near = rel(info.sym).filter(highEnough).filter(e => Math.abs(t - e.t) <= 86400).sort((a, b) => Math.abs(t - a.t) - Math.abs(t - b.t))[0];
        const row = {market: info.sym, inWindow: r.cls === 'win', kept: r.cls !== 'win', event: (r.cls === 'win' ? r.ev : near) ? (r.cls === 'win' ? r.ev : near).id : undefined,
          minutes: (r.cls === 'win' ? r.ev : near) ? Math.round((t - (r.cls === 'win' ? r.ev : near).t) / 60) : undefined, side: info.side, account: info.account, action: P.action,
          decisionId: info.decisionId || undefined, riskPct: info.riskPct};
        D.prefs.log = [Object.assign({t}, row)].concat(D.prefs.log || []).slice(0, 500);
        if (D.status && D.status.signedIn) getJSON('/api/events/log', {method: 'POST', body: JSON.stringify(row)}).catch(() => {});
        else lsSet(LS.log, D.prefs.log);
        if (info.decisionId && window.ProTraderDNA && typeof ProTraderDNA.addEvent === 'function') ProTraderDNA.addEvent(info.decisionId, 'news_context', row).catch(() => {});
        ST.ticked = false;
      } catch (_) {}
    },
    refresh: refreshAll, reload: () => load(true), checkPulse,
    armedIds: () => Object.keys(D.alerts || {}).filter(k => D.alerts[k]),
    syncTimers: () => { checkEventAlerts(); scheduleReleaseTimers(); },
    _checkAlerts: checkEventAlerts,
    _state: () => ({D, ST}), _riskLabel: riskLabel, _whyMoving: whyMoving, _meansFor: meansFor, _scenarios: scenarioProjections,
  };

  function boot() {
    if (!document.getElementById('evxChipCss')) {
      const st = document.createElement('style');
      st.id = 'evxChipCss';
      st.textContent = XCSS;
      document.head.appendChild(st);
    }
    const tabs = document.querySelector('.bstrip-tabs');
    if (tabs && !document.getElementById('evxDock')) {
      const b = document.createElement('button'); b.type = 'button'; b.id = 'evxDock'; b.className = 'bstab evx-bstab'; b.hidden = true;
      b.addEventListener('click', ev => { ev.stopPropagation(); EVX.open(); });
      tabs.appendChild(b);
    }
    const sum = document.getElementById('mDockSum');   // with the panel tucked away its News light is out of sight, so a caution shows in the row that stays
    if (sum && !document.getElementById('evxSum')) {
      const b = document.createElement('button'); b.type = 'button'; b.id = 'evxSum'; b.className = 'evx-sum evx-bstab'; b.hidden = true; b.innerHTML = '<i></i>';
      b.addEventListener('click', ev => { ev.stopPropagation(); EVX.open(); });
      sum.insertBefore(b, document.getElementById('dxChip') || sum.querySelector('.m-jnl-btn'));
    }
    const ws = document.getElementById('wsBar');
    if (ws && !document.getElementById('evxWsBtn')) {
      const b = document.createElement('button'); b.type = 'button'; b.id = 'evxWsBtn'; b.className = 'evx-ws'; b.innerHTML = NEWS_ICO + '<span class="ws-lbl">News</span>'; b.hidden = true;
      b.addEventListener('click', () => EVX.open());
      ws.insertBefore(b, ws.querySelector('[data-go=mtf]'));
    }
    const op = document.getElementById('oraclePane');
    if (op && !document.getElementById('evxOracle')) { const d = document.createElement('div'); d.id = 'evxOracle'; op.insertBefore(d, op.firstChild); }
    document.addEventListener('change', ev => { if (ev.target && ev.target.matches && ev.target.matches('[data-evx-tick]')) { EVX.setTick(ev.target.checked); if (typeof OT !== 'undefined' && OT.render) OT.render(); } });
    load(true);
    if (typeof window !== 'undefined' && window.ALERT_ENGINE && typeof window.ALERT_ENGINE.onChange === 'function') {
      window.ALERT_ENGINE.onChange(() => { scheduleReleaseTimers(); checkEventAlerts(); });
    }
    let lastSym = null;
    setInterval(() => { if (document.hidden || !D.on) return; const s = (typeof S !== 'undefined' && S && S.sym) || null; if (s !== lastSym) { lastSym = s; chip(); oracleNote(); } }, 2000);
    setInterval(() => {
      if (document.hidden || !D.on) return;
      const r = root();
      if (r && !r.hidden) {
        const clk = r.querySelector('[data-k="liveClk"]');
        if (clk) clk.textContent = liveClockText();
      }
    }, 1000);
    setInterval(() => { if (document.hidden || !D.on) return; chip(); oracleNote(); const r = root(); if (r && !r.hidden) render(); }, 30000);
    // Adaptive live auto-refresh: check lightweight /api/events/pulse every 10s near releases / 20s when News is open / 60s in background
    let _pulseTick = 0;
    setInterval(() => {
      if (!D.on) return;
      checkEventAlerts();
      if (document.hidden) return;
      _pulseTick++;
      const r = root(), isOpen = !!(r && !r.hidden);
      if (D.nearRelease) { checkPulse(); return; }
      if (isOpen && _pulseTick % 2 === 0) { checkPulse(); return; }
      if (_pulseTick % 6 === 0) checkPulse();
    }, 10000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && D.on) { checkEventAlerts(); checkPulse(); } });
    setInterval(() => { if (!document.hidden && D.on) load(true); }, 900000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
