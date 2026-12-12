"""Render a lesson's graphics (title cards, checklist, step lists, tags) to PNGs.

    python3 gfx.py lessons/day02.json OUT_DIR

Every PNG is 1920x1080 with a transparent background, except bg.png.
Palette and fonts follow protrader_mobile.html (navy, blue #4F8CFF, green #2FBF9B, Inter).
"""
import json, sys, os
from playwright.sync_api import sync_playwright

FONT = "/usr/share/fonts/opentype/inter"
CSS = f"""
@font-face{{font-family:I;src:url(file://{FONT}/Inter-Regular.otf);font-weight:400}}
@font-face{{font-family:I;src:url(file://{FONT}/Inter-SemiBold.otf);font-weight:600}}
@font-face{{font-family:I;src:url(file://{FONT}/Inter-Bold.otf);font-weight:700}}
*{{margin:0;padding:0;box-sizing:border-box}}
body{{width:1920px;height:1080px;background:transparent;font-family:I,sans-serif;color:#EEF2F7;position:relative;overflow:hidden}}
.card{{background:rgba(19,27,43,.92);border:1px solid #28344A;border-radius:28px;box-shadow:0 20px 60px rgba(0,0,0,.45)}}
.g{{color:#7D8CA3}} .w{{color:#EEF2F7}}
.pill{{display:inline-flex;align-items:center;gap:10px;padding:10px 20px;border-radius:999px;background:#0D1320;border:1px solid #28344A;font-weight:600;font-size:22px;color:#A9B6C8}}
.dot{{width:10px;height:10px;border-radius:50%;background:#2FBF9B;box-shadow:0 0 12px #2FBF9B}}
"""
ICONS = {
 'signal': '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#2FBF9B" stroke-width="2.2" stroke-linecap="round"><path d="M2 8.5a15 15 0 0 1 20 0"/><path d="M5.5 12a10 10 0 0 1 13 0"/><path d="M9 15.5a5 5 0 0 1 6 0"/><circle cx="12" cy="19" r="1.3" fill="#2FBF9B"/></svg>',
 'doc': '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#F2B33D" stroke-width="2.2" stroke-linejoin="round"><path d="M6 2h9l4 4v16H6z"/><path d="M9 11h7M9 15h7M9 7h4" stroke-linecap="round"/></svg>',
 'tag': '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#4F8CFF" stroke-width="2.2" stroke-linejoin="round"><path d="M3 12V3h9l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5" fill="#4F8CFF"/></svg>',
 'gap': '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#F2B33D" stroke-width="2.2" stroke-linecap="round"><path d="M4 4v16M20 4v16"/><path d="M8 12h8M8 12l2.5-2.5M8 12l2.5 2.5M16 12l-2.5-2.5M16 12l-2.5 2.5"/></svg>',
}

def two_line(a, b): return f'<div class="g">{a}</div><div class="w">{b}</div>'

