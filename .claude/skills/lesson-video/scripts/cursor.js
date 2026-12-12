(()=>{const c=document.createElement('div');c.id='__cur';
const svg="<svg xmlns='http://www.w3.org/2000/svg' width='30' height='30' viewBox='0 0 24 24'><path d='M3 2l7 19 3-8 8-3z' fill='white' stroke='black' stroke-width='1.5'/></svg>";
c.style.cssText='position:fixed;left:0;top:0;width:30px;height:30px;margin:-4px 0 0 -4px;z-index:2147483647;pointer-events:none;background:no-repeat url("data:image/svg+xml;utf8,'+encodeURIComponent(svg)+'");filter:drop-shadow(0 2px 3px rgba(0,0,0,.6))';
document.body.appendChild(c);
document.addEventListener('mousemove',e=>{c.style.transform=`translate(${e.clientX}px,${e.clientY}px)`},true);
document.addEventListener('mousedown',e=>{const r=document.createElement('div');r.style.cssText=`position:fixed;left:${e.clientX-24}px;top:${e.clientY-24}px;width:48px;height:48px;border-radius:50%;border:3px solid #4F8CFF;z-index:2147483646;pointer-events:none;transition:all .5s ease-out;opacity:1`;document.body.appendChild(r);requestAnimationFrame(()=>{r.style.transform='scale(1.8)';r.style.opacity='0'});setTimeout(()=>r.remove(),600)},true)})()
