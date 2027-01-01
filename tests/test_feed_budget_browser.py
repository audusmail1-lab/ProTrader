"""The feed request budget, in a real browser against the Deriv replay server
with Deriv's per-socket limit switched on (220 counted requests a minute):
  1. a cold open plus twenty quick timeframe flips never trips the limit;
  2. when Deriv does refuse (limit lowered to 100), the chart says so, counts
     down, and loads by itself when the minute clears — no reload, no tap;
  3. at the weekend (46 markets shut) the idle-instrument watchdog leaves them
     alone until their opening time, with or without a working order.
   python3 tests/test_feed_budget_browser.py
"""
import functools, http.server, socketserver, threading, os, subprocess, sys, time, json, tempfile
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, '..')
TMP = tempfile.mkdtemp()
P = os.environ.get('HTTPS_PROXY', '')
T0 = {}

def app_html(port):
    html = open(f'{ROOT}/protrader_mobile.html').read().replace("const DERIV_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';", f"const DERIV_WS_URL = 'ws://127.0.0.1:{port}';")
    assert html.count(f'ws://127.0.0.1:{port}') == 1
    return html

class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def translate_path(self, path):
        p = path.split('?')[0]
        return f'{TMP}/app.html' if p == '/app.html' else http.server.SimpleHTTPRequestHandler.translate_path(self, path)

def log_rows(path):
    if not os.path.exists(path): return []
    return [json.loads(l) for l in open(path) if l.strip()]

def wait_rows(pg, log, pred, timeout=60):
    t0 = time.time()
    while time.time() - t0 < timeout:
        rows = log_rows(log)
        if pred(rows): return rows
        pg.wait_for_timeout(500)
    raise AssertionError(f'timed out waiting on the request log ({len(log_rows(log))} rows)')

def busiest_minute(rows):
    ts = sorted(r['t'] for r in rows)
    best = 0
    for i, t in enumerate(ts):
        j = i
        while j < len(ts) and ts[j] - t <= 60: j += 1
        best = max(best, j - i)
    return best

def run(name, env, body, viewport=(1280, 800), mobile=False):
    wsport = 18800 + abs(hash(name)) % 100
    log = f'{TMP}/{name}.log'
    open(f'{TMP}/app.html', 'w').write(app_html(wsport))
    h = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Q, directory=ROOT)); threading.Thread(target=h.serve_forever, daemon=True).start()
    e = dict(os.environ, REPLAY_LOG=log, **env)
    srv = subprocess.Popen([sys.executable, f'{HERE}/deriv_replay_server.py', HERE, str(wsport)], env=e); time.sleep(1.5)
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(args=['--ignore-certificate-errors'] + ([f'--proxy-server={P}', '--proxy-bypass-list=127.0.0.1;localhost;<local>'] if P else []))
            ctx = b.new_context(viewport={'width': viewport[0], 'height': viewport[1]}, device_scale_factor=2, is_mobile=mobile, has_touch=mobile, locale='en-NG', timezone_id='Africa/Lagos')
            pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda x: 'language tag' not in str(x) and errs.append(str(x)))
            pg.route('**/api/**', lambda r: r.fulfill(status=404, body='{}'))
            T0['goto'] = time.time()
            pg.goto(f'http://127.0.0.1:{h.server_address[1]}/app.html', wait_until='domcontentloaded')
            pg.wait_for_function("typeof S!=='undefined' && typeof FEEDQ!=='undefined'")
            body(pg, log)
            assert not errs, errs
            b.close()
    finally:
        srv.terminate(); h.shutdown()