def build(L):
    n = len(L['checks'])
    out = {}
    out['bg'] = ('<div style="position:absolute;inset:0;background:radial-gradient(1200px 520px at 50% -120px,rgba(79,140,255,.30),rgba(79,140,255,0) 70%),linear-gradient(#0B1222,#070B14 60%)"></div>', False)
    day = f"DAY {L['day']} · {L.get('brand','PROTRADER WORKSPACE')}"
    def checklist(state, active=None):
        h = ''
        for i, c in enumerate(L['checks']):
            done = i < state; act = active == i
            box = ('<div style="width:48px;height:48px;border-radius:12px;background:#2FBF9B;display:flex;align-items:center;justify-content:center"><svg width="30" height="30" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#070B14" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>'
                   if done else '<div style="width:48px;height:48px;border-radius:12px;border:3px solid #28344A"></div>')
            bd = '#4F8CFF' if act else ('#2FBF9B' if done else '#28344A')
            h += (f'<div style="display:flex;align-items:center;gap:26px;padding:26px 30px;border-radius:20px;border:2px solid {bd};background:#0D1320;margin-top:18px">{box}'
                  f'<div style="font-size:24px;font-weight:600;color:#7D8CA3;width:40px">{i+1:02d}</div><div><div style="font-size:44px;font-weight:700;letter-spacing:.5px">{c["key"]}</div>'
                  f'<div style="font-size:26px;color:#A9B6C8;margin-top:4px">{c["desc"]}</div></div></div>')
        return f'<div class="card" style="position:absolute;left:80px;top:300px;width:960px;padding:40px 40px 48px"><div style="font-size:26px;font-weight:600;color:#7D8CA3;letter-spacing:3px">{L.get("checklist_title","BEFORE EVERY TRADE")}</div>{h}</div>'
    for s in range(n + 1):
        out[f'check_{s}_None'] = (checklist(s), True)
        if s < n: out[f'check_{s}_{s}'] = (checklist(s, s), True)
    out['intro_head'] = (f'<div style="position:absolute;left:80px;top:120px"><div class="pill"><span class="dot"></span>{day}</div><div style="font-size:72px;font-weight:700;margin-top:26px;line-height:1.05"><span class="g">{L["intro_head"][0]}</span> <span class="w">{L["intro_head"][1]}</span></div></div>', True)
    out['hook1'] = (f'<div style="position:absolute;left:80px;top:330px;width:1020px;font-size:110px;font-weight:700;line-height:1.04">{two_line(*L["hook1"])}</div><div class="pill" style="position:absolute;left:84px;top:700px"><span class="dot"></span>{day}</div>', True)
    out['hook2'] = (f'<div style="position:absolute;left:80px;top:330px;width:1020px;font-size:100px;font-weight:700;line-height:1.04">{two_line(*L["hook2"])}</div>', True)
    for i, c in enumerate(L['checks'], 1):
        dots = ''.join(f'<span style="display:inline-block;width:{28 if j==i-1 else 12}px;height:12px;border-radius:6px;margin-right:10px;background:{"#4F8CFF" if j==i-1 else "#28344A"}"></span>' for j in range(n))
        out[f'title{i}'] = (f'<div style="position:absolute;left:160px;top:330px;width:1050px"><div style="font-size:30px;font-weight:600;color:#4F8CFF;letter-spacing:3px">CHECK {i:02d}</div>'
            f'<div style="font-size:132px;font-weight:700;line-height:1.02;margin-top:18px">{two_line(*c["title"])}</div>'
            f'<div style="margin-top:44px;display:flex;align-items:center">{dots}<span style="font-size:30px;font-weight:600;margin-left:14px">{i} of {n}</span><span style="font-size:22px;color:#7D8CA3;margin-left:10px">checks</span></div></div>'
            f'<div class="card" style="position:absolute;left:1280px;top:380px;width:460px;height:320px;padding:40px"><div style="width:84px;height:84px;border-radius:20px;background:#1A2436;display:flex;align-items:center;justify-content:center">{ICONS[c.get("icon","signal")]}</div>'
            f'<div style="font-size:44px;font-weight:700;margin-top:40px">{c["side"][0]}</div><div style="font-size:28px;color:#A9B6C8;margin-top:6px">{c["side"][1]}</div></div>', True)
        out[f'sec{i}'] = (f'<div class="pill" style="position:absolute;left:60px;top:36px;font-size:22px"><span style="color:#4F8CFF">{i:02d}</span>{c["sec"]}</div>', True)
    out[f'sec{n+1}'] = (f'<div class="pill" style="position:absolute;left:60px;top:36px;font-size:22px"><span style="color:#4F8CFF">✓</span>{L.get("rule_sec","The rule")}</div>', True)
    def steps(lst, act):
        h = ''
        for i, t in enumerate(lst):
            on = i <= act; cur = i == act
            h += (f'<div style="margin-top:14px;padding:18px 22px;border-radius:16px;font-size:25px;font-weight:600;display:flex;gap:14px;align-items:center;'
                  f'background:{"#16233D" if cur else "#0D1320"};border:2px solid {"#4F8CFF" if cur else "#1B2536"};color:{"#EEF2F7" if on else "#7D8CA3"}">'
                  f'<span style="flex:none;width:12px;height:12px;border-radius:50%;background:{"#4F8CFF" if cur else ("#2FBF9B" if on else "#28344A")}"></span>{t}</div>')
        return f'<div style="position:absolute;left:1500px;top:600px;width:360px">{h}</div>'
    for i, c in enumerate(L['checks'], 1):
        for j in range(len(c['steps'])): out[f's{i}_{j}'] = (steps(c['steps'], j), True)
    for j in range(len(L['rule_steps'])): out[f's{n+1}_{j}'] = (steps(L['rule_steps'], j), True)
    for k, (t, col) in L['src_tags'].items():
        out[f'src_{k}'] = (f'<div class="pill" style="position:absolute;left:60px;top:1000px;font-size:20px;padding:8px 18px"><span class="dot" style="background:{col};box-shadow:0 0 10px {col}"></span>{t}</div>', True)
    ch = ''.join(f'<div style="display:flex;gap:22px;align-items:center;padding:18px 24px;border-radius:16px;background:#0D1320;border:1px solid #1B2536;margin-top:12px;font-size:28px;font-weight:600"><span style="color:#4F8CFF;width:80px">{t}</span>{x}</div>' for t, x in L['chapters'])
    out['close'] = (f'<div class="card" style="position:absolute;left:80px;top:110px;width:960px;padding:40px"><div style="font-size:26px;font-weight:600;color:#7D8CA3;letter-spacing:3px">DAY {L["day"]} · IN THIS LESSON</div>{ch}</div>'
        f'<div class="card" style="position:absolute;left:80px;top:640px;width:960px;padding:32px 40px"><div style="font-size:24px;font-weight:600;color:#7D8CA3;letter-spacing:3px">HOW THIS WAS RECORDED</div><div style="font-size:25px;color:#A9B6C8;margin-top:12px;line-height:1.45">{L["recorded"]}</div></div>'
        f'<div class="pill" style="position:absolute;left:80px;top:910px;font-size:26px;background:#16233D;border-color:#4F8CFF;color:#EEF2F7">▶ {L["next"]}</div>', True)
    out['name'] = (f'<div class="card" style="position:absolute;left:1180px;top:880px;padding:16px 26px;border-radius:18px"><div style="font-size:30px;font-weight:700">{L.get("presenter","Joel Audu")}</div><div style="font-size:20px;color:#A9B6C8">PROTrader Workspace</div></div>', True)
    for k, html in L.get('extra', {}).items(): out[k] = (html, True)
    return out

