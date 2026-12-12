"""Record the live ProTrader app at 1920x1080 with a visible cursor, and log when each beat happens.

    python3 record.py PLAN.json APP_DIR OUT_DIR

APP_DIR is a checkout of current main (git worktree add). The app talks to Deriv's public
price feed directly (api.derivws.com must be allowed); its own /api calls are answered 404 so
no account, broker or order endpoint is ever reached. The plan never clicks Buy or Sell:
those are only hovered. Writes OUT_DIR/vid/*.webm and OUT_DIR/marks.json (seconds from the
start of the video, plus element boxes in full-frame pixels).

PLAN.json: {"pair": "cryBTCUSD", "steps": [
   {"do": "wait", "ms": 3000, "mark": "overview"},
   {"do": "click", "sel": ".rtab:has-text(\\"Trade\\")", "mark": "trade_click", "after": 2500},
   {"do": "hover", "sel": ".ot-q.ask", "mark": "ask", "after": 3500},
   {"do": "drag", "from": [1100, 500], "to": [800, 500], "mark": "scroll"},
   {"do": "key", "key": "Escape"} ]}
"""
import os, sys, json, glob, shutil, time, threading, socketserver, functools, http.server
from playwright.sync_api import sync_playwright

FORBIDDEN = ('#otSideBuy', '#otSideSell', 'otSubmit', 'Place', 'Confirm')

def main(plan_path, app, outdir):
    plan = json.load(open(plan_path))
    cur = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cursor.js')).read()
    class Q(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    h = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Q, directory=app))
    threading.Thread(target=h.serve_forever, daemon=True).start()
    vid = os.path.join(outdir, 'vid'); shutil.rmtree(vid, ignore_errors=True); M = {}
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1920, 'height': 1080}, locale='en-GB',
                            record_video_dir=vid, record_video_size={'width': 1920, 'height': 1080})
        pg = ctx.new_page(); t0 = time.time()
        pg.route('**/api/**', lambda r: r.fulfill(status=404, body='{}'))
        pg.goto(f'http://127.0.0.1:{h.server_address[1]}/protrader_mobile.html', wait_until='domcontentloaded')
        pg.wait_for_function("S.wsConnected && S.candles.length>0", timeout=30000)
        pg.evaluate(f"selectPair('{plan.get('pair', 'cryBTCUSD')}')")
        pg.wait_for_function("document.getElementById('wsBadge').textContent==='LIVE'", timeout=30000)
        pg.wait_for_timeout(2500); pg.evaluate(cur); pg.mouse.move(960, 500)
        mark = lambda k: M.__setitem__(k, round(time.time() - t0, 2))
        go = lambda x, y, d=1.0: pg.mouse.move(x, y, steps=max(8, int(d * 30)))
        for s in plan['steps']:
            do = s['do']
            if do == 'wait':
                if 'mark' in s: mark(s['mark'])
                pg.wait_for_timeout(s['ms'])
            elif do in ('hover', 'click'):
                if do == 'click' and any(f in s['sel'] for f in FORBIDDEN):
                    sys.exit(f"refusing to click {s['sel']}: order buttons are hover-only")
                r = pg.locator(s['sel']).first.bounding_box(); M[s.get('mark', s['sel']) + '_box'] = r
                # hover at the corner so the cursor never covers the label or the price
                x, y = (r['x'] + r['width'] / 2, r['y'] + r['height'] / 2) if do == 'click' else (r['x'] + r['width'] - 4, r['y'] + r['height'] + 6)
                go(x, y); mark(s.get('mark', s['sel']))
                if do == 'click': pg.mouse.down(); pg.mouse.up()
                pg.wait_for_timeout(s.get('after', 3000))
            elif do == 'drag':
                go(*s['from']); mark(s.get('mark', 'drag')); pg.mouse.down()
                go(*s['to'], s.get('secs', 2.0)); pg.mouse.up(); pg.wait_for_timeout(s.get('after', 1000))
            elif do == 'key':
                pg.keyboard.press(s['key']); pg.wait_for_timeout(s.get('after', 800))
        mark('end'); M['badge_end'] = pg.evaluate("document.getElementById('wsBadge').textContent")
        ctx.close(); b.close()
    M['file'] = glob.glob(vid + '/*.webm')[0]
    json.dump(M, open(os.path.join(outdir, 'marks.json'), 'w'), indent=1); print(M)

if __name__ == '__main__':
    main(*sys.argv[1:4])