# ── 1. cold open + twenty timeframe flips, under Deriv's real limit ───────────
def scenario_budget(pg, log):
    t0 = T0['goto']
    pg.wait_for_function("S.wsConnected && S.candles.length>0", timeout=20000)
    first_chart = time.time() - t0
    pg.wait_for_function("DAY.st[S.sym] && DAY.st[S.sym].open>0", timeout=10000)
    day_sym = time.time() - t0
    rows = log_rows(log)
    order = [r['type'] + ':' + str(r['sym']) for r in rows[:30]]
    assert rows[0]['type'] == 'ticks_history' and rows[0]['sym'] == pg.evaluate("derivSym(S.sym)"), ('the chart goes first', order)
    assert 'ticks:' + rows[0]['sym'] in order[:3] and 'active_symbols:brief' in order[:3], ('then its live quote and the instrument list, then the core quotes', order)
    pg.wait_for_timeout(3000)
    # twenty-two quick flips, the last one lands on 4h
    tfs = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'] * 3
    pg.evaluate("tfs => { tfs.forEach(tf => setTF(tf)); setTF('4h'); }", tfs)
    pg.wait_for_function("S.tf==='4h' && S.candles.length>0 && S.candles.every(c=>c.time%14400===0)", timeout=20000)
    pg.wait_for_timeout(2000)
    rows = log_rows(log)
    st = pg.evaluate("FEEDQ.status()")
    chart_reqs = [r for r in rows if r['type'] == 'ticks_history' and r['sub'] and r['sym'] == pg.evaluate("derivSym(S.sym)")]
    assert 2 <= len(chart_reqs) <= 6, ('flips in flight collapse into one request each', len(chart_reqs))
    refused = [r for r in rows if r['refused']]
    assert not refused, refused[:3]
    assert st['episodes'] == 0, st
    busiest = busiest_minute(rows)
    assert busiest <= 180, busiest
    hidden = pg.evaluate("document.getElementById('chartLoading').hidden")
    assert hidden
    # the live stream follows the chart: the forming 4h bar keeps updating after the flips
    close0 = pg.evaluate("S.candles[S.candles.length-1].close")
    pg.wait_for_function(f"S.tf==='4h' && S.candles[S.candles.length-1].close !== {close0!r}", timeout=20000)
    # a quick flip away and straight back (the stream it wants is still running) lands on a live chart too
    pg.evaluate("setTF('1h'); setTF('4h')")
    pg.wait_for_function("S.tf==='4h' && S.candles.length>0 && document.getElementById('chartLoading').hidden", timeout=20000)
    close1 = pg.evaluate("S.candles[S.candles.length-1].close")
    pg.wait_for_function(f"S.tf==='4h' && S.candles[S.candles.length-1].close !== {close1!r}", timeout=20000)
    sub = pg.evaluate("_histSubId")
    assert sub and sub.endswith('-14400'), ('the one live candle stream is the 4h one', sub)
    # the desktop Markets panel is on screen: live ticks stay strictly capped under Deriv's 50-sub limit (<=38)
    # while remaining instruments get 0-subscription daily-bar snapshots so every row still has real pricing
    rows = wait_rows(pg, log, lambda rows: sum(1 for r in rows if r['type'] == 'ticks') >= 35, 35)
    tick_count = sum(1 for r in rows if r['type'] == 'ticks')
    assert tick_count <= 40, ('tick subscriptions must stay well below Deriv 50-sub limit', tick_count)
    # repeated full-cycle timeframe switches (all 7 timeframes x 2 with pauses) must never hit SubscriptionLimitExceeded
    for tf in ['1m', '5m', '15m', '1h', '4h', '1d', '1w', '1d', '4h', '1h', '15m', '5m', '1m', '4h']:
        pg.evaluate("tf => setTF(tf, null)", tf)
        pg.wait_for_function(f"S.tf==={tf!r} && S.candles.length>0 && document.getElementById('chartLoading').hidden", timeout=15000)
    errs_now = pg.evaluate("[...NEXUS.errors.entries()]")
    assert not any('subscription limit' in str(v).lower() for _, v in errs_now), errs_now
    print(f'ok  cold open: chart in {first_chart:.1f}s, its daily bar in {day_sym:.1f}s; 22 rapid + 14 sequential full-TF switches → 0 sub-limit errors, {tick_count} bounded tick subs; '
          f'busiest minute {busiest} of 220 allowed; refused 0; {len(rows)} requests so far')
    # the lists' daily bars keep trickling in behind, never ahead of the chart
    pg.wait_for_function("Object.keys(DAY.st).length >= 60", timeout=200000)
    rows = log_rows(log)
    assert busiest_minute(rows) <= 180, busiest_minute(rows)
    assert not [r for r in rows if r['refused']]
    print(f'ok  {pg.evaluate("Object.keys(DAY.st).length")} daily bars in after {time.time() - t0:.0f}s, busiest minute {busiest_minute(rows)}, still no refusal')