def main(spec, outdir):
    L = json.load(open(spec)); os.makedirs(outdir, exist_ok=True)
    assets = build(L)
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1920, 'height': 1080})
        for k, (h, tr) in assets.items():
            pg.set_content(f"<html><head><style>{CSS}</style></head><body>{h}</body></html>"); pg.wait_for_timeout(120)
            pg.screenshot(path=os.path.join(outdir, k + '.png'), omit_background=tr)
        b.close()
    # rounded masks and borders for the cards
    for n, w, h, r in [('L', 720, 960, 28), ('S', 360, 480, 20), ('C', 1410, 793, 24)]:
        os.system(f'convert -size {w}x{h} xc:black -fill white -draw "roundrectangle 0,0,{w-1},{h-1},{r},{r}" {outdir}/mask{n}.png')
        os.system(f'convert -size {w}x{h} xc:none -fill none -stroke "#4F8CFF" -strokewidth 3 -draw "roundrectangle 1,1,{w-2},{h-2},{r},{r}" {outdir}/border{n}.png')
        os.system(f'convert -size {w}x{h} xc:none -fill none -stroke "#28344A" -strokewidth 2 -draw "roundrectangle 1,1,{w-2},{h-2},{r},{r}" {outdir}/borderg{n}.png')
    print(len(assets), 'graphics in', outdir)

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
