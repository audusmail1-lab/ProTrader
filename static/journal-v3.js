/* PROTrader journal: a calendar of closed trades, stats, Habits (Decision DNA checks on every
   closed trade, priced in R and money with a luck test) and Coach. Read-only with respect to trading:
   nothing here places, changes or closes an order. Built from the verified preview (11 Dec 2026). */
(function () {
  'use strict';
  if (window.JV3) return;
  const CSS = "#jv3{color-scheme:dark;--brand:#05443a;--deep:#03362e;--card:#ffffff;--ink:#15211e;--ink2:#5d6b67;--line:rgba(21,33,30,.12);--mint:#c9f2dc;--up:#089981;--down:#f23645;--paper:#fde7bb;--demo:#bfe3ff;--real:#ffd0cc;--wash:#f3f6f5;--t1:#ffffff;--t2:rgba(255,255,255,.78);--t3:rgba(255,255,255,.6)}#jv3 *{box-sizing:border-box;min-width:0}#jv3,#jv3{background:var(--brand)}#jv3{margin:0;color:var(--t1);font:15px/1.5 Inter,system-ui,-apple-system,\"Segoe UI\",sans-serif;overflow-x:clip;-webkit-font-smoothing:antialiased}#jv3 button,#jv3 select,#jv3 textarea{font:inherit;color:inherit}#jv3 button{cursor:pointer}#jv3 .wrap{max-width:1240px;margin:0 auto;padding-left:max(4vw,16px,env(safe-area-inset-left,0px));padding-right:max(4vw,16px,env(safe-area-inset-right,0px))}#jv3 header.top{padding-block:18px 6px}#jv3 .titlerow{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:10px 18px}#jv3 h1{font-size:clamp(30px,5vw,40px);line-height:1.05;letter-spacing:-.02em;margin:0;font-weight:800}#jv3 .sample{font-size:13px;color:var(--t3);margin:6px 0 0}#jv3 .accts{display:flex;flex-wrap:wrap;gap:6px}#jv3 .acct{border:0;border-radius:999px;padding:7px 12px;font-size:13px;font-weight:700;background:rgba(255,255,255,.1);color:var(--t2);box-shadow:inset 0 0 0 1px rgba(255,255,255,.16)}#jv3 .acct[aria-pressed=true].paper{background:var(--paper);color:#3b2a06;box-shadow:none}#jv3 .acct[aria-pressed=true].ctrader-demo{background:var(--demo);color:#0b2a4a;box-shadow:none}#jv3 .acct[aria-pressed=true].ctrader-live{background:var(--real);color:#5a0e0e;box-shadow:none}#jv3 .acct[aria-pressed=true].all{background:var(--mint);color:var(--brand);box-shadow:none}#jv3 .tabs{display:flex;flex-wrap:wrap;gap:4px;margin-top:14px;border-bottom:1px solid rgba(255,255,255,.12);overflow:visible}@media(max-width:480px){#jv3 .tab{padding:8px 9px;font-size:13px}#jv3 .monthbar{flex-wrap:wrap}}#jv3 .tab{border:0;background:none;color:var(--t2);font-weight:700;padding:10px 12px 11px;position:relative}#jv3 .tab[aria-selected=true]{color:#fff}#jv3 .tab[aria-selected=true]::after{content:\"\";position:absolute;left:10px;right:10px;bottom:-1px;height:3px;border-radius:3px;background:var(--mint)}#jv3 .tab b{font-size:11px;background:#fff;color:var(--brand);border-radius:999px;padding:1px 6px;margin-left:4px}#jv3 main{padding-block:14px 28px}#jv3 .grid{display:grid;gap:16px}@media(min-width:960px){#jv3 .grid{grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);align-items:start}#jv3 .side{position:sticky;top:12px}}#jv3 .card{background:var(--card);color:var(--ink);border-radius:24px;padding:16px;box-shadow:0 10px 30px rgba(0,0,0,.18)}#jv3 .monthbar{display:flex;align-items:center;justify-content:space-between;gap:8px}#jv3 .monthbar h2{font-size:19px;margin:0;letter-spacing:-.01em}#jv3 .nav{width:40px;height:40px;border-radius:12px;border:1px solid var(--line);background:#fff;font-size:18px;font-weight:700;color:var(--ink)}#jv3 .nav:disabled{opacity:.3;cursor:default}#jv3 .unit{display:flex;border:1px solid var(--line);border-radius:12px;overflow:hidden}#jv3 .unit button{border:0;background:#fff;padding:8px 11px;font-weight:700;font-size:13px;color:var(--ink2)}#jv3 .unit button[aria-pressed=true]{background:var(--brand);color:#fff}#jv3 .sum{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 14px;margin:14px 0 12px;padding:12px 0;border-block:1px solid var(--line)}#jv3 .sum .big{grid-column:1/-1}@media(min-width:600px){#jv3 .sum{grid-template-columns:minmax(0,1.6fr) repeat(4,minmax(0,1fr))}#jv3 .sum .big{grid-column:auto}}#jv3 .sum div span{display:block;font-size:12px;color:var(--ink2)}#jv3 .sum div b{font-size:17px;white-space:nowrap}@media(max-width:420px){#jv3 .sum div b{font-size:15px}#jv3 .sum div span{font-size:11px}}#jv3 .sum .big b{font-size:24px;letter-spacing:-.02em}#jv3 .pos{color:var(--up)}#jv3 .neg{color:var(--down)}#jv3 .filters{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}#jv3 .filters select{appearance:none;border:1px solid var(--line);background:var(--wash) url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%235d6b67' stroke-width='1.6'/%3E%3C/svg%3E\") no-repeat right 9px center;border-radius:999px;padding:7px 26px 7px 11px;font-size:13px;font-weight:600;color:var(--ink);max-width:100%}#jv3 .filters select.on{background-color:var(--mint);border-color:var(--mint);color:var(--brand)}#jv3 .clear{border:0;background:none;color:var(--up);font-weight:700;font-size:13px;padding:6px}#jv3 .cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}@media(min-width:960px){#jv3 .cal{grid-template-columns:repeat(7,minmax(0,1fr)) minmax(0,1.15fr);gap:6px}}#jv3 .dow{font-size:11px;font-weight:700;color:var(--ink2);text-align:center;padding-bottom:2px}#jv3 .dow.wk{display:none}@media(min-width:960px){#jv3 .dow.wk{display:block}}#jv3 .day{position:relative;border:0;border-radius:11px;background:var(--wash);color:var(--ink);min-height:58px;padding:4px 4px 5px;text-align:left;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden}@media(min-width:600px){#jv3 .day{aspect-ratio:auto;min-height:78px;padding:7px 8px 8px}}#jv3 .day .d{font-size:11px;font-weight:700;color:var(--ink2)}#jv3 .day .v{display:block;font-size:11px;font-weight:800;letter-spacing:-.03em;white-space:nowrap;line-height:1.1;overflow:hidden}@media(min-width:600px){#jv3 .day .v{font-size:15px}}#jv3 .day .n{display:none;font-size:11px;color:inherit;opacity:.8}@media(min-width:600px){#jv3 .day .n{display:block}}#jv3 .ticks{display:flex;gap:2px;height:4px;margin-top:3px}#jv3 .ticks i{flex:0 0 auto;width:5px;border-radius:2px;background:var(--up)}#jv3 .ticks i.l{background:var(--down)}#jv3 .ticks i.f{background:#9aa6a2}#jv3 .ticks em{font-style:normal;font-size:9px;line-height:4px;font-weight:800}#jv3 .day.out{background:transparent;color:transparent;pointer-events:none}#jv3 .day.out .d{color:rgba(21,33,30,.25)}#jv3 .day.p1{background:#e1f5ef}#jv3 .day.p2{background:#b4e8d7}#jv3 .day.p3{background:var(--up);color:#fff}#jv3 .day.l1{background:#fde5e7}#jv3 .day.l2{background:#f9bdc2}#jv3 .day.l3{background:var(--down);color:#fff}#jv3 .day.p3 .d,#jv3 .day.l3 .d{color:rgba(255,255,255,.85)}#jv3 .day.p3 .ticks i,#jv3 .day.l3 .ticks i{background:#fff}#jv3 .day.p3 .ticks i.l,#jv3 .day.l3 .ticks i.l{background:rgba(0,0,0,.35)}#jv3 .day.today{box-shadow:inset 0 0 0 2px var(--brand)}#jv3 .day.sel{outline:3px solid #0b2a4a;outline-offset:1px}#jv3 .day .mk{position:absolute;top:4px;right:4px;display:flex;gap:1px}#jv3 .mk svg{width:9px;height:9px}@media(min-width:600px){#jv3 .day .mk{top:6px;right:6px;gap:2px}#jv3 .mk svg{width:11px;height:11px}}#jv3 .week{display:none}@media(min-width:960px){#jv3 .week{display:flex;flex-direction:column;justify-content:center;border-radius:12px;border:1px solid var(--line);padding:6px 9px;background:#fff;text-align:left}#jv3 .week span{font-size:11px;color:var(--ink2)}#jv3 .week b{font-size:14px;white-space:nowrap}}#jv3 .legend{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;font-size:12px;color:var(--ink2);margin-top:12px}#jv3 .legend .sw{display:inline-flex;gap:2px;vertical-align:middle}#jv3 .legend .sw i{width:14px;height:10px;border-radius:3px}#jv3 .legend svg{width:12px;height:12px;vertical-align:-1px}#jv3 .weeks{margin-top:14px;display:grid;gap:6px}@media(min-width:960px){#jv3 .weeks{display:none}}#jv3 .wrow{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:center;border:0;background:var(--wash);border-radius:12px;padding:9px 12px;text-align:left;color:var(--ink)}#jv3 .wrow span{font-size:12px;color:var(--ink2)}#jv3 .wrow b{white-space:nowrap}#jv3 .panel h3{font-size:19px;margin:0 0 2px;letter-spacing:-.01em}#jv3 .panel .meta{font-size:13px;color:var(--ink2)}#jv3 .alert{display:flex;gap:8px;align-items:flex-start;background:#fff3e0;color:#6b3d00;border-radius:12px;padding:9px 11px;font-size:13px;margin:10px 0}#jv3 .alert svg{flex:none;width:15px;height:15px;margin-top:2px}#jv3 .tlist{display:grid;gap:8px;margin-top:10px}#jv3 .trow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;border:1px solid var(--line);background:#fff;border-radius:14px;padding:8px;text-align:left;color:var(--ink)}#jv3 .trow:hover{border-color:rgba(21,33,30,.3)}#jv3 .thumb{width:76px;height:46px;border-radius:8px;background:var(--wash);overflow:hidden}#jv3 .thumb svg{display:block;width:100%;height:100%}#jv3 .trow .l1{font-weight:700;display:flex;flex-wrap:wrap;gap:4px 6px;align-items:center}#jv3 .trow .l2{font-size:12px;color:var(--ink2)}#jv3 .trow .pl{text-align:right;font-weight:800;white-space:nowrap}#jv3 .trow .pl small{display:block;font-weight:600;font-size:12px;color:var(--ink2)}#jv3 .side-b{font-size:11px;font-weight:800;border-radius:6px;padding:1px 6px;text-transform:uppercase}#jv3 .side-b.buy{background:#dff5ee;color:#06705e}#jv3 .side-b.sell{background:#fde5e7;color:#a5161f}#jv3 .chip{font-size:11px;font-weight:700;border-radius:999px;padding:2px 8px;background:var(--wash);color:var(--ink2);white-space:nowrap}#jv3 .chip.paper{background:var(--paper);color:#3b2a06}#jv3 .chip.ctrader-demo{background:var(--demo);color:#0b2a4a}#jv3 .chip.ctrader-live{background:var(--real);color:#5a0e0e}#jv3 .chip.todo{background:#fff3e0;color:#6b3d00}#jv3 .chip.quick{background:#fde7bb;color:#3b2a06}#jv3 .chip.apex{background:#dbeafe;color:#1d4ed8}#jv3 .note{width:100%;min-height:64px;border:1px solid var(--line);border-radius:12px;padding:9px 11px;font-size:16px;background:var(--wash);color:var(--ink);resize:vertical}#jv3 .lb{display:block;font-size:12px;font-weight:700;color:var(--ink2);margin:12px 0 4px}#jv3 .empty{color:var(--ink2);font-size:14px;padding:18px 4px}#jv3 .back{border:0;background:none;color:var(--up);font-weight:700;padding:0 0 8px}#jv3 .big-pl{font-size:30px;font-weight:800;letter-spacing:-.02em;line-height:1.1}#jv3 .snaps{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}#jv3 .snap{border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#fff}#jv3 .snap .cap{font-size:12px;font-weight:700;color:var(--ink2);padding:6px 9px 0}#jv3 .snap svg{display:block;width:100%;height:132px}#jv3 .facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px;font-size:13px;margin-top:4px}#jv3 .facts span{display:block;color:var(--ink2);font-size:12px}#jv3 .facts b{font-weight:700;overflow-wrap:anywhere}#jv3 .tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}#jv3 .tag{border:1px solid var(--line);background:#fff;border-radius:999px;padding:4px 10px;font-size:13px;font-weight:600;color:var(--ink)}#jv3 .tag.on{background:var(--brand);border-color:var(--brand);color:#fff}#jv3 .acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}#jv3 .btn{border:1px solid var(--line);background:#fff;border-radius:12px;padding:10px 14px;font-weight:700;font-size:14px;color:var(--ink)}#jv3 .btn.pri{background:var(--brand);border-color:var(--brand);color:#fff}#jv3 .stats{display:grid;gap:16px}#jv3 .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(9em,1fr));gap:12px}#jv3 .kpis div span{display:block;font-size:12px;color:var(--ink2)}#jv3 .kpis div b{font-size:19px;letter-spacing:-.02em}#jv3 .kpis div small{display:block;font-size:12px;color:var(--ink2)}#jv3 .fig{position:relative;height:190px;margin-top:8px}#jv3 .fig svg{position:absolute;inset:0;width:100%;height:100%}#jv3 .fig text{font-size:12px;fill:var(--ink2);paint-order:stroke;stroke:#fff;stroke-width:4px}#jv3 .scroll{overflow-x:auto}#jv3 table{width:100%;border-collapse:collapse;font-size:14px}#jv3 th{font-size:12px;color:var(--ink2);font-weight:700;text-align:right;padding:6px 6px;border-bottom:1px solid var(--line);white-space:nowrap}#jv3 td{padding:8px 6px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}#jv3 th:first-child,#jv3 td:first-child{text-align:left;white-space:normal}#jv3 .bar{display:inline-block;height:6px;border-radius:3px;vertical-align:middle;margin-left:6px}@media(max-width:600px){#jv3 .bar{display:none}#jv3 th,#jv3 td{padding:7px 4px;font-size:13px}}#jv3 h4{margin:0 0 4px;font-size:16px}#jv3 .aslink{border:0;background:none;padding:10px 0;text-align:left;font-weight:600;text-decoration:underline;text-decoration-color:rgba(128,140,150,.6);text-underline-offset:4px}#jv3 .hint{font-size:12px;color:var(--ink2);margin:4px 0 0}#jv3 .queue{display:grid;gap:8px}#jv3 .prog{height:8px;border-radius:4px;background:var(--wash);overflow:hidden;margin:8px 0 4px}#jv3 .prog i{display:block;height:100%;background:var(--up)}#jv3 .sheet-bg{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:20}#jv3 .sheet{position:fixed;left:0;right:0;bottom:0;z-index:21;max-height:88svh;overflow:auto;border-radius:24px 24px 0 0;padding:10px 16px calc(18px + env(safe-area-inset-bottom,0px))}#jv3 .sheet::before{content:\"\";display:block;width:44px;height:5px;border-radius:3px;background:rgba(21,33,30,.2);margin:0 auto 10px}#jv3 .toast{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);background:#0b2a24;color:#fff;border-radius:12px;padding:10px 14px;font-size:14px;z-index:30;max-width:min(92vw,460px);box-shadow:0 10px 30px rgba(0,0,0,.3)}#jv3 .notes{padding-block:6px 40px}#jv3 .notes .card{display:grid;gap:18px}@media(min-width:900px){#jv3 .notes .card{grid-template-columns:1fr 1fr}}#jv3 .notes h2{font-size:22px;margin:0 0 6px;letter-spacing:-.01em}#jv3 .notes ul{margin:0;padding-left:18px}#jv3 .notes li{margin:5px 0}#jv3 .notes .src{font-size:12px;color:var(--ink2)}#jv3 .tabs{overflow:visible}#jv3 .tabs::-webkit-scrollbar{display:none}#jv3 .tab{white-space:nowrap;flex:none}@media(max-width:420px){#jv3 .tab{padding:8px 8px 9px;font-size:13px}}#jv3 .btn.sm{padding:7px 11px;font-size:13px;border-radius:10px}#jv3 .rchip{border:0;border-radius:999px;padding:7px 11px;font-size:13px;font-weight:700;background:var(--mint);color:var(--brand)}#jv3 .rchip.pick{background:#0b2a4a;color:#fff}#jv3 .day.dim{opacity:.35}#jv3 .day.ra{outline:3px dashed #0b2a4a;outline-offset:1px}#jv3 .headline{background:var(--wash);border-radius:16px;padding:12px 14px;margin:4px 0 12px}#jv3 .headline>span,#jv3 .headline>small{display:block;font-size:12px;color:var(--ink2)}#jv3 .headline b{font-size:20px;letter-spacing:-.01em}#jv3 .hlist{display:grid;gap:10px}#jv3 .hcard{border:1px solid var(--line);border-radius:16px;padding:12px;display:grid;gap:4px}#jv3 .hrow{display:flex;flex-wrap:wrap;gap:6px;align-items:center}#jv3 .hbig b{font-size:17px}#jv3 .chip.st-real{background:#fde5e7;color:#a5161f}#jv3 .chip.st-luck{background:#fff3e0;color:#6b3d00}#jv3 .chip.st-early{background:var(--wash);color:var(--ink2)}#jv3 .chip.st-ok{background:#dff5ee;color:#06705e}#jv3 .chip.new{background:#e6e6ff;color:#3a3aa8;vertical-align:1px}#jv3 .clist{margin:4px 0 0;padding-left:18px;font-size:14px}#jv3 .clist li{margin:4px 0}#jv3 .coach{border-top:1px solid var(--line);padding-top:14px;margin-top:14px}#jv3 .coach:first-of-type{border-top:0;margin-top:4px;padding-top:4px}#jv3 .ticket{border:1px solid var(--line);border-radius:16px;padding:12px;background:var(--wash)}#jv3 .tkrow{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px}#jv3 .nw{white-space:nowrap}#jv3 .tkrow select{appearance:none;border:1px solid var(--line);background:#fff url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%235d6b67' stroke-width='1.6'/%3E%3C/svg%3E\") no-repeat right 9px center;border-radius:10px;padding:7px 26px 7px 10px;font-size:13px;font-weight:600;color:var(--ink);max-width:100%}#jv3 .grid4{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}#jv3 .box{border-radius:14px;padding:10px 12px;background:var(--wash)}#jv3 .box span,#jv3 .box small{display:block;font-size:12px;color:var(--ink2)}#jv3 .box b{font-size:17px}#jv3 .dots{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}#jv3 .dots i{width:13px;height:13px;border-radius:50%;background:var(--up)}#jv3 .dots i.x{background:var(--down)}#jv3 .steps{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:6px}#jv3 .steps li{display:flex;gap:10px;align-items:flex-start;font-size:14px}#jv3 .steps li b{flex:none;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:var(--wash);color:var(--ink2);font-size:13px}#jv3 .steps li.ok b{background:var(--up);color:#fff}#jv3 .steps small{display:block;font-size:12px;color:var(--ink2)}#jv3 .newdata{display:grid;grid-template-columns:repeat(auto-fit,minmax(14em,1fr));gap:8px}#jv3 .nd{border:1px dashed rgba(21,33,30,.3);border-radius:14px;padding:10px 12px;font-size:13px;display:grid;gap:3px}#jv3 .nd small{color:var(--ink2)}#jv3 .replay{border:1px solid var(--line);border-radius:14px;padding:12px 10px 10px;margin:12px 0}#jv3 .jv-rv{width:100%;margin-top:12px}#jv3 .tl{list-style:none;margin:6px 0 0;padding:0 0 0 12px;border-left:2px solid var(--line);font-size:13px}#jv3 .tl li{margin:0 0 6px;position:relative}#jv3 .tl li::before{content:\"\";position:absolute;left:-17px;top:6px;width:8px;height:8px;border-radius:50%;background:var(--brand)}#jv3 .tl li.w::before{background:#f5b63a}#jv3 .tl time{font-weight:700;color:var(--ink2);margin-right:4px}#jv3 .hist{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;height:150px;align-items:end;margin-top:8px}#jv3 .hb{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;font-size:11px;color:var(--ink2);text-align:center}#jv3 .hb i{display:block;width:70%;border-radius:4px 4px 0 0;min-height:2px}#jv3 .hb b{color:var(--ink);font-size:13px}#jv3 .csv{font:12px/1.4 ui-monospace,Menlo,monospace;min-height:120px;white-space:pre;overflow:auto}@media(prefers-reduced-motion:no-preference){#jv3 .sheet{animation:up .22s ease-out}@keyframes up{from{transform:translateY(30px);opacity:.6}}}\n#jv3{position:fixed;inset:0;z-index:9000;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;background:var(--brand);padding-top:env(safe-area-inset-top,0px)}#jv3 .jvclose{position:absolute;top:calc(12px + env(safe-area-inset-top,0px));right:max(4vw,16px);width:40px;height:40px;border-radius:12px;border:0;background:rgba(255,255,255,.14);color:#fff;font-size:18px;font-weight:700;z-index:2}#jv3 header.top{position:relative;padding-right:56px}#jv3 .lesson{background:var(--wash);border-radius:12px;padding:10px 12px;font-size:13px;margin-top:6px}#jv3 .lesson p{margin:4px 0 0;color:var(--ink2)}#jv3 .jvload{color:#fff;padding:40px 16px;text-align:center;font-size:15px}#jv3 .sheet{z-index:9002}#jv3 .sheet-bg{z-index:9001}#jv3 .toast{z-index:9003}#jv3 .jvback,#jv3 .tabdock,#jv3 .spk{display:none}#jv3 .nsave{font-size:12px;color:var(--ink2);margin-top:5px;min-height:18px}#jv3 .nsave.ok{color:var(--up);font-weight:600}#jv3 .nsave.bad{color:var(--down);font-weight:600}@media(min-width:1000px){#jv3{--card:rgba(12,16,24,.82);--ink:#EEF2F8;--ink2:#8E98AA;--line:rgba(255,255,255,.07);--wash:rgba(255,255,255,.035);--up:#2FBF9B;--down:#F0564F;--mint:#4F8CFF;--brand:#06080D;  background:radial-gradient(1200px 600px at 60% -10%,#121a2b 0%,#06080D 55%),#06080D;font-family:Geist,Inter,system-ui,-apple-system,\"Segoe UI\",sans-serif;font-feature-settings:'tnum' 1;font-size:14px}#jv3 .wrap{max-width:none;padding-left:12px;padding-right:12px}#jv3 header.top{display:flex;align-items:center;gap:14px;height:60px;padding:0 8px;padding-right:8px}#jv3 .titlerow,#jv3 .titlerow>div:first-child{display:contents}#jv3 .jvback{display:flex;align-items:center;gap:6px;order:0;border:0;border-radius:10px;padding:8px 12px 8px 10px;background:rgba(255,255,255,.05);color:#A7B0C0;font-size:14px;font-weight:500}#jv3 .jvback:hover{background:rgba(255,255,255,.09);color:#EEF2F8}#jv3 h1{order:1;font-size:22px;font-weight:600;letter-spacing:-.4px;padding-right:14px;border-right:1px solid rgba(255,255,255,.08)}#jv3 .accts{order:2;padding:3px;border-radius:999px;background:rgba(255,255,255,.05);gap:0}#jv3 .acct{background:none;box-shadow:none;color:#A7B0C0;font-weight:500;padding:5px 13px}#jv3 .acct[aria-pressed=true].paper{background:rgba(242,181,68,.14);color:#F2B544}#jv3 .acct[aria-pressed=true].ctrader-demo{background:rgba(79,140,255,.16);color:#8DB4FF}#jv3 .acct[aria-pressed=true].ctrader-live{background:rgba(240,86,79,.16);color:#FF9B95}#jv3 .acct[aria-pressed=true].all{background:rgba(255,255,255,.1);color:#EEF2F8}#jv3 .sample{order:3;margin:0;font-size:12px;color:#6E788A;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#jv3 .jvclose{order:4;position:static;margin-left:auto;width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,.05);color:#A7B0C0;font-size:15px;font-weight:500}#jv3 main{padding-block:0 12px}#jv3 .grid{grid-template-columns:minmax(0,1fr) 400px;gap:10px;align-items:start}#jv3 .mcol{background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden;backdrop-filter:blur(8px)}#jv3 .tabdock{display:block;padding:0 14px;border-bottom:1px solid var(--line)}#jv3 .tabdock .tabs{margin:0;border:0;gap:4px;height:48px}#jv3 .tab{color:#6E788A;font-weight:500;padding:0 10px;display:flex;align-items:center}#jv3 .tab[aria-selected=true]{color:#EEF2F8}#jv3 .tab[aria-selected=true]::after{left:0;right:0;height:2px;background:#4F8CFF}#jv3 .tab b{background:rgba(255,255,255,.08);color:#A7B0C0;font-weight:600}#jv3 .card{background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:16px;box-shadow:none;padding:18px}#jv3 .mcol>.card{background:none;border:0;border-radius:0}#jv3 .side{display:grid;gap:10px;top:12px}#jv3 .pos{color:#2FBF9B}#jv3 .neg{color:#F0564F}#jv3 .monthbar h2{font-size:15px;font-weight:600}#jv3 .nav{width:30px;height:30px;border-radius:8px;border:0;background:rgba(255,255,255,.05);color:#A7B0C0;font-size:15px}#jv3 .unit{border:0;border-radius:999px;padding:3px;background:rgba(255,255,255,.05)}#jv3 .unit button{background:none;border-radius:999px;padding:4px 11px;font-size:12px;color:#A7B0C0;font-weight:500}#jv3 .unit button[aria-pressed=true]{background:rgba(255,255,255,.1);color:#EEF2F8}#jv3 .sum{grid-template-columns:minmax(0,1.5fr) repeat(4,minmax(0,1fr)) minmax(0,2fr);gap:0;margin:14px -18px 0;padding:16px 18px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);align-items:center}#jv3 .sum>div{padding:0 16px;border-left:1px solid var(--line)}#jv3 .sum>div:first-child{padding-left:0;border-left:0}#jv3 .sum div span{font-size:12px;color:#6E788A}#jv3 .sum div b{font-size:20px;font-weight:500}#jv3 .sum .big b{font-size:32px;font-weight:300;letter-spacing:-.8px}#jv3 .spk{display:block}#jv3 .spk svg{display:block;width:100%;height:46px}#jv3 .filters{margin:14px 0}#jv3 .filters select{background-color:rgba(255,255,255,.04);border-color:var(--line);color:#A7B0C0;font-weight:500;font-size:12px;padding:6px 26px 6px 12px}#jv3 .filters select.on{background-color:rgba(79,140,255,.14);border-color:rgba(79,140,255,.35);color:#EEF2F8}#jv3 .filters select option{background:#0d121b;color:#EEF2F8}#jv3 .rchip{background:rgba(79,140,255,.14);color:#EEF2F8;box-shadow:inset 0 0 0 1px rgba(79,140,255,.35);font-weight:500;font-size:12px}#jv3 .rchip.pick{background:#4F8CFF;color:#fff}#jv3 .clear{color:#4F8CFF}#jv3 .cal{grid-template-columns:repeat(7,minmax(0,1fr)) 130px;gap:6px}#jv3 .dow{font-size:12px;font-weight:500;color:#6E788A}#jv3 .day{min-height:98px;border-radius:12px;background:rgba(255,255,255,.025);border:1px solid rgba(255,255,255,.04);padding:8px 10px;color:#EEF2F8}#jv3 .day .d{font-size:12px;font-weight:500;color:#6E788A}#jv3 .day .v{font-size:18px;font-weight:500;letter-spacing:-.2px}#jv3 .day .n{font-size:11px;color:#A7B0C0;opacity:1}#jv3 .ticks{gap:3px;height:5px;margin-top:5px}#jv3 .ticks i{width:5px;height:5px;border-radius:50%}#jv3 .day.out{background:transparent;border-color:transparent}#jv3 .day.p1{background:rgba(47,191,155,.08);border-color:rgba(47,191,155,.18)}#jv3 .day.p2{background:rgba(47,191,155,.14);border-color:rgba(47,191,155,.28)}#jv3 .day.p3{background:linear-gradient(160deg,rgba(47,191,155,.28),rgba(47,191,155,.12));border-color:rgba(47,191,155,.45);box-shadow:0 0 24px rgba(47,191,155,.12);color:#EEF2F8}#jv3 .day.l1{background:rgba(240,86,79,.08);border-color:rgba(240,86,79,.18)}#jv3 .day.l2{background:rgba(240,86,79,.14);border-color:rgba(240,86,79,.28)}#jv3 .day.l3{background:linear-gradient(160deg,rgba(240,86,79,.28),rgba(240,86,79,.12));border-color:rgba(240,86,79,.45);box-shadow:0 0 24px rgba(240,86,79,.12);color:#EEF2F8}#jv3 .day[class*=\" p\"] .v{color:#7FE3C6}#jv3 .day[class*=\" l\"] .v{color:#FF9B95}#jv3 .day.p3 .d,#jv3 .day.l3 .d{color:#A7B0C0}#jv3 .day.p3 .ticks i,#jv3 .day.l3 .ticks i{background:var(--up)}#jv3 .day.p3 .ticks i.l,#jv3 .day.l3 .ticks i.l{background:var(--down)}#jv3 .ticks i.f{background:#6E788A}#jv3 .day:not(.out):not(:disabled):hover{border-color:rgba(255,255,255,.16)}#jv3 .day.today{box-shadow:none;border-color:rgba(79,140,255,.5)}#jv3 .day.today .d{color:#4F8CFF}#jv3 .day.sel{outline:0;box-shadow:0 0 0 2px #4F8CFF,0 0 24px rgba(79,140,255,.25)}#jv3 .day.ra{outline:2px dashed #4F8CFF}#jv3 .mk{color:#FF9B95}#jv3 .week{background:rgba(255,255,255,.035);border:0;border-radius:12px;padding:8px 12px;color:#EEF2F8;gap:2px}#jv3 .week span{color:#6E788A}#jv3 .week b{font-size:16px;font-weight:500;color:#A7B0C0}#jv3 .week b.pos{color:#2FBF9B}#jv3 .week b.neg{color:#F0564F}#jv3 .legend .sw i:nth-child(1){background:rgba(240,86,79,.55)!important}#jv3 .legend .sw i:nth-child(2){background:rgba(240,86,79,.3)!important}#jv3 .legend .sw i:nth-child(3){background:rgba(240,86,79,.14)!important}#jv3 .legend .sw i:nth-child(4){background:rgba(47,191,155,.14)!important}#jv3 .legend .sw i:nth-child(5){background:rgba(47,191,155,.3)!important}#jv3 .legend .sw i:nth-child(6){background:rgba(47,191,155,.55)!important}#jv3 .legend .sw i[style*='width:5px']{background:#2FBF9B!important}#jv3 .legend .sw i[style*='width:5px']+i{background:#F0564F!important}#jv3 .legend,#jv3 .hint,#jv3 .meta,#jv3 .empty{color:#6E788A}#jv3 .panel h3{font-size:22px;font-weight:600;letter-spacing:-.3px}#jv3 .panel .meta{font-size:13px;color:#A7B0C0;margin-top:2px}#jv3 .tlist{gap:0;margin-top:12px}#jv3 .trow{background:none;border:0;border-top:1px solid var(--line);border-radius:0;padding:10px 0;color:#EEF2F8}#jv3 .trow:hover{border-color:var(--line);background:rgba(255,255,255,.02)}#jv3 .trow .l1{font-weight:500;font-size:15px}#jv3 .trow .l2{color:#6E788A}#jv3 .trow .pl{font-weight:500;font-size:15px}#jv3 .trow .pl small{color:#A7B0C0;font-weight:400}#jv3 .side-b{font-size:11px;font-weight:600;text-transform:none;border-radius:999px;padding:1px 8px}#jv3 .side-b.buy{background:rgba(47,191,155,.14);color:#2FBF9B}#jv3 .side-b.sell{background:rgba(240,86,79,.14);color:#F0564F}#jv3 .chip{background:rgba(255,255,255,.06);color:#A7B0C0}#jv3 .chip.paper{background:rgba(242,181,68,.14);color:#F2B544}#jv3 .chip.ctrader-demo{background:rgba(79,140,255,.16);color:#8DB4FF}#jv3 .chip.ctrader-live{background:rgba(240,86,79,.16);color:#FF9B95}#jv3 .chip.todo,#jv3 .chip.quick,#jv3 .chip.st-luck{background:rgba(242,181,68,.14);color:#F2B544}#jv3 .chip.apex{background:rgba(56,189,248,.16);color:#38bdf8}#jv3 .chip.st-real{background:rgba(240,86,79,.14);color:#F0564F}#jv3 .chip.st-ok{background:rgba(47,191,155,.14);color:#2FBF9B}#jv3 .chip.st-early{background:rgba(255,255,255,.06);color:#A7B0C0}#jv3 .chip.new{background:rgba(139,92,246,.18);color:#C4B5FD}#jv3 .note{background:rgba(255,255,255,.03);border-color:var(--line);color:#EEF2F8;font-size:14px}#jv3 .note::placeholder{color:#6E788A}#jv3 .lb{color:#6E788A;font-weight:500;text-transform:uppercase;letter-spacing:.06em;font-size:11px}#jv3 .alert{background:rgba(242,181,68,.1);color:#F2D08A}#jv3 .back{color:#4F8CFF;font-weight:500}#jv3 .btn{background:rgba(255,255,255,.05);border-color:var(--line);color:#EEF2F8;font-weight:500}#jv3 .btn.pri{background:#4F8CFF;border-color:#4F8CFF;color:#fff}#jv3 .tag{background:rgba(255,255,255,.03);border-color:var(--line);color:#A7B0C0;font-weight:500}#jv3 .tag.on{background:rgba(79,140,255,.16);border-color:rgba(79,140,255,.4);color:#EEF2F8}#jv3 .snap,#jv3 .replay,#jv3 .hcard,#jv3 .ticket,#jv3 .nd{background:rgba(255,255,255,.025);border-color:var(--line)}#jv3 .headline,#jv3 .box,#jv3 .lesson{background:rgba(255,255,255,.035)}#jv3 .headline b{font-weight:500}#jv3 .kpis div b{font-weight:500}#jv3 .fig text{fill:#6E788A;stroke:#0c1018}#jv3 th{color:#6E788A;font-weight:500}#jv3 th,#jv3 td{border-color:var(--line)}#jv3 .prog{background:rgba(255,255,255,.06)}#jv3 .steps li b{background:rgba(255,255,255,.06);color:#A7B0C0}#jv3 .tkrow select{background-color:rgba(255,255,255,.04);border-color:var(--line);color:#EEF2F8}#jv3 .tl{border-color:var(--line)}#jv3 .tl li::before{background:#4F8CFF}#jv3 .tl time{color:#A7B0C0}#jv3 .hb b{color:#EEF2F8}#jv3 .facts span{color:#6E788A}#jv3 h4,#jv3 h2{font-weight:600}#jv3 .hmini{padding:18px}#jv3 .hm-h{display:flex;align-items:center;gap:8px;font-size:12px;color:#6E788A;letter-spacing:.06em;text-transform:uppercase;font-weight:500;margin-bottom:10px}#jv3 .hm-ai{width:20px;height:20px;border-radius:6px;display:grid;place-items:center;background:linear-gradient(135deg,#4F8CFF,#8B5CF6);font-size:11px;color:#fff;font-weight:700;letter-spacing:0}#jv3 .hm-big{font-size:20px;font-weight:500;letter-spacing:-.3px}#jv3 .hmini .meta{margin:2px 0 10px}#jv3 .hm-row{padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.03);border:1px solid var(--line);margin-top:6px}#jv3 .hm-t{display:flex;justify-content:space-between;align-items:center;gap:8px}#jv3 .hm-t b{font-weight:500}#jv3 .hm-row small{display:block;color:#A7B0C0;font-size:12px;margin-top:3px}#jv3 .hm-link{border:0;background:none;color:#4F8CFF;font-size:13px;padding:0;margin-top:12px}#jv3 .toast{background:#1a2333}}";
  const MARKUP = "<header class=\"top wrap\"><button class=\"jvback\" type=\"button\" data-jvclose=\"1\" aria-label=\"Back to the chart\">\u2039 Chart</button><button class=\"jvclose\" type=\"button\" data-jvclose=\"1\" aria-label=\"Close the journal\">\u2715</button>\n  <div class=\"titlerow\">\n    <div>\n      <h1>Journal</h1>\n      <p class=\"sample\" id=\"jvsrc\"></p>\n    </div>\n    <div class=\"jv-head-acts\"><div class=\"accts\" id=\"jvaccts\" role=\"group\" aria-label=\"Account\"></div><button type=\"button\" class=\"jpro-imp-btn\" id=\"jvimportBtn\" title=\"Import MT4, MT5, cTrader, or CSV statement\">+ Import</button></div>\n  </div>\n  <div class=\"tabs\" role=\"tablist\">\n    <button class=\"tab\" role=\"tab\" id=\"jvtabCal\" aria-selected=\"true\" data-tab=\"cal\">Calendar</button>\n    <button class=\"tab\" role=\"tab\" id=\"jvtabStats\" aria-selected=\"false\" data-tab=\"stats\">Stats</button>\n    <button class=\"tab\" role=\"tab\" id=\"jvtabPlaybooks\" aria-selected=\"false\" data-tab=\"playbooks\">Playbooks</button>\n    <button class=\"tab\" role=\"tab\" id=\"jvtabHabits\" aria-selected=\"false\" data-tab=\"habits\">Habits</button>\n    <button class=\"tab\" role=\"tab\" id=\"jvtabCoach\" aria-selected=\"false\" data-tab=\"coach\">Coach</button>\n    <button class=\"tab\" role=\"tab\" id=\"jvtabMentor\" aria-selected=\"false\" data-tab=\"mentor\">Mentor</button>\n    <button class=\"tab\" role=\"tab\" id=\"jvtabReview\" aria-selected=\"false\" data-tab=\"review\">To review <b id=\"jvtodoN\">0</b></button>\n  </div>\n</header>\n\n";
  const NOTE_LS = 'protrader.journal.notes.v1';
  const fkey = f => `${f.id}|${f.entry}|${f.closeTime}|${f.volume}`;
  let signedIn = false, notes = {}, lastD = null, lastRoot = null, inspectingStudent = null;
  let noteV = 0, notesIn = false;                  // noteV counts note changes; notesIn: this device has the account's notes

  function localNotes() { try { return JSON.parse(localStorage.getItem(NOTE_LS) || '{}') || {}; } catch (_) { return {}; } }
  /* Notes save as you type. done(state) reports 'saved', 'device' (kept on this device only) or 'failed'. */
  function saveNote(k, body, done) {
    noteV++;
    if (body == null) delete notes[k]; else notes[k] = body;
    const tell = st => { try { if (done) done(st); } catch (_) {} };
    if (signedIn) {
      clearTimeout(saveNote.t[k]);
      saveNote.t[k] = setTimeout(() => fetch('/api/journal/note', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({k, body})})
        .then(r => tell(r.ok ? 'saved' : 'failed')).catch(() => tell('failed')), 600);
    } else { try { localStorage.setItem(NOTE_LS, JSON.stringify(notes)); tell('device'); } catch (_) { tell('failed'); } }
  }
  saveNote.t = {};

  async function syncPaper(localFills, serverFills) {
    const have = new Set(serverFills.map(fkey)), up = localFills.filter(f => f && f.closeTime && !have.has(fkey(f)));
    for (let i = 0; i < up.length; i += 500) {
      try { await fetch('/api/journal/paper', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({fills: up.slice(i, i + 500)})}); } catch (_) { return; }
    }
  }
  /* After each paper close: store the closed fills on the server (deduplicated there). */
  let syncT = null;
  function onClose() {
    clearTimeout(syncT);
    syncT = setTimeout(() => { if (typeof S === 'undefined' || !Array.isArray(S.trades)) return; syncPaper(S.trades.slice(-50), []).catch(() => {}); }, 1500);
  }

  function decMap(list) {
    const out = {};
    (list || []).forEach(d => {
      const pre = d.pre_trade || {}, ar = d.aria_snapshot || {}, rv = d.review_summary;
      const reasons = Array.isArray(pre.reasons) && pre.reasons.length ? pre.reasons : null;
      out[d.id] = {id: d.id, mode: d.account_mode, timeframe: d.timeframe || null, pre: {reasons, confidence: pre.confidence || null, emotion: pre.emotion || null},
        aria: ar && Number.isFinite(+ar.score) && ar.score !== '' && ar.score != null ? {score: +ar.score} : null,
        review: {status: rv ? 'reviewed' : 'pending', process_score: rv ? rv.process_score : null}, tags: [], note: ''};
    });
    return out;
  }
  function ctrDeals(j, acctId) {
    const deals = (j && j.deals) || [], plans = (j && j.positions) || {}, opens = {};
    deals.filter(d => d.kind === 'fill').forEach(d => { const o = opens[d.position]; if (!o || d.time < o.time) opens[d.position] = d; });
    return deals.filter(d => d.kind === 'close').map(d => {
      const pl = plans[d.position] || {}, op = opens[d.position], lots = pl.lots != null && pl.lots !== '' ? +pl.lots : null;
      return {account: acctId, deal: d.deal, position: d.position, symbol: d.symbol, app: d.app || d.symbol, side: d.side,
        volume: d.volume, lots: lots != null ? lots : +(d.volume / 100).toFixed(2), lotsKnown: lots != null, units: d.volume / 100, price: d.price, time: d.time, kind: 'close',
        entry: d.entry, pnl: d.pnl, gross: d.gross != null ? d.gross : d.pnl, commission: d.commission || 0, swap: d.swap || 0, fromApp: !!d.fromApp,
        opened: op ? op.time : (pl.check && pl.check.sentAt) || d.time, reason: 'Closed', sl0: pl.sl0 ?? null, tp0: pl.tp0 ?? null, risk0: pl.risk0 ?? null,
        tf: pl.tf || null, riskPct: pl.riskPct ?? null, decisionId: pl.decisionId || null, check: pl.check && pl.check.price ? pl.check : null};
    });
  }

  function propLabelFor(ctrAcct) {
    const id = String(ctrAcct.id || ''), tag = ctrAcct.login || id;
    try {
      const propList = (typeof PROP !== 'undefined' && PROP._state && Array.isArray(PROP._state.accounts)) ? PROP._state.accounts : [];
      const pa = propList.find(x => String(x.broker_account_id || '') === id);
      if (pa && pa.firm) return `${pa.firm} · #${tag}`;
    } catch (_) {}
    return ctrAcct.live ? `cTrader REAL #${tag}` : `cTrader demo #${tag}`;
  }

  async function load() {
    const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC';
    const local = (typeof S !== 'undefined' && Array.isArray(S.trades)) ? S.trades.filter(f => f && f.closeTime) : [];
    const guestKnown = typeof ACCOUNT !== 'undefined' && typeof ACCOUNT.booted === 'function' && ACCOUNT.booted() && !(typeof ACCOUNT.user === 'function' && ACCOUNT.user());
    let server = null;
    if (!guestKnown) {
      try { const r = await fetch('/api/journal/data', {credentials: 'same-origin', cache: 'no-store'}); if (r.ok) server = await r.json(); } catch (_) {}
    }
    signedIn = !!server;
    notes = server ? Object.assign({}, server.notes || {}) : localNotes();
    notesIn = !!server || guestKnown; noteV++;
    if (server) dayPaper = server.paper || [];
    const merged = new Map();
    (server ? server.paper || [] : []).forEach(f => merged.set(fkey(f), f));
    local.forEach(f => merged.set(fkey(f), Object.assign({}, merged.get(fkey(f)) || {}, f)));
    if (server) syncPaper(local, server.paper || []).catch(() => {});
    const paperFills = [...merged.values()].map(f => Object.assign({pair: f.pair || f.sym}, f));
    const accounts = [{id: 'paper', cls: 'paper', label: 'Paper', short: 'Paper', balanceNow: typeof S !== 'undefined' && Number.isFinite(+S.balance) ? +S.balance : null}];
    let ctr = [], defaultCtrId = null;
    const C = typeof CTR !== 'undefined' ? CTR : null;
    const ctrList = (C && C.enabled && C.status && C.status.connected && Array.isArray(C.status.accounts)) ? C.status.accounts.slice(0, 6) : [];
    if (ctrList.length) {
      const selId = C.status.selected ? String(C.status.selected) : null;
      const fetched = await Promise.all(ctrList.map(async ca => {
        const key = 'ctrader:' + ca.id;
        const isSel = selId === String(ca.id);
        const qs = '?account=' + encodeURIComponent(ca.id) + (isSel ? '' : '&cached=1');
        let deals = [];
        try { deals = ctrDeals(await C.api('/journal' + qs), key); } catch (_) { deals = []; }
        const lbl = propLabelFor(ca);
        return {
          acct: {id: key, cls: ca.live ? 'ctrader-live' : 'ctrader-demo', label: lbl, short: lbl,
            balanceNow: isSel && C.state && Number.isFinite(+C.state.balance) ? +C.state.balance : null},
          deals,
          isSel,
        };
      }));
      fetched.forEach(item => {
        accounts.push(item.acct);
        ctr.push(...item.deals);
        if (item.isSel && C.routing && C.routing()) defaultCtrId = item.acct.id;
      });
    } else if (C && typeof C.ready === 'function' && C.ready()) {
      const key = 'ctrader:' + ((C.account && C.account() && C.account().id) || (C.isLive() ? 'live' : 'demo'));
      const cls = C.isLive() ? 'ctrader-live' : 'ctrader-demo';
      const lbl = (C.acctName && C.acctName()) || (C.isLive() ? 'cTrader REAL' : 'cTrader demo');
      try { ctr = ctrDeals(await C.api('/journal'), key); } catch (_) { ctr = []; }
      accounts.push({id: key, cls, label: lbl, short: lbl, balanceNow: C.state && Number.isFinite(+C.state.balance) ? +C.state.balance : null});
      if (C.routing && C.routing()) defaultCtrId = key;
    }
    let decisions = {};
    const DNA = window.ProTraderDNA, asidesP = window.StandAside ? window.StandAside.list() : Promise.resolve(null);
    if (!guestKnown && DNA && typeof DNA.listDecisions === 'function') {
      const got = await DNA.listDecisions({mode: 'all', limit: 200, days: 365}).catch(() => null);
      Object.assign(decisions, decMap(got && got.decisions));
    }
    const J = window.JPRO;
    let playbooks = J ? J.getPlaybooksLocal() : [];
    let missed = J ? J.getMissedLocal() : [];
    let imports = J ? J.getImportsLocal() : {accounts: [], fillsByAccount: {}};
    let feedback = [], shareEnabled = true, mentorStudents = [], isTeacher = false;
    try { const u = typeof ACCOUNT !== 'undefined' && typeof ACCOUNT.user === 'function' ? ACCOUNT.user() : null; isTeacher = !!(u && String(u.role || '').toLowerCase() === 'teacher'); } catch (_) {}

    if (inspectingStudent && !guestKnown) {
      try {
        const sr = await fetch('/api/journal/mentor/student/' + encodeURIComponent(inspectingStudent), {credentials: 'same-origin', cache: 'no-store'});
        if (sr.ok) {
          const sd = await sr.json();
          const impAccts = (sd.imports && sd.imports.accounts) || [];
          const impFills = (sd.imports && sd.imports.fillsByAccount) || {};
          const accounts = [{id: 'paper', cls: 'paper', label: 'Paper', short: 'Paper', balanceNow: null}];
          const extraFills = [];
          impAccts.forEach(ia => {
            const aid = 'import:' + ia.slug;
            accounts.push({id: aid, cls: 'imported', label: ia.label, short: ia.label, balanceNow: null});
            (impFills[ia.slug] || []).forEach(f => extraFills.push(Object.assign({}, f, {_acct: aid})));
          });
          const stuD = {
            asOf: Date.now(), timeZone: tz, accounts,
            paperFills: (sd.paper || []).map(f => Object.assign({pair: f.pair || f.sym}, f)),
            importedFills: extraFills,
            ctraderDeals: [], decisions: {}, notes: sd.notes || {},
            playbooks: sd.playbooks || [], missed: sd.missed || [], imports: {accounts: impAccts, fillsByAccount: impFills},
            feedback: sd.feedback || [], shareEnabled: true, mentorStudents: [],
            isTeacher, inspecting: sd.student || {id: inspectingStudent, name: 'Student ' + inspectingStudent},
            defaultAcct: 'paper', signedIn: true,
          };
          lastD = stuD;
          return stuD;
        }
      } catch (_) {}
    }

    if (server && !guestKnown) {
      const fetchJson = u => fetch(u, {credentials: 'same-origin', cache: 'no-store'}).then(r => r.ok ? r.json() : null).catch(() => null);
      const reqs = [
        fetchJson('/api/journal/playbooks'),
        fetchJson('/api/journal/missed'),
        fetchJson('/api/journal/imports'),
        fetchJson('/api/journal/mentor/feedback'),
      ];
      if (isTeacher) reqs.push(fetchJson('/api/journal/mentor/students'));
      const [pbRes, msRes, impRes, fbRes, stRes] = await Promise.all(reqs);
      if (pbRes && Array.isArray(pbRes.playbooks)) { playbooks = pbRes.playbooks; if (J) J.savePlaybooksLocal(playbooks); }
      if (msRes && Array.isArray(msRes.missed)) { missed = msRes.missed; if (J) J.saveMissedLocal(missed); }
      if (impRes && Array.isArray(impRes.accounts)) { imports = impRes; if (J) J.saveImportsLocal(imports); }
      if (fbRes) { feedback = Array.isArray(fbRes.feedback) ? fbRes.feedback : []; shareEnabled = fbRes.shareEnabled !== false; }
      if (stRes && Array.isArray(stRes.students)) { mentorStudents = stRes.students; }
    }
    const extraFills = [];
    (imports.accounts || []).forEach(ia => {
      const aid = 'import:' + ia.slug;
      accounts.push({id: aid, cls: 'imported', label: ia.label, short: ia.label, balanceNow: null});
      ((imports.fillsByAccount && imports.fillsByAccount[ia.slug]) || []).forEach(f => extraFills.push(Object.assign({}, f, {_acct: aid})));
    });
    const D = {asOf: Date.now(), timeZone: tz, accounts, paperFills, importedFills: extraFills, ctraderDeals: ctr, decisions, notes,
      playbooks, missed, imports, feedback, shareEnabled, mentorStudents, isTeacher, inspecting: null,
      defaultAcct: defaultCtrId || 'paper', signedIn, asides: await asidesP,        // null: they could not be read
      openPaper: typeof TR !== 'undefined' && Array.isArray(TR.positions) ? TR.positions.filter(p => p.mode !== 'apex').map(p => ({sym: p.symbol, side: p.side, openTime: p.openTime, aria0: p.aria0 ?? null, fromOrder: !!p.fromOrder})) : []};
    lastD = D;
    return D;
  }

  function lessonOf(id) {
    const cat = window.ACADEMY_CATALOG;
    if (!cat || !id) return null;
    const law = (cat.ariaLaws || []).find(x => x.id === id);
    if (law) return {title: `ARIA Law ${law.number}: ${law.name}`, body: law.body};
    const l = (cat.lessons || []).find(x => x.id === id);
    return l ? {title: `Academy: ${l.title}`, body: l.short || l.summary || ''} : null;
  }
  function hooks(close) {
    return {
      close,
      tick: (sym) => { try { return Math.pow(10, -(otSpec(sym).dp)); } catch (_) { return 0.00001; } },
      lesson: lessonOf,
      saveTrade: (p, done) => {                       // on top of what is already kept, so an answer given elsewhere stays
        const obj = Object.assign({}, notes['trade:' + p.key]), put = (f, v) => { if (v == null || v === '' || (Array.isArray(v) && !v.length)) delete obj[f]; else obj[f] = v; };
        put('tags', p.tags); put('note', p.noteTxt); put('follow', p.follow); put('why', p.why); put('playbookId', p.playbookId); put('checkedRules', p.checkedRules); put('grade', p.grade);
        saveNote('trade:' + p.key, Object.keys(obj).length ? obj : null, done);
      },
      saveDay: (k, text, done) => saveNote('day:' + k, text ? {text} : null, done),
      saveRule: (week, id) => saveNote('rule:' + week, {rule: id}),
      chart: p => { close(); try { showTradeSnapshotOnChart({symbol: p.sym, timeframe: p.tf || '15m', side: p.side, entry: p.entry, sl0: p.sl0, tp0: p.tp0, exit: p.exit, decisionId: p.decisionId || ''}); } catch (_) {} },
      reviewTrade: (p, list, readOnly, done) => { if (window.TREV) window.TREV.open(p, {list, readOnly, back: 'Back to the journal', onClose: done}); },
      review: p => { if (p.decisionId && window.ProTraderDNA && window.ProTraderDNA.openReviewModal) window.ProTraderDNA.openReviewModal(p.decisionId); },
      events: async p => {
        try {
          const full = await window.ProTraderDNA.getDecision(p.decisionId);
          const TXT = {sl_modified: e => `Stop moved${e.payload && e.payload.sl != null ? ' to ' + e.payload.sl : ''}`, sl_widen_blocked: () => 'Tried to move the stop further away; the app kept it.',
            exposure_over_cap: () => 'Risk over the cap was flagged.', unplanned_add: () => 'Added to the position.'};
          return ((full && full.events) || []).filter(e => TXT[e.event_type]).map(e => ({t: (e.ts || 0) * 1000, type: e.event_type, detail: TXT[e.event_type](e)}));
        } catch (_) { return []; }
      },
      candles: async p => { try { return window.TREV ? await window.TREV.inside(p) : null; } catch (_) { return null; } },
    };
  }

  function run(D, ROOT, HOOKS, opts) {
    const headless = !!(opts && opts.headless);
    let curveRO = null;
    const stopCurveRO = () => { if (curveRO) { try { curveRO.disconnect(); } catch (_) {} curveRO = null; } };

    const TZ = D.timeZone;
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const MINUS = '−';
    const DAYFMT = new Intl.DateTimeFormat('en-CA', {timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'});
    const HOURFMT = new Intl.DateTimeFormat('en-GB', {timeZone: TZ, hour: '2-digit', hour12: false});
    const TIMEFMT = new Intl.DateTimeFormat('en-GB', {timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false});
    const DATEFMT = new Intl.DateTimeFormat('en-GB', {timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short'});
    const dayKey = ms => DAYFMT.format(new Date(ms));
    const hourOf = ms => +HOURFMT.format(new Date(ms)) % 24;
    const cents = x => Math.round(x * 100);
    const money = c => { const a = Math.abs(c), s = (Math.floor(a / 100)).toLocaleString('en-US') + '.' + String(a % 100).padStart(2, '0'); return (c > 0 ? '+$' : c < 0 ? MINUS + '$' : '$') + s; };
    const moneyWhole = c => { const a = Math.floor((Math.abs(c) + 50) / 100); if (!a) return '$0'; return (c > 0 ? '+$' : MINUS + '$') + a.toLocaleString('en-US'); };
    const moneyCell = c => { const a = Math.floor((Math.abs(c) + 50) / 100); if (a >= 1000) { const k = Math.floor(a / 100 + 0.5) / 10; return (c > 0 ? '+$' : MINUS + '$') + String(k).replace(/\.0$/, '') + 'k'; } return moneyWhole(c); };
    const rTxt = (r, dp) => r == null ? '—' : (r > 0 ? '+' : r < 0 ? MINUS : '') + Math.abs(r).toFixed(dp) + 'R';
    const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '—';
    const dur = ms => { const m = Math.round(ms / 60000); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h'; };
    const ACCT = Object.fromEntries(D.accounts.map(a => [a.id, a]));
    const SHORT = {paper: 'Paper', 'ctrader-demo': 'cTrader demo', 'ctrader-live': 'cTrader REAL'};
    const acctCls = id => (ACCT[id] && ACCT[id].cls) || id;
    const acctShort = id => (ACCT[id] && (ACCT[id].short || ACCT[id].label)) || SHORT[id] || id;
    const fmtTf = tf => tf ? String(tf).trim().toUpperCase() : '';
    const TF_ORDER = ['1M', '5M', '15M', '30M', '1H', '4H', '1D', '1W'];

    /* ── trades: fills → positions, the same rule as the Portfolio (partials netted, flat within half a cent) ── */
    function buildPositions() {
      const g = new Map();
      D.paperFills.forEach(t => {
        const key = 'paper|' + (t.id != null ? 'id' + t.id : t.sym + '|' + t.type) + '@' + t.entry;
        let p = g.get(key);
        if (!p) g.set(key, p = {key, account: 'paper', sym: t.sym, pair: t.pair, side: t.type, entry: t.entry, sl0: t.sl0, tp0: t.tp0, risk0: t.risk0 > 0 ? t.risk0 : null,
          openTime: t.openTime, closeTime: 0, decisionId: t.decisionId, fromApp: true, ref: '#' + t.id, fills: [], tf: t.tf ? String(t.tf).trim().toLowerCase() : null, bal0: t.bal0 || null, spread0: t.spread0 ?? null, aria0: t.aria0 ?? null, fromOrder: !!t.fromOrder, setupName: t.setupName || null,
          mode: (t.mode === 'apex' || String(t.id || '').startsWith('apex-') || String(t.reason || '').startsWith('APEX')) ? 'apex' : t.mode === 'quick' ? 'quick' : 'guided'});
        if (!p.setupName && t.setupName) p.setupName = t.setupName;
        if (t.mx != null) { p.tracked = true; p.mx = p.mx == null ? t.mx : Math.max(p.mx, t.mx); } if (t.mn != null) p.mn = p.mn == null ? t.mn : Math.min(p.mn, t.mn);
        if (p.bal0 == null && t.bal0) p.bal0 = t.bal0;
        p.fills.push({closeTime: t.closeTime, c: cents(t.pnl), volume: t.volume, exit: t.exit, reason: t.reason});
      });
      (D.importedFills || []).forEach(t => {
        const acct = t._acct || 'import:default';
        const key = acct + '|' + (t.id || t.closeTime) + '@' + t.entry;
        let p = g.get(key);
        if (!p) g.set(key, p = {key, account: acct, sym: t.sym, pair: t.pair || t.sym, side: t.type, entry: t.entry, sl0: t.sl0 ?? null, tp0: t.tp0 ?? null, risk0: t.risk0 > 0 ? t.risk0 : null,
          openTime: t.openTime || t.closeTime, closeTime: 0, decisionId: null, fromApp: false, fromImport: true, ref: '#' + (t.id || 'imp'), fills: [], tf: t.tf ? String(t.tf).trim().toLowerCase() : null,
          gross: t.gross || 0, comm: t.commission || 0, swap: t.swap || 0, mode: 'guided'});
        p.fills.push({closeTime: t.closeTime, c: cents(t.pnl), volume: t.volume, exit: t.exit, reason: t.reason || 'Manual'});
      });
      D.ctraderDeals.filter(d => d.kind === 'close').forEach(d => {
        const key = d.account + '|' + d.position;
        let p = g.get(key);
        if (!p) g.set(key, p = {key, account: d.account, sym: d.app, pair: d.symbol, side: d.side, entry: d.entry, sl0: d.sl0, tp0: d.tp0, risk0: d.risk0 > 0 ? d.risk0 : null,
          openTime: d.opened, closeTime: 0, decisionId: d.decisionId, fromApp: d.fromApp, ref: 'position ' + d.position, fills: [], tf: d.tf ? String(d.tf).trim().toLowerCase() : null, check: null, gross: 0, comm: 0, swap: 0,
          riskPctPlan: d.riskPct ?? null, unitsOnly: !d.lotsKnown, units: 0, mode: 'guided'});
        if (!p.tf && d.tf) p.tf = String(d.tf).trim().toLowerCase();
        p.units += d.units || 0;
        p.fills.push({closeTime: d.time, c: cents(d.pnl), volume: d.lots, exit: d.price, reason: d.reason});
        if (d.check) p.check = d.check; p.gross += d.gross || 0; p.comm += d.commission || 0; p.swap += d.swap || 0;
      });
      return [...g.values()].map(p => {
        p.fills.sort((a, b) => a.closeTime - b.closeTime);
        p.c = p.fills.reduce((a, f) => a + f.c, 0);
        p.closeTime = p.fills[p.fills.length - 1].closeTime;
        p.volume = +p.fills.reduce((a, f) => a + f.volume, 0).toFixed(2);
        p.exit = p.fills.reduce((a, f) => a + f.exit * f.volume, 0) / p.fills.reduce((a, f) => a + f.volume, 0);
        p.reason = p.fills[p.fills.length - 1].reason;
        p.res = p.c > 0 ? 'win' : p.c < 0 ? 'loss' : 'flat';
        p.r = p.risk0 ? (p.c / 100) / p.risk0 : null;
        p.dec = p.decisionId ? D.decisions[p.decisionId] || null : null;
        if (!p.tf && p.dec && p.dec.timeframe) p.tf = String(p.dec.timeframe).trim().toLowerCase();
        p.setup = (p.dec && p.dec.pre && p.dec.pre.reasons && p.dec.pre.reasons[0]) || p.setupName || null;
        p.aria = p.dec && p.dec.aria ? p.dec.aria.score : null;
        p.reviewed = !!(p.dec && p.dec.review && p.dec.review.status === 'reviewed');
        p.tags = p.dec ? (p.dec.tags || []).slice() : [];
        p.noteTxt = p.dec ? p.dec.note || '' : '';
        p.events = p.dec ? p.dec.events : [];
        p.conf = p.dec && p.dec.pre ? p.dec.pre.confidence || null : null;
        if (p.aria == null && p.aria0 != null) p.aria = p.aria0;
        const d0 = p.sl0 != null ? Math.abs(p.entry - p.sl0) : 0;
        if (d0 && p.mx != null && p.mn != null) { const up = p.side === 'buy'; p.mfeR = (up ? p.mx - p.entry : p.entry - p.mn) / d0; p.maeR = (up ? p.mn - p.entry : p.entry - p.mx) / d0; p.mfeSrc = 'tracked while open'; }
        const ann = (D.notes || {})['trade:' + p.key] || {};
        if (ann.tags) p.tags = ann.tags.slice(); if (ann.note) p.noteTxt = ann.note; p.follow = ann.follow || null; p.why = ann.why || null;
        p.playbookId = ann.playbookId || null; p.plan = ann.plan && ann.plan.tf ? ann.plan : null;
        p.checkedRules = Array.isArray(ann.checkedRules) ? ann.checkedRules.slice() : [];
        p.grade = ann.grade || null; p.exec = ann.exec || null; p.noBook = ann.noBook || null; p.feelIn = ann.feelIn || null; p.feelOut = ann.feelOut || null; p.done = ann.done || null;
        if (p.aria == null && ann.aria != null) p.aria = ann.aria;
        if (!p.pair || p.account === 'paper') p.pair = p.pair || p.sym;
        return p;
      }).sort((a, b) => a.closeTime - b.closeTime);
    }
    const POS = buildPositions();
    if (window.JPRO && typeof window.JPRO.applyCachedExcursions === 'function') window.JPRO.applyCachedExcursions(POS);
    const JPRO_STATE = {
      playbooks: Array.isArray(D.playbooks) ? D.playbooks.slice() : (window.JPRO ? window.JPRO.getPlaybooksLocal() : []),
      missed: Array.isArray(D.missed) ? D.missed.slice() : (window.JPRO ? window.JPRO.getMissedLocal() : []),
      imports: D.imports || {accounts: [], fillsByAccount: {}},
      feedback: Array.isArray(D.feedback) ? D.feedback.slice() : [],
      shareEnabled: D.shareEnabled !== false,
      mentorStudents: Array.isArray(D.mentorStudents) ? D.mentorStudents.slice() : [],
      isTeacher: !!D.isTeacher,
      inspecting: D.inspecting || null,
      readOnly: !!D.inspecting,
      wi: {maxLossR: null, maxDailyLosses: null, stripHabits: false, onlyAPlus: false, fixedTargetR: null},
      hydratingTxt: '',
      mentorQuery: '',
    };
    const RAW_NOTES = D.notes || {};
    const dayNoteVal = (acct, dateKey) => {
      if (acct && acct !== 'all') {
        const exact = RAW_NOTES['day:' + acct + ':' + dateKey];
        if (exact && exact.text) return exact.text;
        if (acct === 'paper') return (RAW_NOTES['day:' + dateKey] && RAW_NOTES['day:' + dateKey].text) || '';
        return '';
      }
      if (RAW_NOTES['day:' + dateKey] && RAW_NOTES['day:' + dateKey].text) return RAW_NOTES['day:' + dateKey].text;
      for (const a of D.accounts) {
        const hit = RAW_NOTES['day:' + a.id + ':' + dateKey];
        if (hit && hit.text) return hit.text;
      }
      return '';
    };
    const ruleNoteVal = (acct, weekKey) => {
      if (acct && acct !== 'all') {
        const exact = RAW_NOTES['rule:' + acct + ':' + weekKey];
        if (exact && exact.rule) return exact.rule;
        if (acct === 'paper') return (RAW_NOTES['rule:' + weekKey] && RAW_NOTES['rule:' + weekKey].rule) || null;
        return null;
      }
      return (RAW_NOTES['rule:' + weekKey] && RAW_NOTES['rule:' + weekKey].rule) || null;
    };

    /* ── view state ── */
    const ST = {acct: 'paper', tab: 'cal', unit: '$', y: 2026, m: 11, f: {pair: '', tf: '', setup: '', res: '', aria: '', mode: ''}, day: null, trade: null,
      range: null, rangeMode: false, rangeA: null, hview: 'trades', hopen: null, sort: 'new', csv: false, all: false, tk: {pair: '', hour: null, aria: 7, since: 'none', losses: 0, today: 0}};
    /* Decisions not to trade (static/stand-aside-v1.js) sit beside the trades and never in their numbers. One is
       open when ST.trade is 'aside:' and its id. A mentor's view of a student has none: they stay private. */
    const ASIDES = (D.asides || []).slice().sort((a, b) => a.created_at - b.created_at), asideDay = a => dayKey(a.created_at * 1000);
    const asidePair = a => window.StandAside ? window.StandAside.label(a.symbol) : a.symbol;
    const months = [...new Set(POS.flatMap(p => p.fills.map(f => dayKey(f.closeTime).slice(0, 7))).concat(ASIDES.map(a => asideDay(a).slice(0, 7))))].sort();
    const ariaBand = s => s == null ? 'none' : s >= 8 ? '80' : s === 7 ? '70' : 'low';
    const ARIA_LABEL = {'80': '80% or more', '70': '70% (7/10)', low: '60% or less', none: 'Not checked'};
    function inScope(p) {
      if (ST.acct !== 'all' && p.account !== ST.acct) return false;
      const f = ST.f;
      if (f.pair && p.pair !== f.pair) return false;
      if (f.tf && (fmtTf(p.tf) || 'none') !== f.tf) return false;
      if (f.setup && (p.setup || 'none') !== f.setup) return false;
      if (f.res && p.res !== f.res) return false;
      if (f.aria && ariaBand(p.aria) !== f.aria) return false;
      if (f.mode && p.mode !== f.mode) return false;
      if (ST.range) { const k = dayKey(p.closeTime); if (k < ST.range.a || k > ST.range.b) return false; }
      return true;
    }
    const scoped = () => POS.filter(inScope);
    const asidesOn = key => ASIDES.filter(a => { const f = ST.f; return asideDay(a) === key && (ST.acct === 'all' || ST.acct === 'paper') && (!f.pair || asidePair(a) === f.pair) && (!f.tf || fmtTf(String(a.timeframe).toLowerCase()) === f.tf) && !f.setup && !f.res && !f.aria && !f.mode; });

    /* day buckets: money by the day each fill closed (as the Portfolio's "today"),
       trades and wins by the day a position finally closed (as the Portfolio's win rate) */
    function buckets(list) {
      const b = new Map(), get = k => b.get(k) || (b.set(k, {key: k, c: 0, trades: [], partial: 0, wins: 0, losses: 0, flat: 0, r: 0, rN: 0}), b.get(k));
      list.forEach(p => {
        p.fills.forEach((f, i) => { const d = get(dayKey(f.closeTime)); d.c += f.c; if (i < p.fills.length - 1) d.partial++; });
        const d = get(dayKey(p.closeTime));
        d.trades.push(p); d[p.res === 'win' ? 'wins' : p.res === 'loss' ? 'losses' : 'flat']++;
        if (p.r != null) { d.r += p.r; d.rN++; }
      });
      return b;
    }
    function stopDays(list) {   // the daily stop: three losing positions in a day on one account (paper and cTrader both enforce it)
      const n = new Map();
      list.forEach(p => { if (p.res === 'loss') { const k = p.account + '|' + dayKey(p.closeTime); n.set(k, (n.get(k) || 0) + 1); } });
      const days = new Set();
      n.forEach((v, k) => { if (v >= 3) days.add(k.split('|')[1]); });
      return days;
    }
    function summarize(list, monthKey) {
      const inM = list.filter(p => dayKey(p.closeTime).startsWith(monthKey));
      const b = buckets(list), days = [...b.values()].filter(d => d.key.startsWith(monthKey));
      const c = days.reduce((a, d) => a + d.c, 0);
      const w = inM.filter(p => p.res === 'win'), l = inM.filter(p => p.res === 'loss');
      const withR = inM.filter(p => p.r != null);
      const gw = w.reduce((a, p) => a + p.c, 0), gl = l.reduce((a, p) => a + p.c, 0);
      let run = 0, peak = 0, dd = 0, ws = 0, ls = 0, cw = 0, cl = 0;
      inM.forEach(p => { run += p.c; peak = Math.max(peak, run); dd = Math.min(dd, run - peak);
        if (p.res === 'win') { cw++; cl = 0; } else if (p.res === 'loss') { cl++; cw = 0; } else { cw = 0; cl = 0; } ws = Math.max(ws, cw); ls = Math.max(ls, cl); });
      const traded = days.filter(d => d.c !== 0 || d.trades.length);
      return {list: inM, days, c, n: inM.length, wins: w.length, losses: l.length, flat: inM.length - w.length - l.length,
        avgR: withR.length ? withR.reduce((a, p) => a + p.r, 0) / withR.length : null, rN: withR.length,
        pf: gl ? gw / -gl : null, gw, gl, avgW: w.length ? gw / w.length : null, avgL: l.length ? gl / l.length : null,
        best: traded.length ? traded.reduce((a, d) => d.c > a.c ? d : a) : null, worst: traded.length ? traded.reduce((a, d) => d.c < a.c ? d : a) : null,
        green: days.filter(d => d.c > 0).length, red: days.filter(d => d.c < 0).length, dd, ws, ls,
        big: inM.length ? inM.reduce((a, p) => p.c > a.c ? p : a) : null, bigL: inM.length ? inM.reduce((a, p) => p.c < a.c ? p : a) : null,
        exp: inM.length ? inM.reduce((a, p) => a + p.c, 0) / inM.length : null};
    }

    /* ── chart snapshots: illustrative bars around the entry and exit (the app uses its saved snapshot bars) ── */
    function seeded(str) { let s = 0; for (const ch of str) s = (s * 31 + ch.charCodeAt(0)) % 2147483647; return () => (s = s * 16807 % 2147483647) / 2147483647; }

    /* ── rendering ── */
    const LOCK = '<svg viewBox="0 0 12 12"><rect x="2" y="5.5" width="8" height="5.5" rx="1.2" fill="currentColor"/><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
    const PEN = '<svg viewBox="0 0 12 12"><path d="M2 10l.6-2.4L8 2.2 9.8 4 4.4 9.4z" fill="currentColor"/></svg>';
    const PAUSE = '<svg viewBox="0 0 12 12" style="color:var(--ink2)"><path d="M4 2.5v7M8 2.5v7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    const WARN = '<svg viewBox="0 0 16 16"><path d="M8 1.5l7 12.5H1z" fill="#f5b63a"/><path d="M8 6v4M8 11.6v.4" stroke="#3b2a06" stroke-width="1.6" stroke-linecap="round"/></svg>';
    const $ = id => ROOT.querySelector('#' + id);
    function toast(t) { const el = document.createElement('div'); el.className = 'toast'; el.textContent = t; ROOT.appendChild(el); setTimeout(() => el.remove(), 3600); }
    const monthKey = () => ST.y + '-' + String(ST.m + 1).padStart(2, '0');
    const monthName = () => new Date(Date.UTC(ST.y, ST.m, 15)).toLocaleString('en-GB', {month: 'long', year: 'numeric', timeZone: 'UTC'});
    const isPhone = () => !matchMedia('(min-width:960px)').matches;
    /* On a computer (1000px and wider) the journal matches the chart screen: tabs sit on the main panel. */
    const wide = () => matchMedia('(min-width:1000px)').matches;
    function placeTabs() {
      const t = ROOT.querySelector('.tabs'), dock = ROOT.querySelector('.tabdock'), hd = ROOT.querySelector('header.top');
      if (!t || !dock || !hd) return;
      if (wide()) { if (t.parentNode !== dock) dock.appendChild(t); } else if (t.parentNode !== hd) hd.appendChild(t);
    }
    function spark(S) {
      const days = S.days.slice().sort((a, b) => a.key < b.key ? -1 : 1); if (!days.length) return '';
      const pts = [0]; let run = 0; days.forEach(d => { run += d.c; pts.push(run); });
      const lo = Math.min(...pts), hi = Math.max(...pts), sp = (hi - lo) || 1, W = 200, H = 46;
      const xy = pts.map((v, i) => [(i / (pts.length - 1 || 1)) * W, 4 + (hi - v) / sp * (H - 8)]);
      const line = xy.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' '), col = run >= 0 ? '#2FBF9B' : '#F0564F';
      return `<div class="spk" aria-hidden="true"><span>Equity ${periodLabel()}</span><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="jvspg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs><path d="${line} L${W} ${H} L0 ${H}Z" fill="url(#jvspg)"/><path d="${line}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg></div>`;
    }
    let habMini = {sig: '', html: ''};
    function habitsCard() {
      const L = scoped(), sig = ST.acct + ':' + L.length + ':' + L.reduce((a, p) => a + p.c, 0);
      if (habMini.sig === sig) return habMini.html;
      let html = '';
      try {
        const H = habitsFor(L), costly = H.filter(h => h.k && h.rNet < 0 && ST_ORDER.slice(0, 3).includes(h.status));
        const U = L.filter(p => costly.some(h => h.F.includes(p))), uR = U.filter(p => p.r != null).reduce((a, p) => a + p.r, 0), uC = U.reduce((a, p) => a + p.c, 0);
        const top = costly.slice().sort((a, b) => ST_ORDER.indexOf(a.status) - ST_ORDER.indexOf(b.status) || a.rNet - b.rNet).slice(0, 3);
        html = `<div class="card panel hmini"><div class="hm-h"><span class="hm-ai">A</span>Habits ${ST.range || Object.values(ST.f).some(Boolean) ? 'in view' : 'on this account'}</div>` +
          (L.length ? `<div class="hm-big ${uC < 0 ? 'neg' : uC > 0 ? 'pos' : ''}">${U.length} of ${L.length} trades · ${rTxt(uR, 1)} · ${money(uC)}</div><div class="meta">caught by a costly habit, each trade counted once</div>` : '<div class="meta">No closed trades yet.</div>') +
          top.map(x => `<div class="hm-row"><div class="hm-t"><b>${esc(CK[x.id].name)}${x.label ? ', ' + esc(x.label) : ''}</b><span class="chip ${ST_CLS[x.status]}">${x.status}</span></div><small><span class="neg">${x.k} trade${x.k === 1 ? '' : 's'} · ${rTxt(x.rNet, 1)} · ${money(x.c)}</span> · won ${pct(x.won, x.k)} against ${pct(x.restWon, x.restN)}</small></div>`).join('') +
          `<button class="hm-link" data-tab="habits">See all habits and what Coach suggests →</button></div>`;
      } catch (_) { html = ''; }
      habMini = {sig, html};
      return html;
    }
    const shortD = key => new Date(Date.parse(key + 'T12:00:00Z')).toLocaleString('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'});
    const periodLabel = () => ST.range ? (ST.range.a === ST.range.b ? shortD(ST.range.a) : shortD(ST.range.a) + '–' + shortD(ST.range.b)) : 'this month';

    function renderAccts() {
      const opts = D.accounts.map(a => [a.id, acctCls(a.id), acctShort(a.id)]).concat(D.accounts.length > 1 ? [['all', 'all', 'All accounts']] : []);
      $('jvaccts').innerHTML = opts.map(([id, cls, t]) => `<button class="acct ${esc(cls)}" data-acct="${esc(id)}" aria-pressed="${ST.acct === id}">${esc(t)}</button>`).join('');
    }
    function filterBar(list) {
      const base = POS.filter(p => ST.acct === 'all' || p.account === ST.acct);
      const pairs = [...new Set(base.map(p => p.pair))].sort();
      const tfs = [...new Set(base.map(p => fmtTf(p.tf)).filter(Boolean))].sort((a, b) => (TF_ORDER.indexOf(a) + 1 || 99) - (TF_ORDER.indexOf(b) + 1 || 99));
      const hasNoTf = tfs.length && base.some(p => !fmtTf(p.tf));
      const setups = [...new Set(base.map(p => p.setup || 'none'))].sort();
      const sel = (k, all, items) => `<select id="jvf_${k}" data-f="${k}" class="${ST.f[k] ? 'on' : ''}" aria-label="${all}"><option value="">${all}</option>${items.map(([v, t]) => `<option value="${esc(v)}" ${ST.f[k] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
      const any = Object.values(ST.f).some(Boolean) || ST.range;
      const rl = ST.range ? (ST.range.a === ST.range.b ? shortD(ST.range.a) : shortD(ST.range.a) + '–' + shortD(ST.range.b)) : '';
      return `<div class="filters">${ST.range ? `<button class="rchip" id="jvclearRange" aria-label="Clear dates ${rl}">${rl} ✕</button>` : ''}${ST.tab === 'cal' && !ST.range ? `<button class="rchip ${ST.rangeMode ? 'pick' : ''}" id="jvpickRange" aria-pressed="${ST.rangeMode}">${ST.rangeMode ? (ST.rangeA ? 'Now tap the last day' : 'Tap the first day') : 'Pick dates'}</button>` : ''}${sel('pair', 'All pairs', pairs.map(p => [p, p]))}${tfs.length || ST.f.tf ? sel('tf', 'All timeframes', tfs.map(tf => [tf, tf]).concat(hasNoTf ? [['none', 'No timeframe']] : [])) : ''}${sel('setup', 'All setups', setups.map(s => [s, s === 'none' ? 'No setup recorded' : s]))}${sel('res', 'Wins and losses', [['win', 'Wins'], ['loss', 'Losses'], ['flat', 'Break-even']])}${sel('aria', 'Any ARIA score', ['80', '70', 'low', 'none'].map(b => [b, 'ARIA ' + ARIA_LABEL[b]]))}${base.some(p => p.mode === 'quick' || p.mode === 'apex') || ST.f.mode ? sel('mode', 'All execution modes', [['apex', 'APEX Autonomous'], ['quick', 'Quick trades'], ['guided', 'Guided trades']]) : ''}${any ? '<button class="clear" id="jvclearF">Clear</button>' : ''}</div>`;
    }
    function level(c, max) { if (!c) return ''; const k = Math.abs(c) / (max || 1); const n = k > 0.66 ? 3 : k > 0.25 ? 2 : 1; return (c > 0 ? 'p' : 'l') + n; }
    function renderCal() {
      const list = scoped(), mk = monthKey(), S = summarize(list, ST.range ? '' : mk), b = buckets(list), stops = stopDays(list);
      const first = new Date(Date.UTC(ST.y, ST.m, 1)), lead = (first.getUTCDay() + 6) % 7, daysIn = new Date(Date.UTC(ST.y, ST.m + 1, 0)).getUTCDate();
      const today = dayKey(D.asOf), max = Math.max(1, ...S.days.map(d => Math.abs(d.c)));
      const mi = months.indexOf(mk);
      let h = `<div class="monthbar"><button class="nav" id="jvprevM" aria-label="Previous month" ${mi <= 0 ? 'disabled' : ''}>‹</button><h2 id="jvmonthTitle">${monthName()}</h2>
        <div style="display:flex;gap:8px;align-items:center"><div class="unit" role="group" aria-label="Show days in"><button data-unit="$" aria-pressed="${ST.unit === '$'}">$</button><button data-unit="R" aria-pressed="${ST.unit === 'R'}">R</button></div>
        <button class="nav" id="jvnextM" aria-label="Next month" ${mi >= months.length - 1 ? 'disabled' : ''}>›</button></div></div>`;
      h += `<div class="sum" id="jvmonthSum"><div class="big"><span>Net ${periodLabel()}</span><b class="${S.c > 0 ? 'pos' : S.c < 0 ? 'neg' : ''}" data-k="net">${money(S.c)}</b></div>
        <div><span>Trades</span><b data-k="trades">${S.n}</b></div><div><span>Win rate</span><b data-k="winrate">${pct(S.wins, S.n)}</b></div>
        <div><span>Average R</span><b data-k="avgr">${rTxt(S.avgR, 2)}</b></div><div><span>Green · red</span><b data-k="days">${S.green} · ${S.red}</b></div>${spark(S)}</div>`;
      h += filterBar(list);
      h += '<div class="cal" id="jvcal">' + ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="dow">${d}</div>`).join('') + '<div class="dow wk">Week</div>';
      const cells = Math.ceil((lead + daysIn) / 7) * 7;
      let wk = {c: 0, n: 0, i: 1, w: 0}; const weeks = [];
      for (let i = 0; i < cells; i++) {
        const dn = i - lead + 1;
        if (dn < 1 || dn > daysIn) h += `<div class="day out" aria-hidden="true"><span class="d"></span></div>`;
        else {
          const key = mk + '-' + String(dn).padStart(2, '0'), d = b.get(key);
          const c = d ? d.c : 0, n = d ? d.trades.length : 0, future = key > today;
          const cls = ['day', d ? level(c, max) : '', key === today ? 'today' : '', ST.day === key ? 'sel' : '', ST.range && (key < ST.range.a || key > ST.range.b) ? 'dim' : '', ST.rangeA === key ? 'ra' : ''].join(' ');
          const val = !d ? '' : ST.unit === 'R' ? (d.rN ? rTxt(d.r, 1) : '—') : moneyCell(c);
          const ticks = d ? d.trades.slice(0, 6).map(p => `<i class="${p.res === 'win' ? '' : p.res === 'loss' ? 'l' : 'f'}"></i>`).join('') + (n > 6 ? `<em>+${n - 6}</em>` : '') : '';
          const aside = asidesOn(key).length, marks = (stops.has(key) ? LOCK : '') + (aside ? PAUSE : '') + (dayNoteVal(ST.acct, key) ? PEN : '');
          const label = `${key}: ${d ? money(c) + ', ' + n + ' trade' + (n === 1 ? '' : 's') : future ? 'upcoming' : 'no trades'}${aside ? ', stood aside' : ''}`;
          h += `<button class="${cls}" data-day="${key}" data-c="${c}" data-n="${n}" aria-label="${label}" ${future && !d ? 'disabled' : ''}>
            <span class="d">${dn}</span>${marks ? `<span class="mk">${marks}</span>` : ''}<span><span class="v">${val}</span>${d ? `<span class="n">${n} trade${n === 1 ? '' : 's'}${d.partial ? ' · part' : ''}</span>` : ''}<span class="ticks">${ticks}</span></span></button>`;
          if (d) { wk.c += c; wk.n += n; wk.w += d.wins; }
        }
        if (i % 7 === 6) {
          const has = wk.n || wk.c;
          weeks.push(Object.assign({}, wk));
          h += `<button class="week" data-week="${wk.i}" aria-label="Week ${wk.i}"><span>Week ${wk.i}</span><b class="${wk.c > 0 ? 'pos' : wk.c < 0 ? 'neg' : ''}" data-wc="${wk.c}">${has ? money(wk.c) : '—'}</b><span>${wk.n} trade${wk.n === 1 ? '' : 's'}${wk.n ? ' · ' + pct(wk.w, wk.n) + ' won' : ''}</span></button>`;
          wk = {c: 0, n: 0, i: wk.i + 1, w: 0};
        }
      }
      h += '</div>';
      h += `<div class="weeks" id="jvweeks">${weeks.map(w => `<div class="wrow"><span>Week ${w.i}</span><span>${w.n} trade${w.n === 1 ? '' : 's'}${w.n ? ' · ' + pct(w.w, w.n) + ' won' : ''}</span><b class="${w.c > 0 ? 'pos' : w.c < 0 ? 'neg' : ''}" data-wc="${w.c}">${w.n || w.c ? money(w.c) : '—'}</b></div>`).join('')}</div>`;
      h += `<div class="legend"><span>Loss <span class="sw"><i style="background:var(--down)"></i><i style="background:#f9bdc2"></i><i style="background:#fde5e7"></i><i style="background:#e1f5ef"></i><i style="background:#b4e8d7"></i><i style="background:var(--up)"></i></span> Profit</span>
        <span><span class="sw"><i style="background:var(--up);width:5px"></i><i style="background:var(--down);width:5px"></i></span> one tick per trade</span><span>${LOCK} daily stop hit</span><span>${PEN} day note</span>${ASIDES.length ? `<span>${PAUSE} stood aside</span>` : ''}</div>`;
      if (D.asides === null) h += '<p class="hint">Your Stand Aside entries could not be loaded. Close the journal and open it again.</p>';
      if (ST.range) h += `<p class="hint">Showing ${periodLabel()}: the totals, stats, habits and review queue all follow these dates.</p>`;
      h += `<p class="hint">A day's money is what closed that day; a trade is counted on the day it fully closed, with partial closes netted, as in Portfolio. Days use this device's time zone.</p>`;
      $('jvmainCard').innerHTML = h;
    }

    function tradeRow(p) {
      return `<button class="trow" data-trade="${esc(p.key)}">
        <span><span class="l1">${esc(p.pair)} <span class="side-b ${p.side}">${p.side}</span>${p.tf ? `<span class="chip" data-k="tf-chip">${esc(fmtTf(p.tf))}</span>` : ''}${p.mode === 'apex' ? '<span class="chip apex">⚡ APEX</span>' : p.mode === 'quick' ? '<span class="chip quick">Quick</span>' : ''}${ST.acct === 'all' ? `<span class="chip ${esc(acctCls(p.account))}">${esc(acctShort(p.account))}</span>` : ''}${p.dec && !p.reviewed ? '<span class="chip todo">To review</span>' : ''}</span>
        <span class="l2">${ST.tab !== 'cal' ? esc(shortD(dayKey(p.closeTime))) + ' · ' : ''}${TIMEFMT.format(new Date(p.openTime))}–${TIMEFMT.format(new Date(p.closeTime))} · ${esc(p.setup || 'No setup recorded')}${p.aria != null ? ' · ARIA ' + p.aria * 10 + '%' : ''}</span></span>
        <span class="pl ${p.c > 0 ? 'pos' : p.c < 0 ? 'neg' : ''}">${money(p.c)}<small>${rTxt(p.r, 2)}</small></span></button>`;
    }
    function dayPanel(key) {
      const list = scoped(), d = buckets(list).get(key), stops = stopDays(list);
      const label = DATEFMT.format(new Date(Date.parse(key + 'T12:00:00Z')));
      let h = `<h3 id="jvdayTitle">${label}</h3>`;
      if (!d) return h + `<p class="empty">No trades closed this day${Object.values(ST.f).some(Boolean) ? ' that match the filters' : ''}.</p>` + asideList(key) + noteBox(key);
      const n = d.trades.length;
      h += `<div class="meta"><b class="${d.c > 0 ? 'pos' : d.c < 0 ? 'neg' : ''}" data-k="daynet">${money(d.c)}</b> · ${n} trade${n === 1 ? '' : 's'} closed · ${pct(d.wins, n)} won${d.rN ? ' · ' + rTxt(d.r, 2) : ''}</div>`;
      { const ans = d.trades.filter(p => p.follow), yes = ans.filter(p => p.follow === 'Yes').length, br = d.trades.filter(brokeRules).length, v = window.TDAY && !JPRO_STATE.inspecting && !headless ? (() => { try { return TDAY.view(key); } catch (_) { return null; } })() : null;
        h += `<div class="meta" data-k="daycare">${[br ? `${br} rule break${br === 1 ? '' : 's'}` : 'No rule broken', ans.length ? `plan followed on ${yes} of ${ans.length}` : 'not reviewed yet', v && v.ready ? 'prepared' : '', v && v.result === 'kept' ? 'day kept' : ''].filter(Boolean).join(' · ')}</div>`; }
      if (stops.has(key)) h += `<div class="alert">${WARN}<span>Daily stop: three losing trades on this account, so new trades were blocked until the next day.</span></div>`;
      const partOnly = list.filter(p => p.fills.slice(0, -1).some(f => dayKey(f.closeTime) === key) && dayKey(p.closeTime) !== key);
      h += `<div class="tlist">${d.trades.slice().sort((a, b) => a.closeTime - b.closeTime).map(tradeRow).join('')}</div>`;
      if (partOnly.length) h += `<p class="hint">Also includes a partial close of ${partOnly.map(p => esc(p.pair) + ' ' + p.side).join(', ')} (${money(partOnly.reduce((a, p) => a + p.fills.filter(f => dayKey(f.closeTime) === key).reduce((x, f) => x + f.c, 0), 0))}); that trade counts on the day it fully closed.</p>`;
      return h + asideList(key) + noteBox(key);
    }
    const asideHead = a => `${esc(asidePair(a))} ${a.side ? `<span class="side-b ${a.side}">${a.side}</span>` : ''}<span class="chip">${esc(fmtTf(String(a.timeframe).toLowerCase()) || '')}</span><span class="chip" data-k="aside">Stand Aside</span>`;
    function asideList(key) {
      const L = asidesOn(key); if (!L.length) return '';
      return `<span class="lb">Stood aside</span><div class="tlist" data-k="asides">${L.map(a => asideRow(a, TIMEFMT.format(new Date(a.created_at * 1000)))).join('')}</div>`;
    }
    const asideRow = (a, when, more) => `<button class="trow" data-trade="aside:${esc(a.id)}"><span><span class="l1">${asideHead(a)}</span><span class="l2">${when} · ${esc(a.reason_label)} · ${esc(a.verdict.label)}${more ? '<br>' + more : ''}</span></span></button>`;
    /* What was known then is locked and shown first; anything written afterwards is kept under its own heading. */
    function asidePanel(a) {
      const e = a.evidence, g = e.aria.gates, names = v => g.filter(x => x.pass === v).map(x => x.name).join(', '), when = t => esc(DATEFMT.format(new Date(t * 1000))) + ' ' + TIMEFMT.format(new Date(t * 1000));
      const fx = (k, v) => v ? `<div><span>${k}</span><b>${esc(v)}</b></div>` : '', say = (k, v) => v ? `<span class="lb">${k}</span><p style="margin:0;overflow-wrap:anywhere">${esc(v)}</p>` : '';
      const aria = !e.aria.known ? 'Not available' : e.aria.state === 'neutral' ? 'No direction' : e.aria.state === 'paused' ? 'Paused' : `${e.aria.score} of ${e.aria.total} met, ${e.aria.dir}`;
      const news = !e.news.known ? 'Not loaded' : e.news.cls === 'win' ? 'Inside your pause' : e.news.cls === 'na' ? 'Not affected' : 'Outside your pause';
      return `${ST.day ? `<button class="back" data-back="1">‹ ${esc(DATEFMT.format(new Date(Date.parse(ST.day + 'T12:00:00Z'))))}</button>` : ''}
        <div class="l1" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-weight:700">${asideHead(a)}</div>
        <h3 id="jvasideTitle" style="margin-top:10px">${esc(a.verdict.label)}</h3>${a.verdict.because.map(x => `<p style="margin:6px 0 0">${esc(x)}</p>`).join('')}
        ${a.verdict.also.length ? `<p class="hint">${a.verdict.code === 'supported' ? 'On the other side' : 'Also true at the time'}: ${a.verdict.also.map(esc).join(' ')}</p>` : ''}
        <span class="lb" style="margin-top:18px">What you knew then · locked</span>
        <div class="facts" data-k="then">${fx('Saved', DATEFMT.format(new Date(a.created_at * 1000)) + ' ' + TIMEFMT.format(new Date(a.created_at * 1000)))}${fx('Reason', a.reason_label)}${fx('Price', e.price == null ? '' : e.price.toLocaleString('en-US', {maximumFractionDigits: 5}))}${fx('Session', e.session)}${fx('ARIA', aria)}${fx('Playbook', a.setup ? `${a.setup}: ${e.plan.met} of ${e.plan.total} met` : '')}${fx('News', news)}${fx('Limits', !e.limits.known ? 'Not available' : e.limits.hits.length ? 'Reached' : 'None reached')}${fx('Risk on the ticket', e.risk.has_stop && e.risk.risk_pct != null ? e.risk.risk_pct.toFixed(2) + '%' : '')}${fx('Feeling', a.emotion)}</div>
        ${names(false) ? `<p class="hint">Checks not met: ${esc(names(false))}.</p>` : ''}${names(null) ? `<p class="hint">Checks that could not be read: ${esc(names(null))}.</p>` : ''}
        ${say('Your note', a.note)}${say('What would have changed your mind', a.reconsider)}
        <span class="lb" style="margin-top:18px">Added later</span>${(a.later || []).map(x => `<p style="margin:0 0 6px;overflow-wrap:anywhere"><span class="meta">${when(x.ts)}</span><br>${esc(x.text)}</p>`).join('')}
        ${a.reason === 'personal' ? '<p class="hint">No notes are kept with a personal reason.</p>' : `<textarea class="note" id="jvlater" maxlength="600" aria-label="Add a later note" placeholder="What you see now, looking back"></textarea><div class="acts" style="margin-top:8px"><button class="btn sm" data-later="${esc(a.id)}">Add note</button></div><div class="nsave" id="jvlaterSave" aria-live="polite">Kept apart from the record above. It never changes the verdict.</div>`}
        ${ST.tab === 'habits' ? '' : '<div class="acts"><button class="btn sm" data-hview="aside">See your Stand Aside patterns</button></div>'}`;
    }
    function addLater(btn) {
      const a = ASIDES.find(x => x.id === btn.dataset.later), txt = $('jvlater').value, say = t => { const n = $('jvlaterSave'); if (n) { n.className = 'nsave bad'; n.textContent = t; } };
      if (!txt.trim()) return say('Write a few words first.');
      btn.disabled = true;
      window.StandAside.addLater(a, txt).then(() => { if (ST.trade === 'aside:' + a.id) renderSide(); }).catch(e => { btn.disabled = false; say(e.message || 'Not saved. Try again.'); });
    }
    function noteBox(key) {
      if (ST.acct === 'all') {
        const combined = dayNoteVal('all', key);
        return `<label class="lb" for="jvdayNote">Day note</label><textarea class="note" id="jvdayNote" readonly placeholder="Choose a specific account above to write a note for that account.">${esc(combined)}</textarea><div class="nsave" id="jvdaySave">Viewing All accounts — select a specific account above to edit its daily note.</div>`;
      }
      const txt = dayNoteVal(ST.acct, key);
      const scopedKey = ST.acct + ':' + key;
      return `<label class="lb" for="jvdayNote">How did the day go? (${esc(acctShort(ST.acct))})</label><textarea class="note" id="jvdayNote" data-note="${esc(scopedKey)}" placeholder="One line on today: what you did well, what to change">${esc(txt)}</textarea><div class="nsave" id="jvdaySave" aria-live="polite">${txt ? 'Saved automatically as you type' : 'Saves automatically as you type'}</div>`;
    }

    function tradePanel(p) {
      const d = p.dec, emo = d && d.pre && d.pre.emotion, rev = d && d.review;
      let h = `${ST.day ? `<button class="back" data-back="1">‹ ${esc(DATEFMT.format(new Date(Date.parse(ST.day + 'T12:00:00Z'))))}</button>` : ''}
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center"><h3 style="margin:0">${esc(p.pair)}</h3><span class="side-b ${p.side}">${p.side}</span>${p.mode === 'apex' ? '<span class="chip apex">⚡ APEX Autonomous</span>' : p.mode === 'quick' ? '<span class="chip quick">Quick execution</span>' : ''}<span class="chip ${esc(acctCls(p.account))}">${esc(acctShort(p.account))}</span></div>
        <div class="big-pl ${p.c > 0 ? 'pos' : p.c < 0 ? 'neg' : ''}" data-k="tradenet">${money(p.c)} <span style="font-size:18px;color:var(--ink2)">${rTxt(p.r, 2)}</span></div>`;
      h += `<button class="btn pri jv-rv" data-act="full">${p.done ? 'Open the review' : 'Review this trade'}</button><div class="replay" data-theme="${isPhone() ? 'light' : 'dark'}" id="jvReplay"></div>`;
      if (p.dec && p.events === undefined && !p._evLoading) { p._evLoading = true; HOOKS.events(p).then(ev => { p.events = ev || []; if (ST.trade === p.key) renderSide(); }); }
      if (!p.fromApp) h += `<div class="alert">${WARN}<span>Opened in cTrader, not from PROTrader, so there is no entry snapshot or setup. You can still add notes and tags.</span></div>`;
      const fx = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
      const px = v => v == null ? '—' : (+v).toLocaleString('en-US', {maximumFractionDigits: 5});
      h += `<div class="facts">${fx('Entry → exit', px(p.entry) + ' → ' + px(+p.exit.toFixed(5)))}${fx('Size', p.unitsOnly ? (+p.units.toFixed(2)).toLocaleString('en-US') + ' units' : p.volume + ' lots')}${fx('Stop · target at entry', px(p.sl0) + ' · ' + px(p.tp0))}${fx('Planned R', p.sl0 != null && p.tp0 != null && p.entry !== p.sl0 ? (Math.abs(p.tp0 - p.entry) / Math.abs(p.entry - p.sl0)).toFixed(1) + 'R' : '—')}${fx('Risk at the stop', p.risk0 ? money(cents(p.risk0)).replace('+', '') : '—')}
        ${fx('Opened', esc(DATEFMT.format(new Date(p.openTime))) + ' ' + TIMEFMT.format(new Date(p.openTime)))}${fx('Entry timeframe', p.tf ? esc(fmtTf(p.tf)) : '—')}${fx('Held', dur(p.closeTime - p.openTime))}${fx('Closed by', esc(p.reason) + (p.fills.length > 1 ? ` (${p.fills.length} closes)` : ''))}${fx('Record', esc(p.ref))}
        ${fx('Realised R', rTxt(p.r, 2))}${p.mfeR != null ? fx('Best · worst on the way', `${rTxt(p.mfeR, 2)} · ${rTxt(p.maeR, 2)}`) : ''}${p.riskPct != null ? fx('Risk of account', p.riskPct.toFixed(2) + '%') : ''}${execFacts(p, fx)}
        ${p.fromApp ? fx('ARIA at entry', p.aria != null ? p.aria * 10 + '% · ' + p.aria + '/10' : '—') + fx('Setup', esc(p.setup || '—')) + fx('Confidence', d && d.pre.confidence ? d.pre.confidence + ' of 5' : '—') + fx('Feeling before', esc(emo || 'Not shared')) : ''}</div>`;
      h += `<label class="lb">What happened</label><ol class="tl" id="jvtimeline">${eventsFor(p)}</ol>`;
      if (p.flags && p.flags.size) h += `<div class="alert">${WARN}<span>Habits on this trade: ${[...p.flags].map(id => esc(CK[id].name)).join(', ')}.</span></div>`;
      if (p.fills.length > 1) h += `<p class="hint">${p.fills.map(f => `${f.volume} lots closed ${esc(DATEFMT.format(new Date(f.closeTime)))} ${TIMEFMT.format(new Date(f.closeTime))}: ${money(f.c)}`).join(' · ')}</p>`;
      h += `<label class="lb">Tags</label><div class="tags" id="jvtagBox">${['Asia session', 'London open', 'News nearby', 'Moved stop to BE', 'Took profit early', 'Counter-trend', 'Higher-TF zone', 'Revenge trade'].map(t => `<button class="tag ${p.tags.includes(t) ? 'on' : ''}" data-tag="${esc(t)}" aria-pressed="${p.tags.includes(t)}">${esc(t)}</button>`).join('')}</div>`;
      h += `<label class="lb" for="jvtradeNote">Notes</label><textarea class="note" id="jvtradeNote" data-tnote="${esc(p.key)}" placeholder="What did you see, and what would you do again?">${esc(p.noteTxt)}</textarea><div class="nsave" id="jvtradeSave" aria-live="polite">${p.noteTxt ? 'Saved automatically as you type' : 'Saves automatically as you type'}</div>`;
      h += followSeg(p);
      if (rev && rev.status === 'reviewed') h += `<p class="hint">Reviewed${rev.process_score != null ? `: process score ${Math.round(rev.process_score)} of 100` : ''}.</p>`;
      h += `<div class="acts"><button class="btn pri" data-act="chart">Open on chart</button>${p.dec ? `<button class="btn" data-act="review">${p.reviewed ? 'Edit review' : 'Review this trade'}</button>` : ''}</div>`;
      if (window.JPRO && typeof window.JPRO.renderTradeExtras === 'function') {
        h += window.JPRO.renderTradeExtras(p, JPRO_STATE.playbooks, JPRO_STATE.feedback, {isTeacher: JPRO_STATE.isTeacher, inspecting: !!JPRO_STATE.inspecting, readOnly: JPRO_STATE.readOnly});
      }
      return h;
    }

    function renderStats() {
      const list = scoped(), mk = monthKey(), S = summarize(list, ST.range ? '' : mk);
      const mi = months.indexOf(mk);
      let h = `<div class="monthbar"><button class="nav" id="jvprevM" aria-label="Previous month" ${mi <= 0 || ST.range ? 'disabled' : ''}>‹</button><h2>${ST.range ? periodLabel() : monthName()}</h2><button class="nav" id="jvnextM" aria-label="Next month" ${mi >= months.length - 1 || ST.range ? 'disabled' : ''}>›</button></div>`;
      h += `<div style="margin-top:10px">${filterBar(list)}</div>`;
      const k = (t, v, s, cls) => `<div><span>${t}</span><b class="${cls || ''}">${v}</b>${s ? `<small>${s}</small>` : ''}</div>`;
      h += `<div class="stats"><div class="kpis" id="jvkpis">${k('Net', money(S.c), S.n + ' trades', S.c > 0 ? 'pos' : S.c < 0 ? 'neg' : '')}${k('Win rate', pct(S.wins, S.n), `${S.wins} won · ${S.losses} lost · ${S.flat} flat`)}
        ${k('Profit factor', S.pf == null ? '—' : S.pf.toFixed(2), 'wins ÷ losses, 1.00 is break-even')}${k('Average per trade', S.exp == null ? '—' : money(Math.round(S.exp)), rTxt(S.avgR, 2) + ' on ' + S.rN + ' with a stop')}
        ${k('Average win', S.avgW == null ? '—' : money(Math.round(S.avgW)), '', 'pos')}${k('Average loss', S.avgL == null ? '—' : money(Math.round(S.avgL)), '', 'neg')}
        ${k('Largest win', S.big && S.big.c > 0 ? money(S.big.c) : '—', '', 'pos')}${k('Largest loss', S.bigL && S.bigL.c < 0 ? money(S.bigL.c) : '—', '', 'neg')}
        ${k('Deepest dip', money(S.dd), 'closed trades, peak to low')}${k('Longest runs', S.ws + ' wins · ' + S.ls + ' losses')}</div>`;
      h += `<div><h4>Running total ${periodLabel()}</h4><div class="fig" id="jvcurve"></div></div>`;
      const group = (title, keyf, order, from) => {
        const g = new Map(); (from || S.list).forEach(p => { const kk = keyf(p); const a = g.get(kk) || {n: 0, w: 0, c: 0, r: 0, rN: 0}; a.n++; if (p.res === 'win') a.w++; a.c += p.c; if (p.r != null) { a.r += p.r; a.rN++; } g.set(kk, a); });
        const rows = [...g.entries()].sort(order || ((a, b) => b[1].c - a[1].c)), mx = Math.max(1, ...rows.map(([, a]) => Math.abs(a.c)));
        return `<div><h4>${title}</h4><div class="scroll"><table><thead><tr><th></th><th>Trades</th><th>Won</th><th>Avg R</th><th>Net</th></tr></thead><tbody>${rows.map(([kk, a]) => `<tr><td>${esc(kk)}</td><td>${a.n}</td><td>${pct(a.w, a.n)}</td><td>${rTxt(a.rN ? a.r / a.rN : null, 2)}</td><td class="${a.c > 0 ? 'pos' : a.c < 0 ? 'neg' : ''}">${money(a.c)}<span class="bar" style="width:${Math.round(40 * Math.abs(a.c) / mx)}px;background:${a.c >= 0 ? 'var(--up)' : 'var(--down)'}"></span></td></tr>`).join('') || '<tr><td colspan="5">No trades</td></tr>'}</tbody></table></div></div>`;
      };
      const bandOrder = ['80', '70', 'low', 'none'];
      h += group('By ARIA score at entry', p => 'ARIA ' + ARIA_LABEL[ariaBand(p.aria)], (a, b) => bandOrder.indexOf(Object.keys(ARIA_LABEL).find(x => 'ARIA ' + ARIA_LABEL[x] === a[0])) - bandOrder.indexOf(Object.keys(ARIA_LABEL).find(x => 'ARIA ' + ARIA_LABEL[x] === b[0])));
      if (S.list.some(p => p.mode === 'quick' || p.mode === 'apex')) h += group('Execution mode (APEX / Quick / Guided)', p => p.mode === 'apex' ? '⚡ APEX Autonomous' : p.mode === 'quick' ? 'Quick execution' : 'Guided (ARIA flow)');
      h += group('By setup', p => p.setup || 'No setup recorded');
      h += group('By pair', p => p.pair);
      if (S.list.some(p => fmtTf(p.tf))) h += group('By entry timeframe', p => fmtTf(p.tf) || 'Not recorded', (a, b) => (TF_ORDER.indexOf(a[0]) + 1 || 99) - (TF_ORDER.indexOf(b[0]) + 1 || 99));
      h += group('By time opened (2-hour blocks)', p => blockLabel(blockOf(p.openTime)), (a, b) => a[0] < b[0] ? -1 : 1);
      const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], wd = p => WD[(new Date(Date.parse(dayKey(p.openTime) + 'T12:00:00Z')).getUTCDay() + 6) % 7];
      h += group('By weekday opened', wd, (a, b) => WD.indexOf(a[0]) - WD.indexOf(b[0]));
      const HOLD = ['Under 30m', '30m–1h', '1–2h', '2–4h', 'Over 4h'], hold = p => { const m = (p.closeTime - p.openTime) / MIN; return HOLD[m < 30 ? 0 : m < 60 ? 1 : m < 120 ? 2 : m < 240 ? 3 : 4]; };
      h += group('By time held', hold, (a, b) => HOLD.indexOf(a[0]) - HOLD.indexOf(b[0]));
      const confL = S.list.filter(p => p.conf);
      if (confL.length) h += group('By confidence before the trade', p => p.conf + ' of 5', (a, b) => b[0] < a[0] ? -1 : 1, confL);
      const feel = S.list.filter(p => p.dec && p.dec.pre && p.dec.pre.emotion);
      if (feel.length) h += group('By feeling before the trade', p => p.dec.pre.emotion, null, feel);
      h += statsExtra(S) + tradesTable(S);
      if (window.JPRO && typeof window.JPRO.renderStatsSuite === 'function') {
        window.JPRO.scorePlaybooks(JPRO_STATE.playbooks, POS, JPRO_STATE.missed);
        h += window.JPRO.renderStatsSuite(S.list, habitsFor(list), JPRO_STATE.wi, JPRO_STATE.hydratingTxt, list);
      }
      h += `<p class="hint">Win rate counts each trade once, with partial closes netted, and break-even trades count as trades, exactly as in Portfolio. Profit factor and averages use the same trades. Net is the money closed ${periodLabel()}.</p></div>`;
      $('jvmainCard').innerHTML = h;
      drawCurve(S);
    }
    function drawCurve(S) {
      stopCurveRO();
      const box = $('jvcurve'); if (!box) return;
      const draw = () => {
        if (!box.isConnected) { stopCurveRO(); return; }
        const W = box.clientWidth, H = box.clientHeight, L = 52, R = 10, T = 12, B = 22;
        if (!W || !H) return;
        const r0 = ST.range ? Date.parse(ST.range.a + 'T12:00:00Z') : null, tOf = k => ST.range ? Math.round((Date.parse(k + 'T12:00:00Z') - r0) / 864e5) + 1 : +k.slice(8);
        const pts = [{t: 0, c: 0}]; let run = 0; S.days.slice().sort((a, b) => a.key < b.key ? -1 : 1).forEach(d => { run += d.c; pts.push({t: tOf(d.key), c: run}); });
        const daysIn = ST.range ? tOf(ST.range.b) : new Date(Date.UTC(ST.y, ST.m + 1, 0)).getUTCDate();
        const lo = Math.min(0, ...pts.map(p => p.c)), hi = Math.max(0, ...pts.map(p => p.c)), span = (hi - lo) || 100;
        const x = t => L + (t / daysIn) * (W - L - R), y = c => T + (hi - c) / span * (H - T - B);
        let s = `<svg viewBox="0 0 ${W} ${H}"><line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="rgba(21,33,30,.25)"/>`;
        [hi, lo].forEach(v => { if (v) s += `<text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${moneyWhole(v)}</text>`; });
        s += `<text x="${L - 6}" y="${y(0) + 4}" text-anchor="end">$0</text>`;
        (ST.range ? [1, daysIn] : [1, 8, 15, 22, 29]).filter(t => t <= daysIn).forEach(t => { s += `<text x="${x(t)}" y="${H - 5}" text-anchor="middle">${ST.range ? shortD(new Date(r0 + (t - 1) * 864e5).toISOString().slice(0, 10)) : t}</text>`; });
        let path = `M${x(pts[0].t)},${y(0)}`; pts.forEach((p, i) => { if (i) path += `H${x(p.t)}V${y(p.c)}`; });
        s += `<path d="${path}" fill="none" stroke="${run >= 0 ? '#089981' : '#f23645'}" stroke-width="2.4"/>`;
        const last = pts[pts.length - 1]; s += `<circle cx="${x(last.t)}" cy="${y(last.c)}" r="4" fill="${run >= 0 ? '#089981' : '#f23645'}"/>`;
        box.innerHTML = s + '</svg>';
      };
      draw(); curveRO = new ResizeObserver(draw); curveRO.observe(box);
    }
    function renderReview() {
      const list = scoped().filter(p => p.dec), todo = list.filter(p => !p.reviewed).sort((a, b) => a.closeTime - b.closeTime), done = list.length - todo.length;
      let h = `<h2 style="margin:0;font-size:19px">${done} of ${list.length} trades reviewed</h2><div class="prog"><i style="width:${list.length ? Math.round(100 * done / list.length) : 0}%"></i></div>
        <p class="hint">Trades placed from PROTrader carry the setup, score and feeling you recorded before entering. Review each once it closes: what you planned, what happened, and whether you followed the plan.</p>`;
      h += todo.length ? `<div class="acts" style="margin:10px 0 12px"><button class="btn pri" id="jvreviewNext">Review next trade</button></div><div class="queue">${todo.map(tradeRow).join('')}</div>` : '<p class="empty">Every trade here is reviewed.</p>';
      $('jvmainCard').innerHTML = h;
    }
    function renderSide() {
      const side = $('jvside'), p = ST.trade ? POS.find(x => x.key === ST.trade) : null, a = ST.trade && !p ? ASIDES.find(x => 'aside:' + x.id === ST.trade) : null;
      const html = p ? tradePanel(p) : a ? asidePanel(a) : ST.day ? dayPanel(ST.day) : ST.tab === 'habits' && ST.hview === 'aside' && !JPRO_STATE.inspecting ? `<h3>How this is counted</h3><p class="meta" style="margin-top:6px">Each entry keeps the verdict it was given when you saved it. The same reason on the same market and timeframe within an hour counts once. A pattern needs at least 5 to look at and is an early sign until 10. APEX trades are left out, and your process score never includes any of this. Tap an entry to see it here.</p>` : ST.tab === 'habits' ? `<h3>How Habits works</h3><p class="meta" style="margin-top:6px">Every closed trade is checked, reviewed or not. Each habit shows the trades it caught, what they cost in R and money, how they compare with your other trades, and whether it could be luck. Tap "Show the trades" on any habit, then a trade to see it here.</p>` : ST.tab === 'coach' ? `<h3>Built to help before the trade</h3><p class="meta" style="margin-top:6px">The warning on the ticket uses your own history, the readiness steps say when to move up, and the streak counts rules kept rather than wins. Everything here is advice: no order is ever blocked by it.</p>` : `<h3>Pick a day</h3><p class="empty" style="padding-top:6px">Tap any day to see its trades, the chart at entry and exit for each, and your notes.</p>`;
      ROOT.querySelectorAll('.sheet,.sheet-bg').forEach(e => e.remove());
      if (isPhone()) {
        side.innerHTML = '';
        if (p || a || ST.day) { const bg = document.createElement('div'); bg.className = 'sheet-bg'; bg.dataset.close = '1'; const sh = document.createElement('div'); sh.className = 'sheet card panel'; sh.setAttribute('role', 'dialog'); sh.innerHTML = html; ROOT.append(bg, sh); }
      } else side.innerHTML = `<div class="card panel">${html}</div>` + (wide() && ST.tab === 'cal' && !p && !a ? habitsCard() : '');
      mountReplay(p);
    }
    /* The replay chart outlives a redraw of the panel: ticking a tag must not start it again. */
    let mini = null;
    function dropPlayer() { if (mini) { mini.pl.destroy(); mini = null; } }
    function mountReplay(p) {
      const at = $('jvReplay');
      if (!at || !p || !window.TREV) return dropPlayer();
      if (mini && mini.key === p.key) return void at.replaceWith(mini.el);
      dropPlayer(); mini = {key: p.key, el: at, pl: new window.TREV.Player(at, p, {theme: isPhone() ? 'light' : 'dark', compact: true, onFacts: f => {
        if (p.mfeR != null || !f || f.ex.mfe == null) return;
        p.mfeR = f.ex.mfe; p.maeR = f.ex.mae; p.mfeSrc = f.src === 'broker' ? 'from your broker’s candles' : 'from Deriv candles'; if (ST.trade === p.key) renderSide();
      }})};
    }
    function render() {
      stopCurveRO();
      placeTabs();
      renderAccts();
      ROOT.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', t.dataset.tab === ST.tab));
      const mTab = $('jvtabMentor'); if (mTab) mTab.textContent = JPRO_STATE.isTeacher ? 'Mentor' : 'Coach Notes';
      const impBtn = $('jvimportBtn'); if (impBtn) impBtn.hidden = !!JPRO_STATE.readOnly;
      const oldBan = ROOT.querySelector('#jproInspectBanner'); if (oldBan) oldBan.remove();
      if (JPRO_STATE.inspecting) {
        const mainEl = ROOT.querySelector('main.wrap');
        if (mainEl) {
          const ban = document.createElement('div');
          ban.id = 'jproInspectBanner';
          ban.className = 'jpro-banner';
          ban.innerHTML = `<span>Inspecting student journal: <b>${esc(JPRO_STATE.inspecting.name)}</b> (read-only notes · post feedback on any trade)</span><button type="button" class="btn" data-jpro="exit-inspect">← Back to My Journal</button>`;
          mainEl.prepend(ban);
        }
      }
      $('jvtodoN').textContent = scoped().filter(p => p.dec && !p.reviewed).length;
      if (ST.tab === 'cal') renderCal();
      else if (ST.tab === 'stats') renderStats();
      else if (ST.tab === 'playbooks') {
        $('jvmainCard').innerHTML = window.JPRO ? window.JPRO.renderPlaybooksTab(JPRO_STATE.playbooks, scoped(), JPRO_STATE.missed, JPRO_STATE.readOnly) : '<p class="empty">Playbooks loading…</p>';
      }
      else if (ST.tab === 'habits') renderHabits();
      else if (ST.tab === 'coach') renderCoach();
      else if (ST.tab === 'mentor') {
        $('jvmainCard').innerHTML = window.JPRO ? window.JPRO.renderMentorTab({isTeacher: JPRO_STATE.isTeacher, students: JPRO_STATE.mentorStudents, feedback: JPRO_STATE.feedback, shareEnabled: JPRO_STATE.shareEnabled, query: JPRO_STATE.mentorQuery}) : '<p class="empty">Mentor mode loading…</p>';
      }
      else renderReview();
      renderSide();
    }

    /* ══ v3: Decision DNA checks on every closed trade, coach tools, journal upgrades ══ */
    const BALNOW = Object.fromEntries(D.accounts.map(a => [a.id, a.balanceNow]));
    const MIN = 60000, BUSY = {};
    const usdQuoted = p => /USD$/i.test(String(p.pair || '').replace('/', ''));
    const slipMoney = (p, sl) => usdQuoted(p) && p.units ? sl * p.units : null;
    const pxs = v => v == null ? '—' : (+v).toLocaleString('en-US', {maximumFractionDigits: 5});
    const pad2 = n => String(n).padStart(2, '0');
    const CHECKS = [
      {id: 'revenge', name: 'Revenge re-entry', rule: 'Opened within 15 minutes of a losing close on the same account, risking the same share of the account or more.', lesson: 'pt.lesson.practice.explain_idea', fix: 'Take a 15-minute break after a loss.', clear: n => `No re-entry within 15 minutes of a loss in ${n} trades.`},
      {id: 'sizeup', name: 'Sizing up after a loss', rule: 'The first trade after a loss risked over 10% more money than the losing trade.', lesson: 'pt.law.11', fix: 'Keep the same risk after a loss.', clear: n => `No trade sized up after a loss in ${n} trades.`},
      {id: 'repeat', name: 'Repeated entries', rule: 'A third or later entry on the same instrument within 60 minutes.', lesson: 'pt.law.7', fix: 'Two attempts per instrument per hour, then step back.', clear: n => `No third entry on one instrument within an hour in ${n} trades.`},
      {id: 'early', name: 'Early exit', rule: 'Closed by hand before reaching half the target distance, with less than 75% of the risk lost.', lesson: 'pt.lesson.invalidation', fix: 'Let a trade reach half its target before closing it by hand.', clear: n => `No early exits in ${n} trades.`},
      {id: 'time', name: 'Costly time of day', rule: 'Your worst 2-hour block by average R (at least 5 trades), when it does worse than the rest.', lesson: null, fix: null, clear: n => `No 2-hour block does worse than the rest across ${n} trades.`},
      {id: 'busy', name: 'Overtrading days', rule: 'Trades on days with more trades than your usual (above your own 80th percentile of trades per day).', lesson: 'pt.lesson.practice.explain_idea', fix: null, clear: n => `No unusually busy days in ${n} trades.`},
      {id: 'market', name: 'Losses in one market', rule: 'One instrument carries at least 40% of your losing R and averages worse than the others (at least 5 trades).', lesson: null, fix: null, clear: n => `Losses are spread across markets in ${n} trades.`},
      {id: 'bigloss', name: 'Single large losses', rule: 'A loss bigger than 1.5R. With stops enforced, this points at gaps or slippage.', lesson: 'pt.law.11', fix: 'Stay out of the market around high-impact news.', clear: n => `No loss bigger than 1.5R in ${n} trades.`},
      {id: 'cost', name: 'Cost Law broken', rule: 'The spread at entry was more than 10% of the stop distance (ARIA Law 8). The spread is recorded for paper trades placed from now on.', lesson: 'pt.law.8', fix: 'Skip trades where the spread is more than 10% of the stop.', clear: n => `No trade broke the Cost Law (${n} trades with the spread recorded).`},
      {id: 'overcap', name: 'Risk over the cap', rule: 'Risked more than 1% of the account on one trade, or more than 2% across open trades.', lesson: 'pt.law.11', fix: 'Keep each trade at 1% or less.', clear: n => `All ${n} trades stayed within 1% risk and 2% open.`},
      {id: 'outside', name: 'Opened outside PROTrader', rule: 'Placed in cTrader directly, so it skipped the checklist and the risk check.', lesson: 'pt.lesson.deeplink.4', fix: 'Place every trade from PROTrader.', clear: n => `All ${n} trades were placed from PROTrader.`},
      {id: 'nostop', name: 'No stop at entry', rule: 'A trade opened without a stop loss.', lesson: 'pt.law.11', fix: null, clear: n => `${n} of ${n} trades had a stop.`},
      {id: 'widen', name: 'Stop widened', rule: 'The stop was moved further from the entry after the trade opened.', lesson: 'pt.law.11', fix: null, clear: n => `No stop was widened in ${n} trades.`},
    ];
    const CK = Object.fromEntries(CHECKS.map(c => [c.id, c]));
    const RULE_IDS = ['revenge', 'sizeup', 'repeat', 'overcap', 'outside', 'nostop', 'widen'];
    const SERIOUS = ['revenge', 'overcap', 'nostop', 'widen'];
    const brokeRules = p => RULE_IDS.some(id => p.flags.has(id));

    (function computeFlags() {
      const byAcct = {};
      POS.forEach(p => (byAcct[p.account] = byAcct[p.account] || []).push(p));
      Object.entries(byAcct).forEach(([a, arr]) => {
        const op = arr.slice().sort((x, y) => x.openTime - y.openTime);
        const fills = arr.flatMap(p => p.fills);
        op.forEach(p => {
          p.flags = new Set();
          p.bal = p.bal0 || (BALNOW[a] != null ? BALNOW[a] - fills.filter(f => f.closeTime > p.openTime).reduce((s, f) => s + f.c, 0) / 100 : null);
          const open = op.filter(q => q !== p && q.openTime <= p.openTime && q.closeTime > p.openTime && q.risk0).reduce((s, q) => s + q.risk0, 0) + (p.risk0 || 0);
          p.riskPct = p.riskPctPlan != null ? p.riskPctPlan : p.risk0 && p.bal > 0 ? 100 * p.risk0 / p.bal : null;
          p.openRiskPct = p.bal > 0 ? 100 * open / p.bal : 0;
        });
        op.forEach(p => {
          const sign = p.side === 'buy' ? 1 : -1;
          if (p.riskPct != null && op.some(q => q.res === 'loss' && q.closeTime <= p.openTime && p.openTime - q.closeTime <= 15 * MIN && q.riskPct != null && p.riskPct >= q.riskPct - 1e-9)) p.flags.add('revenge');
          if (op.filter(q => q.sym === p.sym && q.openTime <= p.openTime && p.openTime - q.openTime <= 60 * MIN).length >= 3) p.flags.add('repeat');
          if (p.reason === 'Manual' && p.sl0 != null && p.tp0 != null) {
            const risk = Math.abs(p.entry - p.sl0), rew = Math.abs(p.tp0 - p.entry), prog = (p.exit - p.entry) * sign;
            if (prog < 0.5 * rew && prog > -0.75 * risk) p.flags.add('early');
          }
          if ((p.riskPct != null && p.riskPct > 1 + 1e-6) || p.openRiskPct > 2 + 1e-6) p.flags.add('overcap');
          if (!p.fromApp) p.flags.add('outside');
          if (p.spread0 != null && p.sl0 != null && p.spread0 > 0.1 * Math.abs(p.entry - p.sl0)) p.flags.add('cost');
          if (p.r != null && p.r < -1.5) p.flags.add('bigloss');
          if (p.sl0 == null) p.flags.add('nostop');
          if ((p.events || []).some(e => e.type === 'sl_widened')) p.flags.add('widen');
        });
        op.filter(q => q.res === 'loss').forEach(q => { const nx = op.find(p => p.openTime >= q.closeTime); if (nx && nx.risk0 && q.risk0 && nx.risk0 > 1.1 * q.risk0) nx.flags.add('sizeup'); });
        const cnt = new Map(); op.forEach(p => { const k = dayKey(p.openTime); cnt.set(k, (cnt.get(k) || 0) + 1); });
        const cs = [...cnt.values()].sort((x, y) => x - y), thr = cs.length ? cs[Math.ceil(0.8 * cs.length) - 1] : Infinity;
        BUSY[a] = thr;
        op.forEach(p => { p.dayCount = cnt.get(dayKey(p.openTime)); if (p.dayCount > thr) p.flags.add('busy'); });
      });
    })();

    /* luck test: how often a random group of the same size, drawn from the same trades, does as badly */
    function luckP(seedStr, vals, k, obs) {
      const rnd = seeded(seedStr), n = vals.length, idx = vals.map((_, i) => i), N = 2000; let hit = 0;
      for (let it = 0; it < N; it++) {
        let s = 0;
        for (let i = 0; i < k; i++) { const j = i + Math.floor(rnd() * (n - i)), t = idx[i]; idx[i] = idx[j]; idx[j] = t; s += vals[idx[i]]; }
        if (s <= obs + 1e-9) hit++;
      }
      return (hit + 1) / (N + 1);
    }
    function signFlipP(seedStr, rs) {
      const rnd = seeded(seedStr), obs = rs.reduce((a, b) => a + b, 0), N = 2000; let hit = 0;
      for (let it = 0; it < N; it++) { let s = 0; for (const r of rs) s += rnd() < 0.5 ? -Math.abs(r) : Math.abs(r); if (s >= obs - 1e-9) hit++; }
      return (hit + 1) / (N + 1);
    }
    const blockOf = ms => Math.floor(hourOf(ms) / 2) * 2;
    const blockLabel = b => pad2(b) + ':00–' + pad2(b + 2) + ':00';
    const avgR = a => { const w = a.filter(p => p.r != null); return w.length ? w.reduce((s, p) => s + p.r, 0) / w.length : null; };
    function timeBlock(L) {
      const withR = L.filter(p => p.r != null), g = new Map();
      withR.forEach(p => { const b = blockOf(p.openTime); (g.get(b) || g.set(b, []).get(b)).push(p); });
      const ok = [...g.entries()].filter(([, a]) => a.length >= 5).map(([b, a]) => ({b, a, avg: a.reduce((s, p) => s + p.r, 0) / a.length})).sort((x, y) => x.avg - y.avg || x.b - y.b);
      if (!ok.length) return {F: [], note: 'Needs at least 5 trades in one 2-hour block.'};
      const w = ok[0], rest = withR.filter(p => blockOf(p.openTime) !== w.b), ra = rest.length ? rest.reduce((s, p) => s + p.r, 0) / rest.length : null;
      if (ra == null || w.avg >= ra) return {F: [], note: 'No 2-hour block does worse than the rest.'};
      return {F: L.filter(p => blockOf(p.openTime) === w.b), label: blockLabel(w.b), block: w.b};
    }
    function marketLosses(L) {
      const withR = L.filter(p => p.r != null), loss = new Map(); let tot = 0;
      withR.forEach(p => { if (p.r < 0) { loss.set(p.pair, (loss.get(p.pair) || 0) - p.r); tot -= p.r; } });
      const pairs = new Set(withR.map(p => p.pair));
      if (pairs.size < 2 || !tot) return {F: [], note: 'Needs trades in more than one market.'};
      const [top, v] = [...loss.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0], share = v / tot;
      const inP = withR.filter(p => p.pair === top), rest = withR.filter(p => p.pair !== top);
      const a1 = inP.reduce((s, p) => s + p.r, 0) / inP.length, a2 = rest.reduce((s, p) => s + p.r, 0) / rest.length;
      if (share >= 0.4 && inP.length >= 5 && a1 < a2) return {F: L.filter(p => p.pair === top), label: `${top}: ${Math.round(share * 100)}% of losing R`, pair: top, share};
      return {F: [], note: `No market carries 40% of losing R and does worse than the rest (largest: ${top}, ${Math.round(share * 100)}%).`};
    }
    function monthTrend(L, F) {
      const g = new Map(); L.forEach(p => { const m = dayKey(p.closeTime).slice(0, 7); const a = g.get(m) || g.set(m, {n: 0, f: 0}).get(m); a.n++; if (F.includes(p)) a.f++; });
      const ms = [...g.entries()].filter(([, a]) => a.n >= 10).sort((a, b) => a[0] < b[0] ? -1 : 1);
      if (ms.length < 2) return {label: null, months: ms};
      const [, p] = ms[ms.length - 2], [, c] = ms[ms.length - 1], sp = p.f / p.n, sc = c.f / c.n;
      const label = !sp && !sc ? null : !sp ? 'New' : !sc ? 'Stopped' : sc <= sp / 2 ? 'Easing off' : sc >= sp * 2 ? 'Getting worse' : 'About the same';
      return {label, months: ms};
    }
    function evalCheck(c, L, F, extra) {
      const withR = L.filter(p => p.r != null), fR = F.filter(p => p.r != null), rest = withR.filter(p => !F.includes(p));
      const sum = a => a.reduce((s, p) => s + p.r, 0);
      const h = Object.assign({id: c.id, c: F.reduce((s, p) => s + p.c, 0), F, k: F.length, kR: fR.length, n: L.length, rNet: sum(fR), rAvg: fR.length ? sum(fR) / fR.length : null,
        restAvg: rest.length ? sum(rest) / rest.length : null, won: F.filter(p => p.res === 'win').length, restWon: L.filter(p => !F.includes(p) && p.res === 'win').length, restN: L.length - F.length, p: null}, extra || {});
      if (!h.k) h.status = L.length >= 20 ? 'Cleared' : 'Not enough trades yet';
      else if (h.kR < 5) h.status = 'Too early to tell';
      else if (h.restAvg != null && h.rAvg >= h.restAvg) h.status = 'Not costing you';
      else { h.p = luckP(c.id + '|' + ST.acct + '|' + h.kR + '|' + withR.length, withR.map(p => p.r), h.kR, h.rNet); h.status = h.p < 0.05 ? 'Likely real' : 'Could be luck'; }
      h.trend = monthTrend(L, F);
      return h;
    }
    function habitsFor(L) {
      return CHECKS.map(c => {
        if (c.id === 'time') { const t = timeBlock(L); return evalCheck(c, L, t.F, {label: t.label, note: t.note, block: t.block}); }
        if (c.id === 'market') { const m = marketLosses(L); return evalCheck(c, L, m.F, {label: m.label, note: m.note, pair: m.pair}); }
        return evalCheck(c, L, L.filter(p => p.flags.has(c.id)));
      });
    }
    const ST_ORDER = ['Likely real', 'Could be luck', 'Too early to tell', 'Not costing you'];
    const ST_CLS = {'Likely real': 'st-real', 'Could be luck': 'st-luck', 'Too early to tell': 'st-early', 'Not costing you': 'st-ok', Cleared: 'st-ok', 'Not enough trades yet': 'st-early'};
    const acctList = () => POS.filter(p => ST.acct === 'all' || p.account === ST.acct);

    /* ── Habits tab: the trades taken, and the decisions not to trade ── */
    const habitSwitch = () => JPRO_STATE.inspecting ? '' : `<div class="unit" role="group" aria-label="What to look at" style="width:max-content;max-width:100%;margin:10px 0">${[['trades', 'Trades taken'], ['aside', 'Stood aside']].map(([v, t]) => `<button data-hview="${v}" aria-pressed="${ST.hview === v}" style="min-height:40px;padding:4px 16px;font-size:13px">${t}</button>`).join('')}</div>`;
    /* The trader's own Paper entries as market, side, time and ARIA's score at entry. No result is passed on. APEX trades are not the trader's decisions. */
    function ownEntries(keep) {
      const seen = new Set(), out = [], put = (sym, side, openTime, aria, pending) => { const k = sym + '|' + openTime; if (!Number.isFinite(openTime) || seen.has(k)) return; seen.add(k); out.push({symbol: sym, side, at: openTime, aria, pending, counted: keep(dayKey(openTime))}); };
      POS.filter(p => p.account === 'paper' && p.mode !== 'apex').forEach(p => put(p.sym, p.side, p.openTime, p.dec && p.dec.aria ? p.dec.aria.score : p.aria0 ?? null, p.fromOrder));
      (D.openPaper || []).forEach(p => put(p.sym, p.side, p.openTime, p.aria0, p.fromOrder));
      return out;
    }
    function renderAsides() {
      const P = window.StandAsidePatterns, box = $('jvmainCard'), f = ST.f, top = `<h2 style="margin:0;font-size:19px">Habits</h2>${habitSwitch()}<p class="hint" style="margin:4px 0 10px">Your decisions not to trade on Paper, and what keeps coming back. More of them is not better. What price did next is never used.</p>`;
      if (ST.acct !== 'all' && ST.acct !== 'paper') return void (box.innerHTML = top + '<p class="empty">Stand Aside works on the Paper account only.</p><div class="acts"><button class="btn sm" data-acct="paper">Show Paper</button></div>');
      if (D.asides === null || !P) return void (box.innerHTML = top + '<p class="empty">Your Stand Aside entries could not be loaded. Close the journal and open it again.</p>');
      if (!ASIDES.length) return void (box.innerHTML = top + '<p class="empty">Nothing here yet. When you decide not to trade on Paper, press Stand aside under ARIA\'s checks or on the ticket.</p>' + (window.StandAsideExercise ? '<div class="acts"><button class="btn sm" data-exercise>Practise it first: 10 minutes</button></div>' : ''));
      const pairs = [...new Set(ASIDES.map(asidePair).concat(f.pair || []))].sort(), keep = k => !ST.range || (k >= ST.range.a && k <= ST.range.b), sym = f.pair ? new Set(ASIDES.filter(a => asidePair(a) === f.pair).map(a => a.symbol)) : null;
      const R = P.summarize(ASIDES.filter(a => (!sym || sym.has(a.symbol)) && keep(asideDay(a))), ownEntries(keep).filter(t => !sym || sym.has(t.symbol)), ms => dayKey(ms).slice(0, 7)), n = R.n;
      const s = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`, when = a => esc(DATEFMT.format(new Date(a.created_at * 1000))) + ' ' + TIMEFMT.format(new Date(a.created_at * 1000));
      const show = (id, L) => L.length ? `<button class="btn sm" data-hopen="${esc(id)}" aria-expanded="${ST.hopen === id}">${ST.hopen === id ? 'Hide' : 'Show'} ${L.length}</button>` : '';
      const rows = (id, L) => ST.hopen === id ? `<div class="tlist">${L.slice().sort((a, b) => b.created_at - a.created_at).map(a => asideRow(a, when(a))).join('')}</div>` : '';
      let h = top + `<div class="filters">${ST.range ? `<button class="rchip" id="jvclearRange">${shortD(ST.range.a)}–${shortD(ST.range.b)} ✕</button>` : ''}<select id="jvf_pair" data-f="pair" class="${f.pair ? 'on' : ''}" aria-label="All pairs"><option value="">All pairs</option>${pairs.map(x => `<option value="${esc(x)}" ${f.pair === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>`;
      if (!n.all) return void (box.innerHTML = h + '<p class="empty">No Stand Aside entries match these filters.</p>');
      h += `<div class="headline"><span>Reasons the app could check</span><b data-k="as-head">${n.checked ? `${n.supported} of ${n.checked} supported` : 'None yet'}</b><small data-k="as-count">${[s(n.all, 'decision'), n.not_enough ? `${n.not_enough} could not be checked` : '', n.own_call ? `${n.own_call} your own call` : '', n.repeats ? `${s(n.repeats, 'repeat')} within an hour not counted` : ''].filter(Boolean).join(' · ')}${ASIDES.length >= 500 ? ' · your latest 500 entries' : ''}</small></div>`;
      h += `<section class="coach" data-k="as-find"><h4>What keeps coming back</h4>${R.findings.length ? `<div class="hlist">${R.findings.map(x => `<div class="hcard" data-find="${esc(x.id)}"><div class="hrow"><h4 style="margin:0">${esc(x.title)}</h4><span class="chip st-early">${x.strength}</span></div><div class="meta">${esc(x.text)}</div>${x.next ? `<p class="hint" style="margin:2px 0 0"><b>Try:</b> ${esc(x.next)}</p>` : ''}${x.items.length ? `<div class="acts" style="margin-top:6px">${show(x.id, x.items)}</div>${rows(x.id, x.items)}` : ''}</div>`).join('')}</div>` : `<p class="meta">${n.all < P.ENOUGH ? `Nothing is called a pattern before ${P.ENOUGH} decisions. You have ${n.all}.` : 'Nothing repeats often enough to call it a pattern.'}</p>`}</section>`;
      const open = R.reasons.find(r => ST.hopen === 'reason:' + r.code);
      h += `<section class="coach" data-k="as-reasons"><h4>Your reasons</h4><div class="scroll"><table><thead><tr><th></th><th>Supported</th><th>Not</th><th>Unknown</th></tr></thead><tbody>${R.reasons.map(r => `<tr><td><button class="aslink" data-hopen="reason:${r.code}" aria-expanded="${ST.hopen === 'reason:' + r.code}">${esc(r.label)} (${r.n})</button></td>${r.code === 'state' || r.code === 'personal' ? '<td colspan="3">Your own call</td>' : `<td>${r.supported}</td><td>${r.unsupported}</td><td>${r.not_enough}</td>`}</tr>`).join('')}</tbody></table></div>${open ? rows('reason:' + open.code, open.items) : ''}</section>`;
      h += `<section class="coach" data-k="as-line"><h4>Waited or traded, by ARIA's score</h4><div class="scroll"><table><thead><tr><th>ARIA at the time</th><th>Stood aside</th><th>Traded</th></tr></thead><tbody>${[['below', `Below ${P.LINE}`], ['ready', `${P.LINE} or more`], ['unread', 'Not known']].map(([k, t]) => `<tr><td>${t}</td><td>${R.line[k].waited}</td><td>${R.line[k].traded}</td></tr>`).join('')}</tbody></table></div><p class="hint">Trades you opened yourself on Paper since ${shortD(dayKey(R.since))}, your first entry here. ${P.LINE} is where ARIA opens a plan. It doesn't mean you should have traded.</p></section>`;
      h += `<section class="coach" data-k="as-back"><h4>Went back in within an hour</h4><p class="meta">${R.returned.length ? `${R.returned.length} of ${n.all}: you then opened the same trade. Changing your mind is fine when something changed.` : `None of ${n.all}.`}</p>${R.returned.length ? `<div class="tlist">${R.returned.slice(0, 20).map(x => asideRow(x.aside, when(x.aside), `Traded ${x.minutes < 1 ? 'less than a minute' : x.minutes + ' min'} later · ARIA ${x.then == null ? 'not known' : x.then} then, ${x.now == null ? 'not known' : x.now} at the trade`)).join('')}</div>` : ''}</section>`;
      if (R.missing.length) h += `<section class="coach" data-k="as-missing"><h4>What was missing when the checks agreed with you</h4><ul class="clist">${R.missing.slice(0, 5).map(m => `<li><b>${esc(m.name)}:</b> not met in ${m.missed} of ${m.read}</li>`).join('')}</ul></section>`;
      h += `<section class="coach" data-k="as-months"><h4>Month by month</h4><div class="scroll"><table><thead><tr><th></th><th>Stood aside</th><th>Checked</th><th>Supported</th><th>Traded</th></tr></thead><tbody>${R.months.slice(-12).reverse().map(m => `<tr><td>${esc(new Date(m.key + '-15T12:00:00Z').toLocaleString('en-GB', {month: 'short', year: 'numeric', timeZone: 'UTC'}))}</td><td>${m.n}</td><td>${m.checked}</td><td>${m.supported}</td><td>${m.trades}</td></tr>`).join('')}</tbody></table></div><p class="hint">Fewer or more in a month is neither good nor bad. Look at how many of the checked reasons were supported.</p></section>`;
      box.innerHTML = h;
    }
    function renderHabits() {
      if (ST.hview === 'aside' && !JPRO_STATE.inspecting) return renderAsides();
      const L = scoped(), H = habitsFor(L);
      const costly = H.filter(h => h.k && h.rNet < 0 && ST_ORDER.slice(0, 3).includes(h.status));
      const U = L.filter(p => costly.some(h => h.F.includes(p))), uR = U.filter(p => p.r != null).reduce((s, p) => s + p.r, 0), uC = U.reduce((s, p) => s + p.c, 0);
      const blocked = L.reduce((s, p) => s + (p.events || []).filter(e => e.type === 'sl_widen_blocked').length, 0);
      let h = `<h2 style="margin:0;font-size:19px">Habits</h2>${habitSwitch()}<p class="hint" style="margin:4px 0 10px">Decision DNA checks every closed trade, not only reviewed ones, and prices each habit in R and money. ${ST.range || Object.values(ST.f).some(Boolean) ? 'Filtered: ' : ''}${L.length} trades${ST.acct === 'all' ? ' across all accounts' : ' on ' + SHORT[ST.acct]}.</p>`;
      h += filterBar(L);
      h += `<div class="headline" id="jvhabHead"><span>Trades caught by a costly habit</span><b class="${uC < 0 ? 'neg' : uC > 0 ? 'pos' : ''}" data-k="hab-union"><span class="nw">${U.length} of ${L.length} trades</span> · <span class="nw">${rTxt(uR, 1)}</span> · <span class="nw">${money(uC)}</span></b><small>Each trade counted once, even if it has several habits.</small></div>`;
      const live = H.filter(x => x.k).sort((a, b) => ST_ORDER.indexOf(a.status) - ST_ORDER.indexOf(b.status) || a.rNet - b.rNet);
      h += '<div class="hlist" id="jvhabList">' + live.map(x => {
        const c = CK[x.id], open = ST.hopen === x.id;
        const tr = x.trend.label ? `<span class="chip">${esc(x.trend.label)}</span>` : '';
        const luck = x.p == null ? (x.status === 'Too early to tell' ? 'Fewer than 5 trades, so it is too early to judge.' : x.status === 'Not costing you' ? 'These trades did no worse than your others.' : '') :
          x.status === 'Likely real' ? `Only ${(x.p * 100).toFixed(1)}% of random groups of ${x.kR} of your trades did this badly, so it is unlikely to be luck.` : `${(x.p * 100).toFixed(0)}% of random groups of ${x.kR} of your trades did this badly, so it could be luck.`;
        const months = x.trend.months.length ? x.trend.months.map(([m, a]) => `${new Date(Date.parse(m + '-15T12:00:00Z')).toLocaleString('en-GB', {month: 'short', timeZone: 'UTC'})}: ${a.f} of ${a.n}`).join(' · ') : '';
        return `<div class="hcard" data-check="${x.id}"><div class="hrow"><h4 style="margin:0">${esc(c.name)}</h4><span class="chip ${ST_CLS[x.status]}" data-k="hab-status-${x.id}">${x.status}</span>${tr}</div>
          ${x.label ? `<div class="meta"><b>${esc(x.label)}</b></div>` : ''}
          <div class="hbig" data-k="hab-${x.id}"><b class="${x.c < 0 ? 'neg' : x.c > 0 ? 'pos' : ''}"><span class="nw">${x.k} trade${x.k === 1 ? '' : 's'}</span> · <span class="nw">${rTxt(x.rNet, 1)}</span> · <span class="nw">${money(x.c)}</span></b></div>
          <div class="meta" data-k="hab-cmp-${x.id}">Won ${pct(x.won, x.k)} against ${pct(x.restWon, x.restN)} on other trades · average ${rTxt(x.rAvg, 2)} against ${rTxt(x.restAvg, 2)}</div>
          <p class="hint" style="margin:2px 0 0">${esc(c.rule)}${luck ? ' ' + luck : ''}${months ? ' Share by month: ' + months + '.' : ''}</p>
          <div class="acts" style="margin-top:6px"><button class="btn sm" data-hopen="${x.id}" aria-expanded="${open}">${open ? 'Hide' : 'Show'} the ${x.k} trade${x.k === 1 ? '' : 's'}</button>${c.lesson && HOOKS.lesson(c.lesson) ? `<button class="btn sm" data-lopen="${x.id}" aria-expanded="${ST.lopen === x.id}">${esc(HOOKS.lesson(c.lesson).title)}</button>` : ''}</div>
          ${ST.lopen === x.id && HOOKS.lesson(c.lesson) ? `<div class="lesson"><b>${esc(HOOKS.lesson(c.lesson).title)}</b><p>${esc(HOOKS.lesson(c.lesson).body)}</p></div>` : ''}
          ${open ? `<div class="tlist">${x.F.slice().sort((a, b) => b.closeTime - a.closeTime).map(tradeRow).join('')}</div>` : ''}</div>`;
      }).join('') + '</div>';
      const cleared = H.filter(x => !x.k && !(x.id === 'cost' && !L.some(p => p.spread0 != null)));
      h += `<h4 style="margin:16px 0 6px">Cleared</h4><ul class="clist" id="jvhabClear">${cleared.map(x => `<li><b>${esc(CK[x.id].name)}:</b> ${x.status === 'Cleared' ? esc(x.note || CK[x.id].clear(x.id === 'cost' ? L.filter(p => p.spread0 != null).length : L.length)) : 'Not enough trades yet (needs 20).'}${x.id === 'widen' && blocked ? ` The app blocked ${blocked} attempt${blocked === 1 ? '' : 's'} to widen a stop.` : ''}</li>`).join('')}</ul>`;
      h += `<p class="hint">How the labels work: a habit needs at least 5 trades with a stop before it is judged. "Likely real" means fewer than 5% of 2,000 random groups of the same size from your own trades did as badly. Trends compare the share of trades caught in the last two months with at least 10 trades: half or less is easing off, double or more is getting worse. Plan deviation, going against your bias and unplanned adds are checked when you review a trade, from what you planned before it.</p>`;
      $('jvmainCard').innerHTML = h;
    }

    /* ── Coach tab ── */
    const addDays = (key, n) => new Date(Date.parse(key + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    function weekOf(key) { const dow = (new Date(Date.parse(key + 'T12:00:00Z')).getUTCDay() + 6) % 7; const a = addDays(key, -dow); return [a, addDays(a, 6)]; }
    const inDays = (p, a, b) => { const k = dayKey(p.closeTime); return k >= a && k <= b; };
    const shortDay = key => new Date(Date.parse(key + 'T12:00:00Z')).toLocaleString('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'});
    function calTable(title, rows, id) {
      return `<div id="${id}"><h4>${title}</h4><div class="scroll"><table><thead><tr><th></th><th>Trades</th><th>Won</th><th>Avg R</th><th>Net R</th></tr></thead><tbody>${rows.map(([k, a]) => {
        const w = a.filter(p => p.r != null), net = w.reduce((s, p) => s + p.r, 0);
        return `<tr><td>${esc(k)}</td><td>${a.length}</td><td>${pct(a.filter(p => p.res === 'win').length, a.length)}</td><td>${rTxt(w.length ? net / w.length : null, 2)}</td><td class="${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}">${rTxt(w.length ? net : null, 1)}</td></tr>`; }).join('') || '<tr><td colspan="5">No trades</td></tr>'}</tbody></table></div></div>`;
    }
    function ticketWarnings(A, H) {
      const t = ST.tk, out = [], info = [];
      const tb = H.find(x => x.id === 'time');
      if (tb && tb.k && tb.block != null && Math.floor(+t.hour / 2) * 2 === tb.block && ST_ORDER.slice(0, 3).includes(tb.status))
        out.push(`Your trades opened ${blockLabel(tb.block)} average ${rTxt(tb.rAvg, 2)} over ${tb.kR} trades, against ${rTxt(tb.restAvg, 2)} at other times.`);
      if (t.since !== 'none' && +t.since < 15) {
        const q = A.filter(p => A.some(x => x.res === 'loss' && x.account === p.account && x.closeTime <= p.openTime && p.openTime - x.closeTime <= 15 * MIN));
        out.push(q.length ? `Trades you opened within 15 minutes of a loss won ${q.filter(p => p.res === 'win').length} of ${q.length}, average ${rTxt(avgR(q), 2)}.` : 'You are re-entering within 15 minutes of a loss. There is no history for this yet.');
      }
      if (+t.losses === 2) {
        const q = A.filter(p => A.filter(x => x.account === p.account && x.res === 'loss' && x.closeTime <= p.openTime && dayKey(x.closeTime) === dayKey(p.openTime)).length === 2);
        out.push(`One more loss today hits the daily stop.${q.length ? ` Your trades after two losses in a day won ${q.filter(p => p.res === 'win').length} of ${q.length}, average ${rTxt(avgR(q), 2)}.` : ''}`);
      }
      const thr = ST.acct === 'all' ? BUSY.paper : BUSY[ST.acct];
      if (thr != null && +t.today + 1 > thr) {
        const busy = A.filter(p => p.flags.has('busy')), calm = A.filter(p => !p.flags.has('busy'));
        out.push(`This would be trade ${+t.today + 1} today; your usual is up to ${thr}.${busy.length ? ` On busier days you average ${rTxt(avgR(busy), 2)} (${busy.length} trades) against ${rTxt(avgR(calm), 2)}.` : ''}`);
      }
      const mk = H.find(x => x.id === 'market');
      if (mk && mk.k && mk.pair === t.pair) out.push(`${t.pair} carries ${mk.label.split(': ')[1]} and averages ${rTxt(mk.rAvg, 2)} against ${rTxt(mk.restAvg, 2)} elsewhere.`);
      const band = A.filter(p => ariaBand(p.aria) === ariaBand(+t.aria));
      info.push(`Your ARIA ${ARIA_LABEL[ariaBand(+t.aria)]} trades: ${band.length}, won ${pct(band.filter(p => p.res === 'win').length, band.length)}, average ${rTxt(avgR(band), 2)}.`);
      return {out, info};
    }
    function renderCoach() {
      const L = scoped(), A = acctList(), HA = habitsFor(A);
      let h = `<h2 style="margin:0;font-size:19px">Coach</h2><p class="hint" style="margin:4px 0 10px">Uses the same trades and checks as Habits to help before and during a trade, and keeps the focus on what you control.</p>`;
      /* weekly review */
      const [wa, wb] = weekOf(dayKey(D.asOf)), [la, lb] = [addDays(wa, -7), addDays(wa, -1)];
      const W = A.filter(p => inDays(p, wa, wb)), LW = A.filter(p => inDays(p, la, lb));
      const wR = W.filter(p => p.r != null).reduce((s, p) => s + p.r, 0), wc = W.reduce((s, p) => s + p.c, 0);
      const perRule = RULE_IDS.concat(['early', 'bigloss']).map(id => { const f = W.filter(p => p.flags.has(id)); return {id, f, r: f.filter(p => p.r != null).reduce((s, p) => s + p.r, 0)}; });
      const worst = perRule.filter(x => x.f.length && x.r < 0).sort((a, b) => a.r - b.r)[0];
      const okRules = perRule.filter(x => !x.f.length && RULE_IDS.includes(x.id) && W.length);
      const ruleScopePrefix = ST.acct === 'all' ? '' : (ST.acct + ':');
      const lastRule = ruleNoteVal(ST.acct, wa), ruleHits = lastRule ? W.filter(p => p.flags.has(lastRule)).length : 0, ruleHitsLast = lastRule ? LW.filter(p => p.flags.has(lastRule)).length : 0;
      const nextWeek = addDays(wa, 7), chosen = ruleNoteVal(ST.acct, nextWeek);
      h += `<section class="coach" id="jvweekly"><h4>Weekly review · ${wa.slice(0, 7) === wb.slice(0, 7) ? +wa.slice(8) : shortDay(wa)}–${shortDay(wb)}</h4><p class="hint" style="margin:0 0 8px">All trades on this account this week, ignoring filters.</p>
        <div class="kpis"><div><span>Trades</span><b data-k="wk-n">${W.length}</b></div><div><span>Net</span><b class="${wc > 0 ? 'pos' : wc < 0 ? 'neg' : ''}" data-k="wk-net">${money(wc)}</b><small>${rTxt(wR, 1)}</small></div><div><span>Win rate</span><b data-k="wk-win">${pct(W.filter(p => p.res === 'win').length, W.length)}</b></div></div>
        <ul class="clist"><li><b>Costliest this week:</b> <span data-k="wk-worst">${worst ? `${esc(CK[worst.id].name)}, ${worst.f.length} trade${worst.f.length === 1 ? '' : 's'}, ${rTxt(worst.r, 1)}` : 'nothing flagged'}</span></li>
        <li><b>Kept clean:</b> ${okRules.length ? okRules.map(x => esc(CK[x.id].name.charAt(0).toLowerCase() + CK[x.id].name.slice(1))).join(', ') : '—'}</li>
        ${lastRule && CK[lastRule] ? `<li><b>This week's rule</b> (${esc(CK[lastRule].fix || CK[lastRule].name)}): <span data-k="wk-rule">${ruleHits ? `${ruleHits} trade${ruleHits === 1 ? '' : 's'} broke it this week, ${ruleHitsLast} last week` : `kept this week (${ruleHitsLast} last week)`}</span>.</li>` : ''}
        <li><b>Rule for next week:</b> ${worst && CK[worst.id].fix ? esc(CK[worst.id].fix) : 'Keep the same rules; nothing cost you this week.'}</li></ul>
        ${worst && CK[worst.id].fix ? `<div class="acts"><button class="btn sm" data-saverule="${worst.id}" data-week="${esc(ruleScopePrefix + nextWeek)}" ${chosen === worst.id ? 'disabled' : ''}>${chosen === worst.id ? 'Saved for next week' : 'Use this rule next week'}</button></div>` : ''}</section>`;
      /* warn before the trade */
      const pairs = [...new Set(A.map(p => p.pair))].sort();
      if (!ST.tk.pair || !pairs.includes(ST.tk.pair)) ST.tk.pair = pairs[0] || '';
      if (ST.tk.hour == null) { const tb = HA.find(x => x.id === 'time'); ST.tk.hour = tb && tb.block != null ? tb.block : 9; }
      const tw = ticketWarnings(A, HA);
      const opt = (k, items) => `<select data-tk="${k}" aria-label="${k}">${items.map(([v, t]) => `<option value="${esc(v)}" ${String(ST.tk[k]) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
      h += `<section class="coach" id="jvticket"><h4>Warning before the trade</h4><p class="hint" style="margin:0 0 8px">Try an order: the ticket checks it against your own history. It never blocks the order.</p>
        <div class="ticket"><div class="tkrow">${opt('pair', pairs.map(p => [p, p]))}${opt('hour', Array.from({length: 24}, (_, i) => [i, pad2(i) + ':00']))}${opt('aria', [[10, 'ARIA 10/10'], [9, 'ARIA 9/10'], [8, 'ARIA 8/10'], [7, 'ARIA 7/10'], [6, 'ARIA 6/10']])}</div>
        <div class="tkrow">${opt('since', [['none', 'No loss today'], ['5', 'Last loss 5 min ago'], ['12', 'Last loss 12 min ago'], ['30', 'Last loss 30 min ago']])}${opt('losses', [[0, '0 losses today'], [1, '1 loss today'], [2, '2 losses today']])}${opt('today', [[0, 'First trade today'], [1, '1 trade so far'], [2, '2 trades so far'], [3, '3 trades so far'], [4, '4 trades so far']])}</div>
        <div id="jvtkOut">${tw.out.length ? tw.out.map(t => `<div class="alert">${WARN}<span>${esc(t)}</span></div>`).join('') : '<p class="meta" style="margin:8px 0">Nothing in your history flags this trade.</p>'}${tw.info.map(t => `<p class="meta" style="margin:6px 0 0">${esc(t)}</p>`).join('')}</div>
        <div class="acts"><button class="btn pri" data-toast="In the app this opens the order check as usual. The warning is advice only.">Review order</button></div></div></section>`;
      /* earned or lucky */
      const box = (f, t, sub) => { const a = L.filter(f), r = a.filter(p => p.r != null).reduce((s, p) => s + p.r, 0), c = a.reduce((s, p) => s + p.c, 0); return {a, r, c, html: `<div class="box"><span>${t}</span><b data-k="el-${t.split(' ')[0].toLowerCase()}">${a.length} · ${rTxt(r, 1)}</b><small>${money(c)} · ${sub}</small></div>`}; };
      const E = box(p => !brokeRules(p) && p.res === 'win', 'Earned wins', 'rules followed'), Lk = box(p => brokeRules(p) && p.res === 'win', 'Lucky wins', 'rules broken'),
            G = box(p => !brokeRules(p) && p.res !== 'win', 'Good losses', 'rules followed, lost or flat'), B = box(p => brokeRules(p) && p.res !== 'win', 'Earned losses', 'rules broken');
      const profit = E.c + Lk.c;
      h += `<section class="coach" id="jvearned"><h4>Earned or lucky?</h4><div class="grid4">${E.html}${Lk.html}${G.html}${B.html}</div>
        <p class="hint">${Lk.a.length ? `Lucky wins brought ${money(Lk.c)}${profit > 0 ? ` (${pct(Lk.c, profit)} of the money from winning trades)` : ''}. ` : 'No winning trade broke a rule. '}Rules broken means any of: revenge re-entry, sizing up after a loss, repeated entries, risk over the cap, opened outside PROTrader, no stop, stop widened.</p></section>`;
      /* if you had followed your rules */
      const keep = L.filter(p => !brokeRules(p)), kR = keep.filter(p => p.r != null).reduce((s, p) => s + p.r, 0), aR = L.filter(p => p.r != null).reduce((s, p) => s + p.r, 0);
      h += `<section class="coach" id="jvfollowed"><h4>If you had followed your rules</h4><div class="kpis"><div><span>Actual</span><b data-k="fr-actual">${rTxt(aR, 1)}</b><small>${money(L.reduce((s, p) => s + p.c, 0))} · ${L.length} trades · ${pct(L.filter(p => p.res === 'win').length, L.length)} won</small></div>
        <div><span>Without rule-breaking trades</span><b data-k="fr-keep">${rTxt(kR, 1)}</b><small>${money(keep.reduce((s, p) => s + p.c, 0))} · ${keep.length} trades · ${pct(keep.filter(p => p.res === 'win').length, keep.length)} won</small></div></div>
        <p class="hint">An estimate: skipping a trade can change what you do next.</p></section>`;
      /* calibration */
      const byAria = [['ARIA 9–10/10', p => p.aria >= 9], ['ARIA 8/10', p => p.aria === 8], ['ARIA 7/10', p => p.aria === 7], ['ARIA 6/10 or less', p => p.aria != null && p.aria <= 6], ['Not checked', p => p.aria == null]].map(([k, f]) => [k, L.filter(f)]).filter(([, a]) => a.length);
      h += `<section class="coach">${calTable('Does ARIA\'s score work for you?', byAria, 'calAria')}<p class="hint">Your own results by checklist score at entry. Small groups move a lot, so read the trade counts first.</p></section>`;
      const byConf = [5, 4, 3, 2, 1].map(c => [c + ' of 5', L.filter(p => p.conf === c)]).filter(([, a]) => a.length);
      h += `<section class="coach">${calTable('Is your confidence well judged?', byConf, 'calConf')}<p class="hint">The confidence you chose before each trade, against how it went.</p></section>`;
      /* rule streaks and readiness: whole account */
      if (ST.acct === 'all') h += `<section class="coach"><h4>Rule streaks and readiness</h4><p class="meta">Pick one account to see its streak and readiness steps.</p></section>`;
      else {
        const seq = A.slice().sort((a, b) => a.closeTime - b.closeTime), ok = seq.map(p => !brokeRules(p));
        let cur = 0; for (let i = ok.length - 1; i >= 0 && ok[i]; i--) cur++;
        let best = 0, run = 0; ok.forEach(v => { run = v ? run + 1 : 0; best = Math.max(best, run); });
        const last20 = seq.slice(-20);
        h += `<section class="coach" id="jvstreak"><h4>Rule streak</h4><div class="kpis"><div><span>Current</span><b data-k="streak-cur">${cur} trade${cur === 1 ? '' : 's'}</b></div><div><span>Best</span><b data-k="streak-best">${best} trades</b></div></div>
          <div class="dots" aria-label="Last ${last20.length} trades">${last20.map(p => `<i class="${brokeRules(p) ? 'x' : ''}" title="${esc(p.pair)} ${dayKey(p.closeTime)}"></i>`).join('')}</div><p class="hint">Last ${last20.length} trades: green kept every rule, red broke one. A streak counts rules kept, not wins.</p></section>`;
        const rs = A.filter(p => p.r != null).map(p => p.r), mean = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
        const pv = rs.length >= 10 ? signFlipP('ready|' + ST.acct + '|' + rs.length, rs) : null;
        const kept = last20.filter(p => !brokeRules(p)).length, serious = last20.filter(p => SERIOUS.some(id => p.flags.has(id))).length;
        const steps = [[`At least 50 trades`, A.length >= 50, `${A.length} of 50`], [`Rules kept on at least 16 of the last 20`, last20.length >= 20 && kept >= 16, `${kept} of ${last20.length}`],
          [`No serious break in the last 20 (revenge, risk over cap, no stop, stop widened)`, last20.length >= 20 && !serious, `${serious} serious`],
          [`Positive average R that passes the luck test`, mean > 0 && pv != null && pv < 0.05, `${rTxt(mean, 2)}${pv != null ? `, ${(pv * 100).toFixed(1)}% of random sign flips did as well` : ', needs 10 trades'}`]];
        const next = ST.acct === 'paper' ? 'cTrader demo' : ST.acct === 'ctrader-demo' ? 'real money' : null;
        h += `<section class="coach" id="jvready"><h4>${next ? `Ready for ${next}?` : 'Real-money check'}</h4><ul class="steps">${steps.map(([t, ok2, v]) => `<li class="${ok2 ? 'ok' : ''}"><b>${ok2 ? '✓' : '○'}</b><span>${esc(t)}<small data-k="ready">${esc(v)}</small></span></li>`).join('')}</ul>
          <p class="hint">${steps.filter(s => s[1]).length} of 4 met. Advice only: nothing is locked. Uses every trade on this account, ignoring filters.</p></section>`;
      }
      /* self-awareness and early-close reasons: the new review answers */
      const ans = L.filter(p => p.follow === 'Yes' || p.follow === 'No'), match = ans.filter(p => (p.follow === 'Yes') === !brokeRules(p));
      const why = L.filter(p => p.why), wg = {}; why.forEach(p => (wg[p.why] = wg[p.why] || []).push(p));
      h += `<section class="coach" id="jvaware"><h4>Your own answers</h4>${ans.length ? `<p class="meta" data-k="aware">Your "Did you follow your plan?" answer matched the checks on ${match.length} of ${ans.length} trades.</p>` : '<p class="meta">Answer "Did you follow your plan?" on a trade and this shows how often your answer matches the checks.</p>'}
        ${why.length ? calTable('Why you closed by hand', Object.entries(wg).sort((a, b) => b[1].length - a[1].length), 'jvwhy') : '<p class="hint">Pick a reason when you review a trade you closed by hand, and the reasons are compared here.</p>'}</section>`;
      /* needs new data */
      const nd = [['cTrader best and worst price', 'How far each cTrader trade went for and against you, from your broker\'s prices rather than Deriv candles.', 'Track open cTrader positions on the server.'],
        ['Planned adds', 'Stops a planned scale-in being flagged as unplanned.', 'A "plan to add" level in the pre-trade sheet.'],
        ['Deposits and withdrawals', 'Return in percent and a balance curve that separates trading from money moved.', 'Store the cash movements cTrader already reports.'],
        ['Paper costs', 'Paper results that include commission and swap.', 'An optional cost model per instrument.'],
        ['Trading around news', 'A news habit check and news warnings on the ticket.', 'A free or approved news calendar.'],
        ['Sleep and energy', 'Whether low-energy days cost money.', 'An optional check-in, off by default, with consent.'],
        ['Time before the order', 'Whether rushed entries cost more.', 'Record chart-open and order times, with users told first.'],
        ['Instructor class view', 'Which habits are most common across students who agree to share.', 'A consent setting, kept out of AI requests.']];
      h += `<section class="coach" id="jvnewdata"><h4>Coming with new data</h4><p class="hint" style="margin:0 0 8px">These need data PROTrader doesn't save yet, so they show no numbers.</p><div class="newdata">${nd.map(([t, w, a]) => `<div class="nd"><b>${t}</b><span>${w}</span><small>Needs: ${a}</small></div>`).join('')}</div></section>`;
      $('jvmainCard').innerHTML = h;
    }

    /* ── trade replay, events and execution ── */
    function eventsFor(p) {
      const ev = [], same = t => dayKey(t) === dayKey(p.openTime);
      if (p.check) ev.push({t: p.check.checkedAt, txt: `Order checked at ${pxs(p.check.price)}`}, {t: p.check.sentAt, txt: 'Sent to cTrader'});
      ev.push({t: p.openTime, txt: `${p.fromApp ? 'Filled' : 'Opened in cTrader'} at ${pxs(p.entry)}${p.sl0 != null ? `, stop ${pxs(p.sl0)}, target ${pxs(p.tp0)}` : ''}`});
      (p.events || []).forEach(e => ev.push({t: e.t, txt: e.detail, warn: e.type === 'sl_widen_blocked'}));
      p.fills.forEach((f, i) => ev.push({t: f.closeTime, txt: (i < p.fills.length - 1 ? `Partial close, ${f.volume} lots` : String(f.reason || '').startsWith('APEX') ? f.reason : f.reason === 'Stop loss' ? 'Stop hit' : f.reason === 'Take profit' ? 'Target hit' : 'Closed by hand') + ` at ${pxs(+f.exit.toFixed(5))}: ${money(f.c)}`}));
      return ev.sort((a, b) => a.t - b.t).map(e => `<li class="${e.warn ? 'w' : ''}"><time>${same(e.t) ? '' : esc(shortDay(dayKey(e.t))) + ' '}${TIMEFMT.format(new Date(e.t))}${e.t % 60000 && p.check && e.t < p.openTime ? ':' + pad2(new Date(e.t).getUTCSeconds()) : ''}</time> ${esc(e.txt)}</li>`).join('');
    }
    function execFacts(p, fx) {
      let h = '';
      if (p.account !== 'paper') h += fx('Gross · commission · swap', `${money(cents(p.gross))} · ${money(-cents(p.comm))} · ${money(cents(p.swap))}`) + fx('Net after costs', money(p.c));
      if (p.check && p.check.price) { const sign = p.side === 'buy' ? 1 : -1, sl = (p.entry - p.check.price) * sign, pts = Math.round(sl / HOOKS.tick(p.sym, p.pair)), m = slipMoney(p, sl);
        h += fx('Slippage', `${pts > 0 ? pts + ' points worse' : pts < 0 ? -pts + ' points better' : 'none'}${m != null ? ` (${money(-cents(m))})` : ''}`) + (p.check.sentAt ? fx('Time to fill', Math.max(0, (p.openTime - p.check.sentAt) / 1000).toFixed(2) + ' s') : ''); }
      return h;
    }
    const followSeg = p => `<label class="lb">Did you follow your plan? <span class="chip new">New</span></label><div class="tags">${['Yes', 'Partly', 'No'].map(v => `<button class="tag ${p.follow === v ? 'on' : ''}" data-follow="${v}" aria-pressed="${p.follow === v}">${v}</button>`).join('')}</div>` +
      (p.reason === 'Manual' ? `<label class="lb">Why did you close it by hand? <span class="chip new">New</span></label><div class="tags">${['Target too far', 'News', 'Structure changed', 'Fear', 'Other'].map(v => `<button class="tag ${p.why === v ? 'on' : ''}" data-why="${v}" aria-pressed="${p.why === v}">${v}</button>`).join('')}</div>` : '');

    /* ── stats additions ── */
    function statsExtra(S) {
      const list = S.list, withR = list.filter(p => p.r != null);
      const k = (t, v, s, cls, key) => `<div><span>${t}</span><b class="${cls || ''}" ${key ? `data-k="${key}"` : ''}>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`;
      const planned = list.filter(p => p.sl0 != null && p.tp0 != null && p.entry !== p.sl0).map(p => Math.abs(p.tp0 - p.entry) / Math.abs(p.entry - p.sl0));
      const mf = list.filter(p => p.mfeR != null), wins = mf.filter(p => p.res === 'win' && p.r != null);
      let run = 0, peak = 0, dd = 0; withR.slice().sort((a, b) => a.closeTime - b.closeTime).forEach(p => { run += p.r; peak = Math.max(peak, run); dd = Math.min(dd, run - peak); });
      let h = `<div><h4>Plan against result</h4><div class="kpis" id="jvkpis2">${k('Planned R', planned.length ? (planned.reduce((a, b) => a + b, 0) / planned.length).toFixed(2) + 'R' : '—', 'average target ÷ stop', '', 'plannedR')}${k('Realised R', rTxt(S.avgR, 2), 'average result', '', 'realR')}
        ${k('Best price reached', mf.length ? rTxt(mf.reduce((s, p) => s + p.mfeR, 0) / mf.length, 2) : '—', 'average, from candles', 'pos', 'mfe')}${k('Worst price reached', mf.length ? rTxt(mf.reduce((s, p) => s + p.maeR, 0) / mf.length, 2) : '—', 'average, from candles', 'neg', 'mae')}
        ${k('Winners gave back', wins.length ? rTxt(wins.reduce((s, p) => s + p.mfeR - p.r, 0) / wins.length, 2) : '—', 'best price minus result', '', 'giveback')}${k('Deepest dip in R', rTxt(dd, 2), 'closed trades, peak to low', dd < 0 ? 'neg' : '', 'ddR')}</div>
        <p class="hint">Best and worst price come from Deriv candles while each trade was open: exact for paper trades, approximate for cTrader trades because the broker's prices differ slightly.</p></div>`;
      const ct = list.filter(p => p.account !== 'paper');
      if (ct.length) { const g = ct.reduce((s, p) => s + cents(p.gross), 0), cm = ct.reduce((s, p) => s + cents(p.comm), 0), sw = ct.reduce((s, p) => s + cents(p.swap), 0), gw = ct.filter(p => p.gross > 0).reduce((s, p) => s + cents(p.gross), 0);
        const ex = ct.filter(p => p.check && p.check.price && p.check.sentAt), slip = ex.map(p => slipMoney(p, (p.entry - p.check.price) * (p.side === 'buy' ? 1 : -1))).filter(v => v != null);
        h += `<div><h4>cTrader costs and execution</h4><div class="kpis" id="jvkpis3">${k('Gross', money(g), ct.length + ' trades', '', 'ct-gross')}${k('Commission', money(-cm), gw ? pct(cm, gw) + ' of gross wins' : '', 'neg', 'ct-comm')}${k('Swap', money(sw), '', '', 'ct-swap')}${k('Net', money(g - cm + sw), '', g - cm + sw > 0 ? 'pos' : 'neg', 'ct-net')}
          ${slip.length ? k('Slippage', money(-Math.round(slip.reduce((a, b) => a + b, 0) * 100)), `${slip.length} orders on USD-priced markets`, '', 'ct-slip') : ''}${ex.length ? k('Average time to fill', Math.max(0, ex.reduce((s, p) => s + p.openTime - p.check.sentAt, 0) / ex.length / 1000).toFixed(2) + ' s', `${ex.length} orders sent from PROTrader`, '', 'ct-fill') : ''}</div>
          <p class="hint">Slippage compares the price each order was checked at with its fill. Trades opened in cTrader itself have no check, so they're left out.</p></div>`; }
      else h += `<p class="hint">Paper trades carry no commission or swap.</p>`;
      const bins = [['−1.5R or worse', r => r <= -1.5], ['−1.5 to −0.5R', r => r > -1.5 && r <= -0.5], ['−0.5 to +0.5R', r => r > -0.5 && r < 0.5], ['+0.5 to +1.5R', r => r >= 0.5 && r < 1.5], ['+1.5 to +2.5R', r => r >= 1.5 && r < 2.5], ['+2.5R or better', r => r >= 2.5]];
      const cnt = bins.map(([t, f]) => [t, withR.filter(p => f(p.r)).length]), mx = Math.max(1, ...cnt.map(c => c[1]));
      h += `<div id="jvhist"><h4>Results in R</h4><div class="hist">${cnt.map(([t, n], i) => `<div class="hb"><i style="height:${Math.round(100 * n / mx)}%;background:${i < 2 ? 'var(--down)' : i === 2 ? '#9aa6a2' : 'var(--up)'}"></i><b data-k="hist">${n}</b><span>${t}</span></div>`).join('')}</div></div>`;
      return h;
    }
    function tradesTable(S) {
      const sorts = {new: (a, b) => b.closeTime - a.closeTime, old: (a, b) => a.closeTime - b.closeTime, win: (a, b) => b.c - a.c, loss: (a, b) => a.c - b.c, bestR: (a, b) => (b.r ?? -99) - (a.r ?? -99), worstR: (a, b) => (a.r ?? 99) - (b.r ?? 99)};
      const rows = S.list.slice().sort(sorts[ST.sort]), shown = ST.all ? rows : rows.slice(0, 8);
      let h = `<div id="jvallTrades"><h4>All trades</h4><div class="filters"><select data-sort="1" aria-label="Sort trades">${[['new', 'Newest first'], ['old', 'Oldest first'], ['win', 'Biggest win'], ['loss', 'Biggest loss'], ['bestR', 'Best R'], ['worstR', 'Worst R']].map(([v, t]) => `<option value="${v}" ${ST.sort === v ? 'selected' : ''}>${t}</option>`).join('')}</select><button class="btn sm" id="jvcsvBtn">${ST.csv ? 'Hide CSV' : 'Export CSV'}</button></div>`;
      if (ST.csv) {
        const q = v => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
        const f = ms => dayKey(ms) + ' ' + TIMEFMT.format(new Date(ms));
        const csv = ['account,pair,side,timeframe,opened_lagos,closed_lagos,lots,entry,exit,stop,target,net_usd,r,setup,aria,habits'].concat(rows.map(p => [acctShort(p.account), p.pair, p.side, fmtTf(p.tf), f(p.openTime), f(p.closeTime), p.volume, p.entry, +p.exit.toFixed(5), p.sl0 ?? '', p.tp0 ?? '', (p.c / 100).toFixed(2), p.r == null ? '' : p.r.toFixed(2), p.setup || '', p.aria ?? '', [...p.flags].map(id => CK[id].name).join('; ')].map(q).join(','))).join('\n');
        h += `<textarea class="note csv" readonly aria-label="CSV of these trades">${esc(csv)}</textarea><p class="hint">In the app this downloads as a file. ${rows.length} rows, matching the filters.</p>`;
      }
      h += `<div class="tlist">${shown.map(tradeRow).join('')}</div>${rows.length > 8 ? `<div class="acts"><button class="btn sm" id="jvallBtn">${ST.all ? 'Show fewer' : `Show all ${rows.length}`}</button></div>` : ''}</div>`;
      return h;
    }

    /* ── interaction ── */
    ROOT.addEventListener('click', e => {
      const t = e.target.closest('button,[data-close]'); if (!t) return;
      if (t.dataset.acct) { ST.acct = t.dataset.acct; ST.f = {pair: '', tf: '', setup: '', res: '', aria: '', mode: ''}; ST.day = null; ST.trade = null; ST.hopen = null; return render(); }
      if (t.dataset.tab) { ST.tab = t.dataset.tab; ST.trade = null; ST.rangeMode = false; ST.rangeA = null; if (ST.tab !== 'cal') ST.day = null; return render(); }
      if ('exercise' in t.dataset) { close(); return void window.LessonPractice?.open('aside'); }
      if (t.dataset.hview) { Object.assign(ST, {tab: 'habits', hview: t.dataset.hview, trade: null, day: null, hopen: null}); return render(); }
      if (t.dataset.unit) { ST.unit = t.dataset.unit; return render(); }
      if (t.id === 'jvprevM' || t.id === 'jvnextM') { const i = months.indexOf(monthKey()) + (t.id === 'jvprevM' ? -1 : 1); const [y, m] = months[Math.max(0, Math.min(months.length - 1, i))].split('-'); ST.y = +y; ST.m = +m - 1; ST.day = null; ST.trade = null; return render(); }
      if (t.id === 'jvpickRange') { ST.rangeMode = !ST.rangeMode; ST.rangeA = null; return render(); }
      if (t.id === 'jvclearRange') { ST.range = null; return render(); }
      if (t.dataset.day && ST.rangeMode) { const k = t.dataset.day; if (!ST.rangeA) { ST.rangeA = k; return render(); } ST.range = {a: k < ST.rangeA ? k : ST.rangeA, b: k < ST.rangeA ? ST.rangeA : k}; ST.rangeMode = false; ST.rangeA = null; ST.day = null; ST.trade = null; return render(); }
      if (t.dataset.day) { ST.day = t.dataset.day; ST.trade = null; return render(); }
      if (t.dataset.hopen) { ST.hopen = ST.hopen === t.dataset.hopen ? null : t.dataset.hopen; return render(); }
      if (t.dataset.lopen) { ST.lopen = ST.lopen === t.dataset.lopen ? null : t.dataset.lopen; return render(); }
      if (t.dataset.saverule) { HOOKS.saveRule(t.dataset.week, t.dataset.saverule); RAW_NOTES['rule:' + t.dataset.week] = {rule: t.dataset.saverule}; toast('Saved as your rule for next week.'); return render(); }
      if (t.dataset.toast) { toast(t.dataset.toast); return; }
      if (t.id === 'jvcsvBtn') { ST.csv = !ST.csv; return render(); }
      if (t.id === 'jvallBtn') { ST.all = !ST.all; return render(); }
      if (t.dataset.follow || t.dataset.why) { const p = POS.find(x => x.key === ST.trade); if (t.dataset.follow) p.follow = p.follow === t.dataset.follow ? null : t.dataset.follow; else p.why = p.why === t.dataset.why ? null : t.dataset.why; HOOKS.saveTrade(p); return renderSide(); }
      if (t.dataset.trade) { ST.trade = t.dataset.trade; if (ST.tab === 'cal' && !ST.day) ST.day = dayKey(POS.find(p => p.key === ST.trade).closeTime); return render(); }
      if (t.dataset.later) return addLater(t);
      if (t.dataset.back) { ST.trade = null; return render(); }
      if (t.dataset.close) { ST.day = null; ST.trade = null; return render(); }
      if (t.id === 'jvclearF') { ST.f = {pair: '', tf: '', setup: '', res: '', aria: '', mode: ''}; ST.range = null; return render(); }
      if (t.id === 'jvreviewNext') { const p = scoped().filter(x => x.dec && !x.reviewed).sort((a, b) => a.closeTime - b.closeTime)[0]; if (p) { ST.trade = p.key; renderSide(); } return; }
      if (t.dataset.tag) { const p = POS.find(x => x.key === ST.trade); const i = p.tags.indexOf(t.dataset.tag); if (i < 0) p.tags.push(t.dataset.tag); else p.tags.splice(i, 1); t.classList.toggle('on'); t.setAttribute('aria-pressed', i < 0); HOOKS.saveTrade(p); return; }
      if (t.dataset.act) {
        const p = POS.find(x => x.key === ST.trade);
        if (t.dataset.act === 'chart') HOOKS.chart(p);
        if (t.dataset.act === 'full') { dropPlayer(); return HOOKS.reviewTrade(p, (ST.day ? POS.filter(x => (ST.acct === 'all' || x.account === ST.acct) && dayKey(x.closeTime) === ST.day) : [p]), !!JPRO_STATE.readOnly, render); }
        if (t.dataset.act === 'review') HOOKS.review(p);
      }
      const J = window.JPRO;
      if (J) {
        if (t.id === 'jvimportBtn') {
          return J.openImportModal(ROOT, D.signedIn, (JPRO_STATE.imports && JPRO_STATE.imports.accounts) || [], {
            onPreview: async payload => {
              const r = await fetch('/api/journal/import/preview', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
              const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Preview failed.'); return j;
            },
            onCommit: async payload => {
              if (D.signedIn) {
                const r = await fetch('/api/journal/import/commit', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
                const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Import failed.');
                toast(`Imported ${j.stored} trade${j.stored === 1 ? '' : 's'} into ${j.accountLabel}.`);
              } else {
                const loc = J.getImportsLocal();
                const slug = (payload.accountLabel || 'imported').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported';
                const prev = (loc.fillsByAccount && loc.fillsByAccount[slug]) || [];
                const merged = prev.concat(payload.trades || []);
                loc.fillsByAccount = Object.assign({}, loc.fillsByAccount, {[slug]: merged});
                loc.accounts = (loc.accounts || []).filter(a => a.slug !== slug).concat([{slug, label: payload.accountLabel || 'Imported', count: merged.length}]);
                J.saveImportsLocal(loc);
                toast(`Imported ${(payload.trades || []).length} trades on this device.`);
              }
              return syncActiveAccount();
            },
            onDelete: async slug => {
              if (D.signedIn) await fetch('/api/journal/imports/' + encodeURIComponent(slug), {method: 'DELETE', credentials: 'same-origin'});
              else {
                const loc = J.getImportsLocal();
                loc.accounts = (loc.accounts || []).filter(a => a.slug !== slug);
                if (loc.fillsByAccount) delete loc.fillsByAccount[slug];
                J.saveImportsLocal(loc);
              }
              toast('Imported account removed.');
              return syncActiveAccount();
            },
          });
        }
        const jproAct = t.dataset.jpro;
        if (jproAct === 'wi-reset') { JPRO_STATE.wi = {maxLossR: null, maxDailyLosses: null, stripHabits: false, onlyAPlus: false, fixedTargetR: null}; return renderStats(); }
        if (jproAct === 'hydrate') {
          JPRO_STATE.hydratingTxt = 'Reconstructing…'; renderStats();
          J.hydrateExcursions(scoped(), HOOKS.candles, (done, upd) => { JPRO_STATE.hydratingTxt = `${done} checked (${upd} updated)…`; }).then(res => {
            JPRO_STATE.hydratingTxt = ''; toast(`MAE/MFE updated for ${res.updated} trade${res.updated === 1 ? '' : 's'}.`); render();
          });
          return;
        }
        if (jproAct === 'pb-new') {
          return J.openPlaybookModal(ROOT, null, async pb => {
            if (D.signedIn) {
              const r = await fetch('/api/journal/playbooks', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(pb)});
              const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Could not save.'); pb = j.playbook;
            }
            JPRO_STATE.playbooks = [pb].concat(JPRO_STATE.playbooks.filter(x => x.id !== pb.id));
            J.savePlaybooksLocal(JPRO_STATE.playbooks);
            if (typeof J.renderTicketPlaybook === 'function') J.renderTicketPlaybook();
            toast('Playbook saved.'); render();
          });
        }
        if (jproAct === 'missed-new') {
          const defPair = typeof S !== 'undefined' && S.sym ? (typeof otSpec === 'function' ? otSpec(S.sym).label : S.sym) : 'XAU/USD';
          const defTf = typeof S !== 'undefined' && S.tf ? String(S.tf).toUpperCase() : '15M';
          return J.openMissedModal(ROOT, JPRO_STATE.playbooks, {pair: defPair, tf: defTf}, async ms => {
            if (D.signedIn) {
              const r = await fetch('/api/journal/missed', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(ms)});
              const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Could not save.'); ms = j.missed;
            }
            JPRO_STATE.missed = [ms].concat(JPRO_STATE.missed.filter(x => x.id !== ms.id));
            J.saveMissedLocal(JPRO_STATE.missed);
            toast('Missed trade logged.'); render();
          });
        }
        if (jproAct === 'toggle-share' && D.signedIn) {
          const next = !JPRO_STATE.shareEnabled;
          fetch('/api/journal/mentor/sharing', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({shareEnabled: next})})
            .then(r => r.ok ? r.json() : null).then(j => { if (j) { JPRO_STATE.shareEnabled = j.shareEnabled; toast(next ? 'Academy sharing enabled.' : 'Journal set to private.'); render(); } });
          return;
        }
        if (jproAct === 'exit-inspect') { inspectingStudent = null; return syncActiveAccount(); }
        if (t.dataset.jproPbedit) {
          const ex = JPRO_STATE.playbooks.find(x => x.id === t.dataset.jproPbedit);
          if (ex) return J.openPlaybookModal(ROOT, ex, async pb => {
            if (D.signedIn) {
              const r = await fetch('/api/journal/playbooks', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(pb)});
              const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Could not save.'); pb = j.playbook;
            }
            JPRO_STATE.playbooks = JPRO_STATE.playbooks.map(x => x.id === pb.id ? pb : x);
            J.savePlaybooksLocal(JPRO_STATE.playbooks);
            if (typeof J.renderTicketPlaybook === 'function') J.renderTicketPlaybook();
            toast('Playbook updated.'); render();
          });
        }
        if (t.dataset.jproPbdel) {
          const id = t.dataset.jproPbdel;
          if (D.signedIn) fetch('/api/journal/playbooks/' + encodeURIComponent(id), {method: 'DELETE', credentials: 'same-origin'}).catch(() => {});
          JPRO_STATE.playbooks = JPRO_STATE.playbooks.filter(x => x.id !== id);
          J.savePlaybooksLocal(JPRO_STATE.playbooks);
          if (typeof J.renderTicketPlaybook === 'function') J.renderTicketPlaybook();
          toast('Playbook removed.'); return render();
        }
        if (t.dataset.jproPbadopt) {
          const tpl = J.TEMPLATES.find(x => x.id === t.dataset.jproPbadopt);
          if (tpl) {
            const pb = Object.assign({}, tpl, {id: tpl.id + '_' + Date.now().toString(36).slice(-4)});
            const apply = saved => {
              JPRO_STATE.playbooks = [saved].concat(JPRO_STATE.playbooks);
              J.savePlaybooksLocal(JPRO_STATE.playbooks);
              if (typeof J.renderTicketPlaybook === 'function') J.renderTicketPlaybook();
              toast(`Adopted "${saved.name}".`); render();
            };
            if (D.signedIn) {
              fetch('/api/journal/playbooks', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(pb)})
                .then(r => r.json()).then(j => { if (j && j.playbook) apply(j.playbook); }).catch(() => apply(pb));
            } else apply(pb);
            return;
          }
        }
        if (t.dataset.jproMsdel) {
          const id = t.dataset.jproMsdel;
          if (D.signedIn) fetch('/api/journal/missed/' + encodeURIComponent(id), {method: 'DELETE', credentials: 'same-origin'}).catch(() => {});
          JPRO_STATE.missed = JPRO_STATE.missed.filter(x => x.id !== id);
          J.saveMissedLocal(JPRO_STATE.missed);
          return render();
        }
        if (t.dataset.jproWitog) {
          const k = t.dataset.jproWitog;
          JPRO_STATE.wi[k] = !JPRO_STATE.wi[k];
          return renderStats();
        }
        if (t.dataset.jproTgrade && !JPRO_STATE.readOnly) {
          const p = POS.find(x => x.key === ST.trade);
          if (p) { p.grade = p.grade === t.dataset.jproTgrade ? null : t.dataset.jproTgrade; HOOKS.saveTrade(p); return renderSide(); }
        }
        if (t.dataset.jproInspect) { inspectingStudent = t.dataset.jproInspect; return syncActiveAccount(); }
      }
    });
    ROOT.addEventListener('change', e => { const ds = e.target.dataset || {}, f = ds.f; if (f) { ST.f[f] = e.target.value; ST.trade = null; render(); }
      if (ds.tk) { ST.tk[ds.tk] = e.target.value; render(); }
      if (ds.sort) { ST.sort = e.target.value; render(); }
      if (ds.jproWi) { JPRO_STATE.wi[ds.jproWi] = e.target.value === '' ? null : parseFloat(e.target.value); renderStats(); }
      if (ds.jproTpb && !JPRO_STATE.readOnly) {
        const p = POS.find(x => x.key === ST.trade);
        if (p) { p.playbookId = e.target.value || null; p.checkedRules = []; HOOKS.saveTrade(p); renderSide(); }
      }
      if (ds.jproTrule && !JPRO_STATE.readOnly) {
        const p = POS.find(x => x.key === ST.trade);
        if (p) {
          const set = new Set(p.checkedRules || []);
          if (e.target.checked) set.add(ds.jproTrule); else set.delete(ds.jproTrule);
          p.checkedRules = [...set]; HOOKS.saveTrade(p); renderSide();
        }
      } });
    ROOT.addEventListener('submit', e => {
      const form = e.target.closest('[data-jpro-fbform]');
      if (!form) return;
      e.preventDefault();
      const tradeKey = form.dataset.jproFbform;
      const comment = (form.comment && form.comment.value || '').trim();
      const rating = form.rating ? form.rating.value : '';
      if (!comment || !D.signedIn) return;
      const studentUid = JPRO_STATE.inspecting ? JPRO_STATE.inspecting.id : '';
      fetch('/api/journal/mentor/feedback', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({studentUid, tradeKey, comment, rating})})
        .then(r => r.json()).then(j => {
          if (j && j.ok && j.item) { JPRO_STATE.feedback.push(j.item); toast('Feedback posted.'); renderSide(); }
          else toast((j && j.error) || 'Could not post feedback.');
        }).catch(() => toast('Could not post feedback.'));
    });
    ROOT.addEventListener('input', e => {
      if (e.target.dataset && e.target.dataset.jproMsearch) {
        JPRO_STATE.mentorQuery = e.target.value;
        $('jvmainCard').innerHTML = window.JPRO ? window.JPRO.renderMentorTab({isTeacher: JPRO_STATE.isTeacher, students: JPRO_STATE.mentorStudents, feedback: JPRO_STATE.feedback, shareEnabled: JPRO_STATE.shareEnabled, query: JPRO_STATE.mentorQuery}) : '';
        const inp = ROOT.querySelector('[data-jpro-msearch]');
        if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        return;
      }
      const cue = id => { const el = e.target.parentNode && e.target.parentNode.querySelector('#' + id); if (!el) return () => {};
        el.className = 'nsave busy'; el.textContent = 'Saving…'; const v = e.target.value;
        return st => { if (!el.isConnected || e.target.value !== v) return; el.className = 'nsave ' + (st === 'failed' ? 'bad' : 'ok');
          el.textContent = st === 'failed' ? 'Not saved: check your connection, then type again' : st === 'device' ? 'Saved on this device ✓ (sign in to keep it everywhere)' : 'Saved ✓'; }; };
      if (e.target.dataset.note) { const k = e.target.dataset.note; if (e.target.value.trim()) RAW_NOTES['day:' + k] = {text: e.target.value}; else delete RAW_NOTES['day:' + k]; HOOKS.saveDay(k, e.target.value.trim(), cue('jvdaySave')); }
      if (e.target.dataset.tnote) { const p = POS.find(x => x.key === e.target.dataset.tnote); if (p) { p.noteTxt = e.target.value; HOOKS.saveTrade(p, cue('jvtradeSave')); } }
    });
    const onKey = e => { if (!ROOT.isConnected) return document.removeEventListener('keydown', onKey); if (e.key !== 'Escape' || !document.getElementById('jv3')) return; if ((ST.day || ST.trade) && isPhone()) { ST.day = null; ST.trade = null; render(); } else HOOKS.close(); };
    let wasPhone = isPhone(), wasWide = wide();
    const onResize = () => { if (!ROOT.isConnected) return removeEventListener('resize', onResize); if (isPhone() !== wasPhone) { wasPhone = isPhone(); renderSide(); } if (wide() !== wasWide) { wasWide = wide(); render(); } };
    if (!headless) {
      if (ROOT.id === 'jv3') document.addEventListener('keydown', onKey);
      addEventListener('resize', onResize);
    }
    ROOT.__journalCleanup = () => {
      stopCurveRO();
      dropPlayer();
      document.removeEventListener('keydown', onKey);
      removeEventListener('resize', onResize);
    };
    const lastM = months.length ? months[months.length - 1] : dayKey(D.asOf).slice(0, 7);
    ST.y = +lastM.slice(0, 4); ST.m = +lastM.slice(5, 7) - 1;
    ST.acct = D.defaultAcct || 'paper';
    if (!headless && !isPhone()) { const bk = new Set([...buckets(scoped()).keys()].concat(ASIDES.map(asideDay).filter(k => asidesOn(k).length))), t = dayKey(D.asOf); ST.day = bk.has(t) ? t : ([...bk.keys()].filter(k => k.startsWith(lastM)).sort().pop() || null); }
    const showAside = id => { const a = ASIDES.find(x => x.id === id); if (!a) return; Object.assign(ST, {acct: 'paper', tab: 'cal', day: asideDay(a), trade: 'aside:' + id}); ST.y = +ST.day.slice(0, 4); ST.m = +ST.day.slice(5, 7) - 1; render(); };
    const showPatterns = () => { Object.assign(ST, {acct: 'paper', tab: 'habits', hview: 'aside', day: null, trade: null}); render(); };
    ROOT.__journal = {showAside, showPatterns, POS, acctShort, buckets, summarize, scoped, ST, money, moneyCell, dayKey, habitsFor, render, acctList, BUSY, CK, RULE_IDS, SERIOUS, ticketWarnings};
    if (!headless) render();

  }

  let preKey = null;
  function close() {
    if (preKey) { document.removeEventListener('keydown', preKey); preKey = null; }
    const r = document.getElementById('jv3');
    if (r) {
      if (typeof r.__journalCleanup === 'function') try { r.__journalCleanup(); } catch (_) {}
      r.remove();
    }
    document.documentElement.style.overflow = '';
    if (lastRoot && lastRoot._back) try { lastRoot._back.focus(); } catch (_) {}
  }
  async function open(at) {
    if (document.getElementById('jv3')) return;
    if (!document.getElementById('jv3css')) { const st = document.createElement('style'); st.id = 'jv3css'; st.textContent = CSS; document.head.appendChild(st); }
    const root = document.createElement('div'); root.id = 'jv3'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Trade journal'); root.tabIndex = -1;
    root._back = document.activeElement; lastRoot = root;
    root.innerHTML = '<button class="jvclose" type="button" data-jvclose="1" aria-label="Close the journal">\u2715</button><div class="jvload">Loading your journal\u2026</div>';
    document.body.appendChild(root); document.documentElement.style.overflow = 'hidden'; root.focus();
    root.addEventListener('click', e => { if (e.target.closest('[data-jvclose]')) close(); });
    preKey = e => { if (e.key === 'Escape' && document.getElementById('jv3')) close(); };
    document.addEventListener('keydown', preKey);
    try { if (typeof loadAcademyCatalog === 'function') await loadAcademyCatalog(); } catch (_) {}
    let D;
    try { D = await load(); } catch (e) { root.innerHTML = '<button class="jvclose" type="button" data-jvclose="1" aria-label="Close the journal">\u2715</button><div class="jvload">The journal could not load. Check your connection and try again.<div style="margin-top:12px"><button class="btn" type="button" data-jvclose="1">Close</button></div></div>'; return; }
    if (!root.isConnected) return;
    if (preKey) { document.removeEventListener('keydown', preKey); preKey = null; }
    root.innerHTML = MARKUP + '<main class="wrap"><div class="grid"><div class="mcol"><div class="tabdock"></div><section class="card" id="jvmainCard" aria-live="polite"></section></div><aside class="side" id="jvside"></aside></div></main>';
    const src = root.querySelector('#jvsrc');
    if (src) src.textContent = D.signedIn ? 'Every closed trade is kept on the server, so nothing drops off after 500 fills.' : 'Signed out: this shows the trades saved on this device. Sign in to keep every closed trade.';
    run(D, root, hooks(close));
    if (at && at.aside) root.__journal.showAside(at.aside); else if (at && at.patterns) root.__journal.showPatterns();
  }
  /* The order ticket's warning: the trader's own history checked against the order being built. Advice only. */
  let eng = null, engSig = '', engH = null;
  function engine() {
    const fills = typeof S !== 'undefined' && Array.isArray(S.trades) ? S.trades.filter(f => f && f.closeTime) : [];
    const C = typeof CTR !== 'undefined' ? CTR : null;
    const ctrId = C && C.routing && C.routing() && lastD ? (lastD.accounts.find(a => a.id !== 'paper') || {}).id : null;
    const sig = (ctrId ? ctrId + lastD.asOf : 'paper') + ':' + fills.length + ':' + (fills.length ? fills[fills.length - 1].closeTime : 0);
    if (eng && engSig === sig) return eng;
    const D = ctrId ? lastD : {asOf: Date.now(), timeZone: (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC',
      accounts: [{id: 'paper', label: 'Paper', balanceNow: typeof S !== 'undefined' && Number.isFinite(+S.balance) ? +S.balance : null}],
      paperFills: fills.map(f => Object.assign({pair: f.pair || f.sym}, f)), ctraderDeals: [], decisions: {}, notes: {}, defaultAcct: 'paper'};
    const root = document.createElement('div');
    run(D, root, hooks(() => {}), {headless: true});
    eng = root.__journal; eng.acct = ctrId || 'paper'; engSig = sig; engH = null;
    return eng;
  }
  function ticketAdvice(ctx) {
    try {
      const E = engine(); E.ST.acct = E.acct;
      const A = E.acctList(); if (A.length < 5) return [];
      if (!engH) engH = E.habitsFor(A);
      const now = Date.now(), today = E.dayKey(now);
      const lost = A.filter(p => p.res === 'loss' && E.dayKey(p.closeTime) === today).sort((a, b) => b.closeTime - a.closeTime);
      E.ST.tk = {pair: ctx.pair, hour: new Date().getHours(), aria: ctx.aria == null ? 'x' : ctx.aria, since: lost.length ? Math.round((now - lost[0].closeTime) / 60000) : 'none',
        losses: Math.min(2, lost.length), today: A.filter(p => E.dayKey(p.openTime) === today).length};
      return E.ticketWarnings(A, engH).out.slice(0, 2);
    } catch (_) { return []; }
  }
  /* ── the trading day (static/day-v1.js) reads the same trades, checks and answers as the journal ── */
  let dayPaper = [], dayCtr = {key: null, acct: null, deals: [], at: 0}, dayBusy = null, dEng = null, dSig = '';
  const user = () => { try { return typeof ACCOUNT !== 'undefined' && typeof ACCOUNT.user === 'function' ? ACCOUNT.user() : null; } catch (_) { return null; } };
  /* Loads what the journal overlay would, but only the notes, paper trades and the active cTrader account. */
  function dayLoad(force) {
    if (dayBusy) return dayBusy;
    dayBusy = (async () => {
      if (!notesIn) {
        const guest = typeof ACCOUNT !== 'undefined' && typeof ACCOUNT.booted === 'function' && ACCOUNT.booted() && !user();
        let got = null;
        if (!guest) try { const r = await fetch('/api/journal/data', {credentials: 'same-origin', cache: 'no-store'}); if (r.ok) got = await r.json(); } catch (_) {}
        if (!notesIn) {                             // the journal itself may have loaded meanwhile
          signedIn = !!got || !!user();
          notes = Object.assign(got ? Object.assign({}, got.notes || {}) : localNotes(), notes);
          if (got) dayPaper = got.paper || [];
          notesIn = !!got || guest; noteV++;
        }
      }
      const C = typeof CTR !== 'undefined' ? CTR : null, a = C && C.routing && C.routing() && C.account ? C.account() : null;
      if (a && (force || dayCtr.key !== 'ctrader:' + a.id || Date.now() - dayCtr.at > 900000)) {
        const key = 'ctrader:' + a.id, live = !!(C.isLive && C.isLive()), lbl = (C.acctName && C.acctName()) || (live ? 'cTrader REAL' : 'cTrader demo');
        try {
          const deals = ctrDeals(await C.api('/journal?account=' + encodeURIComponent(a.id)), key);
          dayCtr = {key, deals, at: Date.now(), acct: {id: key, cls: live ? 'ctrader-live' : 'ctrader-demo', label: lbl, short: lbl, balanceNow: C.state && Number.isFinite(+C.state.balance) ? +C.state.balance : null}};
        } catch (_) { dayCtr.at = Date.now(); }
      }
    })().finally(() => { dayBusy = null; });
    return dayBusy;
  }
  function dayEngine() {
    const fills = typeof S !== 'undefined' && Array.isArray(S.trades) ? S.trades.filter(f => f && f.closeTime) : [];
    const sig = [fills.length, fills.length ? fills[fills.length - 1].closeTime : 0, dayPaper.length, dayCtr.key, dayCtr.at, noteV].join(':');
    if (dEng && dSig === sig) return dEng;
    const m = new Map(); dayPaper.forEach(f => m.set(fkey(f), f)); fills.forEach(f => m.set(fkey(f), Object.assign({}, m.get(fkey(f)) || {}, f)));
    const D = {asOf: Date.now(), timeZone: (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC', ctraderDeals: dayCtr.deals, decisions: {}, notes: Object.assign({}, localNotes(), notes), defaultAcct: 'paper',
      accounts: [{id: 'paper', cls: 'paper', label: 'Paper', short: 'Paper', balanceNow: typeof S !== 'undefined' && Number.isFinite(+S.balance) ? +S.balance : null}].concat(dayCtr.acct ? [dayCtr.acct] : []),
      paperFills: [...m.values()].map(f => Object.assign({pair: f.pair || f.sym}, f))};
    const root = document.createElement('div');
    run(D, root, hooks(() => {}), {headless: true});
    dEng = root.__journal; dSig = sig;
    return dEng;
  }
  const noteOf = k => notes[k] || localNotes()[k] || null;
  /* Adds to a note without losing what is already on it (setup, rules ticked, tags, text). */
  async function mergeNote(k, patch, done) {
    await dayLoad();
    const next = Object.assign({}, localNotes()[k], notes[k], patch);
    Object.keys(next).forEach(f => { if (next[f] == null || next[f] === '' || (Array.isArray(next[f]) && !next[f].length)) delete next[f]; });
    try { const l = localNotes(); if (l[k]) { l[k] = next; localStorage.setItem(NOTE_LS, JSON.stringify(l)); } } catch (_) {}
    saveNote(k, Object.keys(next).length ? next : null, done);
    if (window.JV3.onNote) window.JV3.onNote(k);
    return next;
  }
  function forgetDay() { notesIn = false; notes = {}; dayPaper = []; dayCtr = {key: null, acct: null, deals: [], at: 0}; signedIn = false; dSig = ''; engSig = ''; }
  async function syncActiveAccount() {
    engSig = '';
    const root = document.getElementById('jv3');
    if (!root) return null;
    try {
      const D = await load();
      if (!root.isConnected) return null;
      if (typeof root.__journalCleanup === 'function') try { root.__journalCleanup(); } catch (_) {}
      root.innerHTML = MARKUP + '<main class="wrap"><div class="grid"><div class="mcol"><div class="tabdock"></div><section class="card" id="jvmainCard" aria-live="polite"></section></div><aside class="side" id="jvside"></aside></div></main>';
      const src = root.querySelector('#jvsrc');
      if (src) src.textContent = D.signedIn ? 'Every closed trade is kept on the server, so nothing drops off after 500 fills.' : 'Signed out: this shows the trades saved on this device. Sign in to keep every closed trade.';
      run(D, root, hooks(close));
      return D;
    } catch (_) { return null; }
  }
  function inspectStudent(uid) {
    inspectingStudent = uid ? String(uid) : null;
    if (document.getElementById('jv3')) return syncActiveAccount();
    return open();
  }
  function exitStudent() {
    inspectingStudent = null;
    return syncActiveAccount();
  }
  window.JV3 = {open, close, load, onClose, ticketAdvice, syncActiveAccount, inspectStudent, exitStudent, dayLoad, dayEngine, dayDeals: k => dayCtr.key === k ? dayCtr.deals : [], noteOf, mergeNote, forgetDay, _last: () => lastD};
})();