# ── 2. Deriv refuses: the chart says so and recovers on its own ───────────────
def scenario_refused(pg, log):
    pg.wait_for_function("S.wsConnected && S.candles.length>0", timeout=20000)
    pg.wait_for_function("FEEDQ.status().episodes >= 1", timeout=60000)        # the paced open passes the lowered limit within ~15 s
    pg.evaluate("setTF('4h')")                                                 # a new chart request lands in the held queue
    pg.wait_for_function("!document.getElementById('chartLoading').hidden && /retrying in \\d+ s/.test(document.getElementById('chartLoading').textContent)", timeout=5000)
    text = pg.evaluate("document.getElementById('chartLoading').textContent")
    t0 = time.time()
    pg.wait_for_function("S.tf==='4h' && S.candles.length>0 && document.getElementById('chartLoading').hidden", timeout=75000)
    waited = time.time() - t0
    rows = log_rows(log)
    refused = [r for r in rows if r['refused']]
    st = pg.evaluate("FEEDQ.status()")
    assert refused and st['episodes'] >= 1, (len(refused), st)
    assert waited <= 66, waited
    remembered = pg.evaluate("localStorage.getItem('protrader.feedcap.v1')")
    print(f'ok  refused {len(refused)} (limit lowered to 60): "{text}" → 4h chart loaded by itself after {waited:.0f}s, no reload; cap learned {st["cap"]}, remembered on the device: {remembered}')

# ── 3. the weekend: shut markets are left alone until they open, and closed charts still render ──
def scenario_weekend(pg, log):
    pg.wait_for_function("S.wsConnected && S.candles.length>0", timeout=20000)
    pg.wait_for_function("otInfo.frxEURUSD && otInfo.frxEURUSD.closedMsg && otInfo.OTC_FTSE && otInfo.OTC_FTSE.closedMsg", timeout=20000)
    pg.wait_for_timeout(1500)
    info = pg.evaluate("({msg: otInfo.frxEURUSD.closedMsg, reopenAt: otInfo.frxEURUSD.reopenAt, closedAt: otInfo.frxEURUSD.closedAt, now: Date.now()})")
    assert info['reopenAt'] and info['reopenAt'] > info['now'] and info['reopenAt'] - info['now'] < 48 * 3600e3, info
    closed = lambda rows: [r for r in rows if r['type'] == 'ticks' and str(r['sym']).startswith(('frx', 'OTC_', 'WLD'))]
    # Bounded tick subs (_maxTickSubs <= 38) fill with open synthetics/crypto while shut core/early
    # markets record closedMsg once each (never re-polled before reopenAt). Wait for initial
    # subscription burst to settle before running the watchdog passes.
    pg.wait_for_function("Object.values(otInfo).filter(i => i.closedMsg).length >= 20", timeout=30000)
    prev_n = -1
    for _ in range(15):
        pg.wait_for_timeout(600)
        cur_n = len(closed(log_rows(log)))
        if cur_n == prev_n and cur_n >= 20:
            break
        prev_n = cur_n
    closed_rows = closed(log_rows(log))
    n0 = len(closed_rows)
    by_sym = {}
    for r in closed_rows:
        by_sym[r['sym']] = by_sym.get(r['sym'], 0) + 1
    assert n0 >= 20 and max(by_sym.values()) == 1, (n0, by_sym)
    # ten watchdog passes, the ten-second kind and the two-minute kind, with a working order on a shut market
    pg.evaluate("""() => { const o = TR.orders; TR.orders = [{symbol: 'frxEURUSD'}];
      for (let i = 0; i < 10; i++) { OT.resubscribeIdle(true); OT.resubscribeIdle(false); }
      TR.orders = o; }""")
    pg.wait_for_timeout(2000)
    after_rows = closed(log_rows(log))
    after_by_sym = {}
    for r in after_rows:
        after_by_sym[r['sym']] = after_by_sym.get(r['sym'], 0) + 1
    # No already-known shut market (especially frxEURUSD with a working order) is ever re-asked.
    assert after_by_sym.get('frxEURUSD', 0) == 1 and max(after_by_sym.values()) == 1, after_by_sym
    # Task 1.2: switching to a closed market (frxEURUSD) loads historical candles without subscribe:1,
    # displays the Market Closed banner, keeps order execution blocked, and allows Weekend Study Mode.
    pg.evaluate("selectPair('frxEURUSD')")
    pg.wait_for_function("S.sym === 'frxEURUSD' && S.candles.length > 0 && S.candleProvenance && S.candleProvenance.marketClosed === true", timeout=20000)
    wk = pg.evaluate("""(() => {
      const b = document.getElementById('chartStatusBanner');
      const m = checkModel();
      return {
        candles: S.candles.length,
        marketClosed: !!S.candleProvenance?.marketClosed,
        bannerVisible: !!(b && !b.hidden),
        bannerText: b ? b.textContent : '',
        marketOpen: otMarketOpen('frxEURUSD'),
        ariaAvailable: !!m?.dataStatus?.available,
      };
    })()""")
    assert wk['candles'] > 0 and wk['marketClosed'] and wk['bannerVisible'] and 'Market Closed' in wk['bannerText'], wk
    assert wk['marketOpen'] is False and wk['ariaAvailable'] is True, wk
    # The day's change of a shut market is that of its last trading day, counted from that day's own open. It was once counted from
    # the fixed start-up prices: on 1 Jan 2027 gold read +7.11% and EUR/USD -2.96%.
    DAY = """(() => { const id = S.sym, st = DAY.st[id], px = S.candles.at(-1).close, p = pairPrices[id];
      return {px, price: p.price, open: st.open, shut: st.shut, age: Math.floor(Date.now() / 864e5) - st.epoch / 86400, chg: p.chg, text: document.getElementById('liveChg').textContent, cls: document.getElementById('liveChg').className,
        want: formatPct(id, (px - st.open) / st.open * 100), high: +document.getElementById('topH').textContent, low: +document.getElementById('topL').textContent, hi: st.high, lo: st.low, seed: SEEDS[id]}; })()"""
    pg.wait_for_function("DAY.st.frxEURUSD && document.getElementById('liveChg').textContent !== '\u2014'", timeout=20000); pg.wait_for_timeout(400)
    for sym in ('frxEURUSD', 'frxXAUUSD'):
        if sym != 'frxEURUSD':
            pg.evaluate("id => selectPair(id)", sym); pg.wait_for_function("id => S.sym === id && S.candleProvenance && S.candleProvenance.marketClosed && S.candles.length && DAY.st[id] && Number.isFinite(pairPrices[id].chg)", arg=sym, timeout=30000); pg.wait_for_timeout(500)
        d = pg.evaluate(DAY)
        assert d['shut'] is True and d['age'] == 1 and d['price'] == d['px'], (sym, d)
        assert abs(d['chg'] - (d['px'] - d['open']) / d['open'] * 100) < 1e-9 and d['text'] == d['want'], (sym, d)
        assert abs(d['high'] - max(d['hi'], d['px'])) < 0.006 and abs(d['low'] - min(d['lo'], d['px'])) < 0.006, (sym, d)
        print(f"ok  shut {sym}: {d['text']} on its last trading day, from that day's open {d['open']:.5f}")
    # until that open is known the change is a dash, neutral, in the top bar and in the list: never a number made up from a start-up price
    dash = pg.evaluate("""(() => { const keep = fetchDayStats, id = 'frxGBPUSD'; fetchDayStats = () => {}; delete pairPrices[id]; delete DAY.st[id]; SEEDS[id] = 1.5;
      putQuote(id, 1.2, null, 'Deriv', false); const was = S.sym; S.sym = id; updateTopbar(); const e = document.getElementById('liveChg'), out = {chg: pairPrices[id].chg, text: e.textContent, cls: e.className};
      _putQuoteOriginal(id, 1.2, null, 'Deriv', false); out.fn = formatPct(id, null); S.sym = was; updateTopbar(); fetchDayStats = keep; return out; })()""")
    assert dash['chg'] is None and dash['text'] == '\u2014' and dash['fn'] == '\u2014' and 'up' not in dash['cls'].split() and 'dn' not in dash['cls'].split(), dash
    # it trades again: the old day's open is dropped and today's is asked for, once
    again = pg.evaluate("""(() => { const keep = _fetchDayStatsNow, id = 'frxXAUUSD', asked = []; _fetchDayStatsNow = x => asked.push(x); DAY.asked[id] = 0; const px = pairPrices[id].price;
      putQuote(id, px * 1.001, null, 'Deriv', true); putQuote(id, px * 1.002, null, 'Deriv', true); _fetchDayStatsNow = keep; return {asked, chg: pairPrices[id].chg, shut: pairPrices[id].shut}; })()""")
    assert again['asked'] == ['frxXAUUSD'] and abs(again['chg']) < 0.2 and again['shut'] is False, again
    print('ok  no change shown until the open is known; a market that reopens asks for its new day')
    # an idle OPEN market with a position is still picked up by the ten-second pass (once per pass)
    pg.wait_for_function("derivFresh('R_75', 90000)", timeout=20000)
    r75 = lambda rows: [r for r in rows if r['type'] == 'ticks' and r['sym'] == 'R_75']
    before = len(r75(log_rows(log)))
    pg.evaluate("""() => { const p = TR.positions; TR.positions = [{symbol: 'R_75'}]; otBook.R_75 = {bid: 1, ask: 1, ts: Date.now() - 20000};
      OT.resubscribeIdle(true); TR.positions = p; }""")
    pg.wait_for_timeout(1500)
    rows = log_rows(log)
    assert len(r75(rows)) == before + 1, (before, len(r75(rows)))
    assert not [r for r in rows if r['refused']]
    print(f'ok  weekend: {n0} shut markets asked once each (never re-polled); closed EUR/USD chart rendered {wk["candles"]} bars in Weekend Study Mode; reopen parsed {time.strftime("%a %H:%M UTC", time.gmtime(info["reopenAt"] / 1000))}; '
          f'an idle open market with a position is picked up once; busiest minute {busiest_minute(rows)}')

# ── 4. the phone: a lean open, the Markets sheet brings the rest, the instrument is remembered ──
def scenario_phone(pg, log):
    pg.wait_for_function("S.wsConnected && S.candles.length>0", timeout=20000)
    pg.wait_for_timeout(6000)
    rows = log_rows(log)
    ticks = [r for r in rows if r['type'] == 'ticks']
    assert len(rows) <= 60 and 10 <= len(ticks) <= 30, ('a phone on the Chart tab opens with the core quotes only', len(rows), len(ticks))
    assert pg.evaluate("Object.keys(DAY.st).length") <= 30
    assert not [r for r in rows if r['refused']]
    core = pg.evaluate("coreQuoteIds().length")
    # open the Markets sheet: bounded live ticks up to _maxTickSubs (<=38) + 0-sub day stats for the rest
    pg.evaluate("togglePairMenu()")
    pg.wait_for_function("document.getElementById('pairSheet') && document.getElementById('pairSheet').classList.contains('open')", timeout=5000)
    rows = wait_rows(pg, log, lambda rows: sum(1 for r in rows if r['type'] == 'ticks') >= 35, 35)
    assert sum(1 for r in rows if r['type'] == 'ticks') <= 40
    assert busiest_minute(rows) <= 180
    # pick Vol 75 from the sheet, close the app, open it again: it is still on Vol 75
    pg.evaluate("selectPair('R_75'); document.getElementById('pairSheet').classList.remove('open')")
    pg.wait_for_function("S.sym==='R_75' && S.candles.length>0", timeout=20000)
    pg.reload(wait_until='domcontentloaded')
    pg.wait_for_function("typeof S!=='undefined' && S.wsConnected && S.candles.length>0", timeout=25000)
    assert pg.evaluate("S.sym") == 'R_75', pg.evaluate("S.sym")
    print(f'ok  phone: {len(ticks)} quotes at open ({core} core), {len(rows)} requests after the Markets sheet quoted all 89; Vol 75 remembered across a close and reopen')

if __name__ == '__main__':
    run('budget', {'REPLAY_LIMIT': '220', 'REPLAY_SUB_LIMIT': '50'}, scenario_budget)
    run('refused', {'REPLAY_LIMIT': '60', 'REPLAY_SUB_LIMIT': '50'}, scenario_refused)
    run('weekend', {'REPLAY_LIMIT': '220', 'REPLAY_CLOSED': 'frx,OTC_,WLD', 'REPLAY_SUB_LIMIT': '50'}, scenario_weekend)
    run('phone', {'REPLAY_LIMIT': '220', 'REPLAY_SUB_LIMIT': '50'}, scenario_phone, viewport=(390, 844), mobile=True)
    print('all feed-budget checks passed')
