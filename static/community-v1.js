/* PROTrader Chart-Native Community & Integrated Feature Feedback — v1
   Strictly decoupled from trading execution: read-only chart inspection & sanitized
   Lightweight Charts takeScreenshot() capture, graceful degradation if unavailable. */
(function () {
  'use strict';

  const API = '/api/community';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    booted: false,
    unavailable: false,
    me: null,           // { signed_in, profile, unread_notifications, mod_counts, disclaimer }
    rules: null,
    hubOpen: false,
    activeTab: 'popular',
    featureStatus: '',
    featureSort: 'top',
    searchQ: '',
    feedItems: [],
    feedLoading: false,
    detailPost: null,
    profileView: null,
    staffSubtab: 'reports',
    modQueue: null,
    buildersDash: null,
    buildersSort: 'weighted',
    metrics: null,
    composerOpen: false,
    composerMode: 'idea', // idea | mind | feature
    composerSnap: null,   // { dataUrl, width, height, symbol, timeframe, theme, drawings_count, indicators, chart_timestamp, chart_price, stripped_order_labels, stripped_account_info }
    composerSimilar: [],
    composerPrecheck: null,
    pendingAfterRules: null,
    _simTimer: 0,
    _preTimer: 0,
  };

  function toast(msg, ms) {
    if (typeof window.showToast === 'function') {
      try { window.showToast(msg, ms || 4200); return; } catch (_) {}
    }
    console.info('[Community]', msg);
  }

  function relTime(ts) {
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(ts || 0));
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
    return new Date(Number(ts || 0) * 1000).toLocaleDateString();
  }

  function statusLabel(s) {
    return String(s || 'new').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  async function apiFetch(path, opts) {
    const init = Object.assign({ credentials: 'same-origin', headers: {} }, opts || {});
    if (init.body && typeof init.body === 'object' && !(init.body instanceof FormData)) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(init.body);
    }
    const res = await fetch(API + path, init);
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) {
      const err = new Error((data && (data.detail?.message || (typeof data.detail === 'string' ? data.detail : null))) || `Request failed (${res.status})`);
      err.status = res.status;
      err.detail = data && data.detail;
      throw err;
    }
    return data;
  }

  // ── Chart Context & Privacy-Stripped Snapshot Capture ──────────────────────

  function getActiveChartContext() {
    const sym = (typeof S !== 'undefined' && S.symLabel) ? S.symLabel : ((typeof S !== 'undefined' && S.sym) ? S.sym : 'EUR/USD');
    const symCode = (typeof S !== 'undefined' && S.sym) ? S.sym : sym;
    const tf = (typeof S !== 'undefined' && S.tf) ? S.tf : '15m';
    const theme = document.documentElement.getAttribute('data-theme') || 'dark';
    const drawings = (typeof DT !== 'undefined' && typeof DT.drawings === 'function') ? (DT.drawings() || []) : [];
    const armedTool = (typeof DT !== 'undefined' && DT.state && DT.state.armed) ? DT.state.armed : 'none';
    const inds = [];
    ['ema', 'bb', 'vol', 'rsi', 'pat'].forEach(k => {
      const el = document.getElementById('ind-' + k);
      if (el && el.classList.contains('active')) inds.push(k.toUpperCase());
    });
    let chartTs = Math.floor(Date.now() / 1000);
    let chartPrice = null;
    if (typeof S !== 'undefined' && Array.isArray(S.candles) && S.candles.length) {
      const last = S.candles[S.candles.length - 1];
      if (last && Number.isFinite(Number(last.time))) chartTs = Number(last.time);
      if (last && Number.isFinite(Number(last.close))) chartPrice = Number(last.close);
    }
    const layout = (document.getElementById('mcGrid') && document.getElementById('mcGrid').getAttribute('data-layout')) || '1';
    const activePanel = (typeof WS !== 'undefined' && WS.st && WS.st.rTab) ? WS.st.rTab : 'chart';
    return {
      symbol: sym,
      symbol_code: symCode,
      timeframe: tf,
      theme,
      drawings_count: drawings.length,
      indicators: inds,
      chart_timestamp: chartTs,
      chart_price: chartPrice,
      context_snapshot: {
        page: 'chart_workspace',
        panel: activePanel,
        tool: armedTool,
        symbol: sym,
        timeframe: tf,
        layout,
        theme,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
      },
    };
  }

  function nextFrame() {
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function collectWorkspaceState(ctx, mcData) {
    const drawingsBySym = {};
    let totalDrawings = 0;
    try {
      if (typeof DT !== 'undefined') {
        const primaryList = typeof DT.drawings === 'function' ? (DT.drawings() || []) : [];
        if (primaryList.length) {
          drawingsBySym[ctx.symbol_code] = JSON.parse(JSON.stringify(primaryList));
          totalDrawings += primaryList.length;
        }
        if (DT.state && DT.state.bySym && mcData && Array.isArray(mcData.panes)) {
          for (const p of mcData.panes) {
            if (!p.sym || drawingsBySym[p.sym]) continue;
            const list = DT.state.bySym[p.sym] || [];
            if (list.length) {
              drawingsBySym[p.sym] = JSON.parse(JSON.stringify(list));
              totalDrawings += list.length;
            }
          }
        }
      }
    } catch (_) {}

    let patterns = [];
    try {
      if (typeof PATTERNS_V1 !== 'undefined' && typeof PATTERNS_V1.getPatterns === 'function') {
        patterns = PATTERNS_V1.getPatterns()
          .filter(p => !p.dismissed)
          .map(p => ({
            id: p.id, type: p.type, name: p.name, dir: p.dir, status: p.status,
            entry: p.entry, target: p.target, stop: p.stop, rr: p.rr,
            hidden: !!p.hidden, locked: !!p.locked, userEdited: !!p.userEdited,
            customColor: p.customColor || null, showZones: p.showZones !== false,
            points: (p.points || []).map(pt => ({ role: pt.role, time: pt.time, price: pt.price })),
          }));
      }
    } catch (_) {}

    let visibleRange = null;
    try {
      if (typeof CH !== 'undefined' && CH.chart && CH.chart.timeScale) {
        visibleRange = CH.chart.timeScale().getVisibleLogicalRange();
      }
    } catch (_) {}

    const panes = [{ idx: 0, sym: ctx.symbol_code, symLabel: ctx.symbol, tf: ctx.timeframe, primary: true }].concat(
      (mcData && Array.isArray(mcData.panes) ? mcData.panes : []).map(p => ({
        idx: p.idx, sym: p.sym, symLabel: p.symLabel, tf: p.tf, primary: false,
      }))
    );

    const livePriceText = (document.getElementById('livePrice')?.textContent || '').trim();
    const liveChgText = (document.getElementById('liveChg')?.textContent || '').trim();
    const sessionText = (document.getElementById('topSession')?.textContent || '').trim();
    const ariaHeadline = (document.querySelector('#aria-panel .chk-verdict, #aria-panel h3, #aria-panel .chk-title')?.textContent || '').trim().slice(0, 64);
    const ariaScore = (document.querySelector('#aria-panel .chk-score-value')?.textContent || '').trim().slice(0, 16);

    const markupsCount = totalDrawings + patterns.filter(p => !p.hidden).length;
    return {
      version: 1,
      captured_at: Math.floor(Date.now() / 1000),
      theme: ctx.theme,
      symbol: ctx.symbol_code,
      sym_label: ctx.symbol,
      timeframe: ctx.timeframe,
      layout: (mcData && mcData.layout) || ctx.context_snapshot.layout || '1',
      sync: (mcData && mcData.sync) || {},
      panes,
      indicators: (typeof S !== 'undefined' && S.ind) ? Object.assign({}, S.ind, { patterns: !!S.showPatterns }) : {},
      drawings_by_sym: drawingsBySym,
      drawings_count: totalDrawings,
      patterns,
      markups_count: markupsCount,
      visible_range: visibleRange,
      analysis_summary: {
        price: livePriceText,
        change: liveChgText,
        session: sessionText,
        aria_headline: ariaHeadline,
        aria_score: ariaScore,
      },
    };
  }

  function encodeCanvasUnderLimit(canvas) {
    const MAX_B64 = 2050000;
    for (const q of [0.92, 0.84, 0.74]) {
      try {
        const u = canvas.toDataURL('image/webp', q);
        if (u && u.startsWith('data:image/webp') && u.length <= MAX_B64) return u;
      } catch (_) {}
    }
    try {
      const p = canvas.toDataURL('image/png');
      if (p && p.length <= MAX_B64) return p;
    } catch (_) {}
    return canvas.toDataURL('image/jpeg', 0.88);
  }

  /**
   * Full-Workspace & Markup Snapshot Capture + Privacy Stripper:
   * - Captures the ENTIRE real PROTrader workspace (<div class="app">): top market bar,
   *   left rail, chart toolbar, OHLC legend, candlestick canvas + ALL S/R zones, Sweeps,
   *   indicators, DT drawings, PATTERNS_V1 overlays, multi-chart split panes, right-hand
   *   Analysis/Sentinel/Oracle/Journal/Trade panel (preserving scroll), and bottom strip.
   * - Never wipes chart analysis/pattern markups (only strips order/position lines and
   *   masks account balance/equity on the clone when stripOrders is enabled).
   * - Also serializes the complete restorable `workspace_state` JSON.
   */
  /* What never leaves the trader's screen in a shared picture. Order labels and trade panels are taken out, and
     whatever money amount is left anywhere (a card added next year) is masked by its shape, not by its name. */
  const PRIVATE_NODES = '#pwGo,.ws-trade-label,.ws-trade-editor,.ot-level-pill,.lvl-pill,.qx-bar,.prop-hud,#propHudBar,#dxBar,.dx-pop,.m-dock-sum';
  const PRIVATE_PANES = '#positionsPane,#ordersPane,#journalPane,#learningJournalPane,#tradePane,#portfolioPane';
  const MONEY = /(?:[-+−–]\s?)?\$\s?\d[\d,]*(?:\.\d+)?|(?:[-+−–]\s?)?\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP|NGN)\b/g;
  function maskMoney(root) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), hits = [];
    while (walk.nextNode()) { MONEY.lastIndex = 0; if (MONEY.test(walk.currentNode.nodeValue || '')) hits.push(walk.currentNode); }
    hits.forEach(t => { t.nodeValue = t.nodeValue.replace(MONEY, '••••'); });
  }
  async function captureChartSnapshot(options) {
    const stripOrders = options && options.stripOrders !== undefined ? !!options.stripOrders : true;
    const fullWorkspace = options && options.fullWorkspace !== undefined ? !!options.fullWorkspace : true;
    const ctx = getActiveChartContext();
    let restored = false;
    let savedMarkers = null;

    const restoreLevels = () => {
      if (restored) return;
      restored = true;
      try {
        if (typeof CH !== 'undefined' && CH.ready) {
          CH._levelSig = '';
          if (typeof CH.refreshLevels === 'function') CH.refreshLevels();
          else if (savedMarkers && CH.markers && typeof CH.markers.setMarkers === 'function') {
            CH.markers.setMarkers(savedMarkers);
          }
        }
      } catch (_) {}
    };

    const mcData = (fullWorkspace && typeof MULTICHART !== 'undefined' && typeof MULTICHART.screenshotPanes === 'function')
      ? MULTICHART.screenshotPanes()
      : { layout: '1', sync: {}, gridRect: null, panes: [] };
    const wsState = collectWorkspaceState(ctx, mcData);

    // Strip ONLY order/position trade lines & BUY/SELL order arrows — preserve ALL pattern/S&R/Sweep/drawing markups!
    if (stripOrders) {
      try {
        if (typeof CH !== 'undefined' && CH.ready) {
          if (typeof CH.clearLines === 'function') CH.clearLines();
          if (CH.markers && typeof CH.markers.markers === 'function' && typeof CH.markers.setMarkers === 'function') {
            savedMarkers = CH.markers.markers() || [];
            const analysisOnly = savedMarkers.filter(m => !/^(BUY|SELL)\s+\d/i.test(String(m && m.text || '')));
            if (analysisOnly.length !== savedMarkers.length) CH.markers.setMarkers(analysisOnly);
          }
          await nextFrame();
        }
      } catch (_) {}
    }

    // 1. Primary path: Pixel-exact full-workspace DOM + Canvas capture via modernScreenshot
    const appEl = document.querySelector('.app');
    const msLib = (typeof window !== 'undefined') ? window.modernScreenshot : null;
    if (fullWorkspace && appEl && msLib && typeof msLib.domToCanvas === 'function') {
      const taggedScrolls = [];
      try {
        const appRect = appEl.getBoundingClientRect();
        if (appRect.width > 120 && appRect.height > 120) {
          // Record exact scroll offsets so scrolled side/bottom panels capture exactly what is visible
          appEl.querySelectorAll('*').forEach(el => {
            if (el.scrollTop > 0 || el.scrollLeft > 0) {
              el.setAttribute('data-cm-sy', String(Math.round(el.scrollTop)));
              el.setAttribute('data-cm-sx', String(Math.round(el.scrollLeft)));
              taggedScrolls.push(el);
            }
          });
          const dpr = Math.min(2, window.devicePixelRatio || 1.5);
          const scale = Math.min(dpr, 1920 / Math.max(1, appRect.width));
          const isLight = ctx.theme === 'light' || ctx.theme === 'forest';
          const bgCol = getComputedStyle(document.body).backgroundColor || (isLight ? '#F8FAFC' : '#070B14');

          const captured = await msLib.domToCanvas(appEl, {
            scale,
            backgroundColor: bgCol,
            features: { removeControlCharacter: true },
            filter: node => {
              if (!node || node.nodeType !== 1) return true;
              const id = node.id || '';
              if (id === 'cmOverlay' || id === 'evx' || id === 'pwaInstallBtn' || id === 'installAppBtn' || id === 'installBtn') return false;
              const cls = node.classList;
              if (cls && (cls.contains('cm-modal') || cls.contains('cm-toast') || cls.contains('cm-pub-menu') || cls.contains('toast') || cls.contains('pwa-install-pill') || cls.contains('install-app-btn'))) return false;
              if (stripOrders && node.matches && node.matches(PRIVATE_NODES)) return false;
              // Closed panels and rows below the fold are not in the picture: copying them took most of the time.
              if (!node.ownerSVGElement && !/^(OPTION|OPTGROUP|BR|WBR|SOURCE|STYLE)$/i.test(node.tagName)) {
                const box = node.getBoundingClientRect();
                if (!box.width && !box.height && !node.getClientRects().length && getComputedStyle(node).display === 'none') return false;
                if ((box.width || box.height) && (box.top > appRect.bottom + 4 || box.left > appRect.right + 4)) return false;
              }
              return true;
            },
            onCloneNode: cloned => {
              if (!cloned || cloned.nodeType !== 1) return;
              try {
                // Preserve exact visible scroll offset on scrolled panels
                cloned.querySelectorAll('[data-cm-sy],[data-cm-sx]').forEach(el => {
                  const sy = Number(el.getAttribute('data-cm-sy') || 0);
                  const sx = Number(el.getAttribute('data-cm-sx') || 0);
                  el.removeAttribute('data-cm-sy');
                  el.removeAttribute('data-cm-sx');
                  if (sy > 0 || sx > 0) {
                    el.style.overflow = 'hidden';
                    const wrap = document.createElement('div');
                    wrap.style.transform = `translate(${-sx}px, ${-sy}px)`;
                    wrap.style.willChange = 'transform';
                    while (el.firstChild) wrap.appendChild(el.firstChild);
                    el.appendChild(wrap);
                  }
                });
                cloned.querySelectorAll('.rpanel-body,.rpane,.bstrip-body,.bpane,.ws-bar').forEach(n => { n.style.overflow = 'hidden'; });   // no scrollbars in the picture
                // Hide any floating install app button if rendered inside appEl
                cloned.querySelectorAll('button,a').forEach(btn => {
                  if (/install\s+app/i.test((btn.textContent || '').trim()) && btn.offsetParent !== null) {
                    btn.style.display = 'none';
                  }
                });
                // Privacy redaction on the clone only (zero flicker on live UI)
                if (stripOrders) {
                  const mask = (sel, txt) => {
                    const n = cloned.querySelector(sel);
                    if (n) n.textContent = txt;
                  };
                  mask('#balDisplay', '••••');
                  mask('#wsEquity', '••••');
                  mask('#wsPnl', '—');
                  mask('#wsCount', '0');
                  cloned.querySelectorAll(PRIVATE_PANES).forEach(n => { n.textContent = 'Trades and account details are left out of shared pictures.'; n.style.padding = '18px'; n.style.fontSize = '13px'; n.style.color = 'inherit'; });
                  maskMoney(cloned);
                }
              } catch (_) {}
            },
          });

          if (captured && captured.width > 120 && captured.height > 120) {
            const dataUrl = encodeCanvasUnderLimit(captured);
            if (stripOrders) restoreLevels();
            return Object.assign({}, ctx, {
              dataUrl,
              width: captured.width,
              height: captured.height,
              drawings_count: wsState.markups_count,
              stripped_account_info: stripOrders,
              stripped_order_labels: stripOrders,
              full_workspace: true,
              capture_mode: 'full_dom_workspace',
              panes_count: wsState.panes.length,
              markups_count: wsState.markups_count,
              workspace_state: wsState,
            });
          }
        }
      } catch (err) {
        try { console.warn('[COMMUNITY] Full DOM snapshot fallback:', err && err.message ? err.message : err); } catch (_) {}
      } finally {
        taggedScrolls.forEach(el => {
          el.removeAttribute('data-cm-sy');
          el.removeAttribute('data-cm-sx');
        });
      }
    }

    // 2. Fallback / chart-only capture path
    let primaryCanvas = null;
    try {
      if (typeof CH !== 'undefined' && CH.chart && typeof CH.chart.takeScreenshot === 'function') {
        primaryCanvas = CH.chart.takeScreenshot();
      }
    } finally {
      if (stripOrders) restoreLevels();
    }

    if (!primaryCanvas) {
      const fallback = document.querySelector('#lwChart canvas');
      if (fallback) primaryCanvas = fallback;
    }
    if (!primaryCanvas) {
      throw new Error('Chart is still loading — wait a moment for candles to render before capturing.');
    }

    const isLight = ctx.theme === 'light' || ctx.theme === 'forest';
    const bgMain = isLight ? '#F8FAFC' : '#070B14';
    const bgBar = isLight ? '#FFFFFF' : '#0D1320';
    const bdCol = isLight ? '#CBD5E1' : '#1E293B';
    const tx1 = isLight ? '#0F172A' : '#EEF2F7';
    const tx2 = isLight ? '#475569' : '#94A3B8';
    const accent = isLight ? '#1D4ED8' : '#4F8CFF';

    // Determine composite canvas geometry
    const gridEl = document.getElementById('mcGrid');
    const primaryWrap = document.getElementById('chartWrap');
    const gridRect = gridEl ? gridEl.getBoundingClientRect() : null;
    const hasSplit = fullWorkspace && mcData.panes.length > 0 && gridRect && gridRect.width > 0 && gridRect.height > 0;
    const hdrH = fullWorkspace ? 44 : 0;
    const showSideCard = fullWorkspace && (wsState.patterns.length > 0 || wsState.drawings_count > 0 || !!wsState.analysis_summary.aria_headline);
    const sideW = showSideCard ? 250 : 0;

    const maxChartW = 1440 - sideW;
    let chartW, chartH;
    if (hasSplit) {
      const scale = Math.min(2, maxChartW / gridRect.width);
      chartW = Math.max(480, Math.round(gridRect.width * scale));
      chartH = Math.max(280, Math.round(gridRect.height * scale));
    } else {
      const scale = primaryCanvas.width > maxChartW ? (maxChartW / primaryCanvas.width) : 1;
      chartW = Math.max(360, Math.round(primaryCanvas.width * scale));
      chartH = Math.max(220, Math.round(primaryCanvas.height * scale));
    }

    const out = document.createElement('canvas');
    out.width = chartW + sideW;
    out.height = hdrH + chartH;
    const g = out.getContext('2d');
    g.fillStyle = bgMain;
    g.fillRect(0, 0, out.width, out.height);

    // 1. Full Workspace Top Bar (Account balance & broker equity redacted cleanly)
    if (fullWorkspace) {
      g.fillStyle = bgBar;
      g.fillRect(0, 0, out.width, hdrH);
      g.fillStyle = bdCol;
      g.fillRect(0, hdrH - 1, out.width, 1);

      g.font = '700 14px system-ui, -apple-system, sans-serif';
      g.fillStyle = accent;
      g.fillText('PROTrader', 14, 27);
      g.fillStyle = tx1;
      const metaHead = `${ctx.symbol} · ${ctx.timeframe.toUpperCase()}${wsState.analysis_summary.price ? ' · ' + wsState.analysis_summary.price : ''}${wsState.analysis_summary.change ? ' (' + wsState.analysis_summary.change + ')' : ''}`;
      g.font = '600 13px system-ui, -apple-system, sans-serif';
      g.fillText(metaHead, 96, 27);

      const rightInfo = `${wsState.panes.length} chart${wsState.panes.length > 1 ? 's' : ''} · ${wsState.markups_count} markup${wsState.markups_count === 1 ? '' : 's'} · Educational analysis only`;
      g.font = '600 11.5px system-ui, -apple-system, sans-serif';
      g.fillStyle = tx2;
      const rw = g.measureText(rightInfo).width;
      g.fillText(rightInfo, Math.max(340, out.width - rw - 14), 27);
    }

    // 2. Render all visible chart panes at exact multi-chart layout coordinates
    if (hasSplit) {
      const sx = chartW / gridRect.width;
      const sy = chartH / gridRect.height;
      if (primaryWrap) {
        const pr = primaryWrap.getBoundingClientRect();
        const px = Math.round((pr.left - gridRect.left) * sx);
        const py = hdrH + Math.round((pr.top - gridRect.top) * sy);
        const pw = Math.round(pr.width * sx);
        const ph = Math.round(pr.height * sy);
        g.drawImage(primaryCanvas, px, py, pw, ph);
        g.strokeStyle = bdCol; g.lineWidth = 1; g.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
        g.fillStyle = isLight ? 'rgba(255,255,255,0.88)' : 'rgba(7,11,20,0.82)';
        g.fillRect(px + 8, py + 8, 128, 20);
        g.fillStyle = tx1; g.font = '700 11px system-ui, sans-serif';
        g.fillText(`${ctx.symbol} · ${ctx.timeframe.toUpperCase()}`, px + 14, py + 22);
      }
      for (const p of mcData.panes) {
        const px = Math.round(p.rect.x * sx);
        const py = hdrH + Math.round(p.rect.y * sy);
        const pw = Math.round(p.rect.w * sx);
        const ph = Math.round(p.rect.h * sy);
        if (p.canvas) g.drawImage(p.canvas, px, py, pw, ph);
        g.strokeStyle = bdCol; g.lineWidth = 1; g.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
        g.fillStyle = isLight ? 'rgba(255,255,255,0.88)' : 'rgba(7,11,20,0.82)';
        g.fillRect(px + 8, py + 8, 128, 20);
        g.fillStyle = tx1; g.font = '700 11px system-ui, sans-serif';
        g.fillText(`${p.symLabel} · ${String(p.tf || '').toUpperCase()}`, px + 14, py + 22);
      }
    } else {
      g.drawImage(primaryCanvas, 0, hdrH, chartW, chartH);
      if (!fullWorkspace) {
        const wmText = `PROTrader · ${ctx.symbol} · ${ctx.timeframe.toUpperCase()} · Educational analysis only`;
        g.save();
        g.font = '600 12px system-ui, -apple-system, sans-serif';
        const tw = g.measureText(wmText).width;
        g.fillStyle = isLight ? 'rgba(255,255,255,0.88)' : 'rgba(7,11,20,0.80)';
        g.fillRect(12, 10, tw + 20, 22);
        g.fillStyle = tx1;
        g.fillText(wmText, 22, 25);
        g.restore();
      }
    }

    // 3. Right-side Workspace Analysis & Markups Summary Card
    if (showSideCard) {
      const sx = chartW;
      g.fillStyle = bgBar;
      g.fillRect(sx, hdrH, sideW, chartH);
      g.fillStyle = bdCol;
      g.fillRect(sx, hdrH, 1, chartH);
      let y = hdrH + 24;
      g.fillStyle = tx1; g.font = '700 12.5px system-ui, sans-serif';
      g.fillText('WORKSPACE MARKUPS', sx + 14, y);
      y += 20;
      g.fillStyle = tx2; g.font = '500 11.5px system-ui, sans-serif';
      g.fillText(`Layout: ${wsState.layout.toUpperCase()} (${wsState.panes.length} pane${wsState.panes.length > 1 ? 's' : ''})`, sx + 14, y); y += 17;
      g.fillText(`Drawings: ${wsState.drawings_count} · Patterns: ${wsState.patterns.length}`, sx + 14, y); y += 17;
      g.fillText(`Indicators: ${ctx.indicators.join(', ') || 'None'}`, sx + 14, y); y += 22;

      if (wsState.analysis_summary.aria_headline) {
        g.fillStyle = tx1; g.font = '700 12px system-ui, sans-serif';
        g.fillText('ARIA READOUT', sx + 14, y); y += 17;
        g.fillStyle = accent; g.font = '600 12px system-ui, sans-serif';
        g.fillText(`${wsState.analysis_summary.aria_headline.slice(0, 28)} ${wsState.analysis_summary.aria_score}`, sx + 14, y); y += 22;
      }

      if (wsState.patterns.length) {
        g.fillStyle = tx1; g.font = '700 12px system-ui, sans-serif';
        g.fillText('ACTIVE PATTERNS', sx + 14, y); y += 18;
        for (const p of wsState.patterns.slice(0, 5)) {
          if (y > out.height - 20) break;
          g.fillStyle = p.dir === 'bull' ? (isLight ? '#047857' : '#2FBF9B') : (p.dir === 'bear' ? (isLight ? '#B91C1C' : '#F0564F') : tx2);
          g.font = '700 11.5px system-ui, sans-serif';
          g.fillText(`${p.dir === 'bull' ? '▲' : (p.dir === 'bear' ? '▼' : '◆')} ${p.name}`, sx + 14, y); y += 15;
          g.fillStyle = tx2; g.font = '500 10.5px system-ui, sans-serif';
          g.fillText(`Tgt ${Number.isFinite(p.target) ? p.target.toFixed(2) : '—'} · Stop ${Number.isFinite(p.stop) ? p.stop.toFixed(2) : '—'}${p.rr ? ' · ' + p.rr + 'R' : ''}`, sx + 14, y);
          y += 18;
        }
      }
    }

    const dataUrl = encodeCanvasUnderLimit(out);

    return Object.assign({}, ctx, {
      dataUrl,
      width: out.width,
      height: out.height,
      drawings_count: wsState.markups_count,
      stripped_account_info: stripOrders,
      stripped_order_labels: stripOrders,
      full_workspace: fullWorkspace,
      capture_mode: 'canvas_composite',
      panes_count: wsState.panes.length,
      markups_count: wsState.markups_count,
      workspace_state: wsState,
    });
  }

  async function restoreWorkspaceState(ws) {
    if (!ws || typeof ws !== 'object') return false;
    try {
      // 1. Restore multi-chart layout & panes
      if (ws.layout && typeof MULTICHART !== 'undefined' && typeof MULTICHART.setLayout === 'function') {
        const slots = Array.isArray(ws.panes) ? ws.panes.filter(p => !p.primary).map(p => ({ sym: p.sym, tf: p.tf })) : null;
        MULTICHART.setLayout(ws.layout, slots && slots.length ? slots : undefined);
      }
      // 2. Restore primary symbol & timeframe
      if (ws.symbol && typeof selectPair === 'function' && typeof PAIR_MAP !== 'undefined' && PAIR_MAP[ws.symbol]) {
        selectPair(ws.symbol);
      }
      if (ws.timeframe && typeof setTF === 'function') {
        setTF(ws.timeframe);
      }
      // 3. Restore drawings/markups into DT storage
      if (ws.drawings_by_sym && typeof DT !== 'undefined' && DT.state && DT.state.bySym) {
        for (const [sym, list] of Object.entries(ws.drawings_by_sym)) {
          if (Array.isArray(list)) DT.state.bySym[sym] = JSON.parse(JSON.stringify(list));
        }
        try {
          if (typeof DT.setSymbol === 'function' && typeof S !== 'undefined') DT.setSymbol(S.sym);
          if (DT.manager && DT.manager()) DT.manager().redraw();
        } catch (_) {}
      }
      // 4. Restore indicator visibility
      if (ws.indicators && typeof S !== 'undefined' && S.ind) {
        ['ema', 'bb', 'vol', 'rsi'].forEach(k => {
          if (typeof ws.indicators[k] === 'boolean') {
            S.ind[k] = ws.indicators[k];
            const el = document.getElementById('ind-' + k);
            if (el) el.classList.toggle('active', S.ind[k]);
          }
        });
        if (typeof ws.indicators.patterns === 'boolean') {
          S.showPatterns = ws.indicators.patterns;
          const pel = document.getElementById('ind-pat');
          if (pel) pel.classList.toggle('active', S.showPatterns);
        }
        if (typeof CH !== 'undefined' && CH.ready && CH.applyIndicatorVisibility) CH.applyIndicatorVisibility();
        if (typeof window !== 'undefined' && window.IND_PREFS && typeof window.IND_PREFS.save === 'function') window.IND_PREFS.save();
      }
      if (typeof PATTERNS_V1 !== 'undefined') PATTERNS_V1.applyTheme();
      toast(`Workspace snapshot restored (${ws.panes ? ws.panes.length : 1} chart${(ws.panes && ws.panes.length > 1) ? 's' : ''}, ${ws.markups_count || 0} markup${ws.markups_count === 1 ? '' : 's'})!`, 4500);
      return true;
    } catch (e) {
      toast('Could not restore full workspace state: ' + (e.message || e), 4500);
      return false;
    }
  }

  async function restoreSnapshotById(snapshotId) {
    try {
      const snap = await apiFetch(`/snapshots/${encodeURIComponent(snapshotId)}`);
      if (!snap || !snap.workspace_state || !Object.keys(snap.workspace_state).length) {
        toast('This snapshot does not contain saved workspace state.', 3500);
        return false;
      }
      return await restoreWorkspaceState(snap.workspace_state);
    } catch (e) {
      toast(e.message || 'Could not load snapshot state.', 4000);
      return false;
    }
  }

  async function uploadSnapshot(snap, visibility) {
    return apiFetch('/snapshots', {
      method: 'POST',
      body: {
        image_base64: snap.dataUrl,
        symbol: snap.symbol,
        timeframe: snap.timeframe,
        theme: snap.theme,
        width: snap.width,
        height: snap.height,
        stripped_account_info: snap.stripped_account_info,
        stripped_order_labels: snap.stripped_order_labels,
        drawings_count: snap.drawings_count,
        indicators: snap.indicators,
        chart_timestamp: snap.chart_timestamp,
        chart_price: snap.chart_price,
        workspace_state: snap.workspace_state || null,
        visibility: visibility || 'public',
      },
    });
  }

  async function quickSnapshot() {
    await refreshMe();
    if (!requireSignedIn('take a shareable chart snapshot')) return;
    try {
      toast('Capturing clean chart snapshot…', 2000);
      const localSnap = await captureChartSnapshot({ stripOrders: true });
      const saved = await uploadSnapshot(localSnap, 'public');
      const fullUrl = saved.absolute_url || (window.location.origin + saved.url);
      try { await navigator.clipboard.writeText(fullUrl); } catch (_) {}
      toast(`Clean snapshot link copied: ${saved.url}`, 5000);
      openSnapshotQuickDialog(saved, fullUrl, localSnap);
    } catch (e) {
      toast(e.message || 'Could not create chart snapshot.', 5000);
    }
  }

  // ── Auth & House Rules Gates ───────────────────────────────────────────────

  async function refreshMe() {
    try {
      state.me = await apiFetch('/me');
      state.unavailable = false;
      updateUnreadBadge();
    } catch (e) {
      if (e.status === 503 || !e.status) state.unavailable = true;
    }
    return state.me;
  }

  function updateUnreadBadge() {
    const badge = document.getElementById('cmRailBadge');
    if (!badge) return;
    const n = (state.me && state.me.unread_notifications) || 0;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = n <= 0;
  }

  function requireSignedIn(actionLabel) {
    if (state.me && state.me.signed_in && state.me.profile) return true;
    toast(`Sign in with your verified Pro Trader Academy account to ${actionLabel}.`, 5000);
    if (typeof ACCOUNT !== 'undefined' && typeof ACCOUNT.open === 'function') {
      try { ACCOUNT.open(); } catch (_) {}
    }
    return false;
  }

  async function ensureHouseRulesAccepted(onAccepted) {
    if (state.me && state.me.profile && state.me.profile.house_rules_accepted) {
      if (onAccepted) onAccepted();
      return true;
    }
    state.pendingAfterRules = onAccepted || null;
    if (!state.rules) {
      try { state.rules = await apiFetch('/rules'); } catch (e) { toast(e.message); return false; }
    }
    renderRulesModal();
    return false;
  }

  // ── DOM Containers & Overlay Injection ─────────────────────────────────────

  function ensureOverlays() {
    if (document.getElementById('cmRoot')) return;
    const root = document.createElement('div');
    root.id = 'cmRoot';
    root.innerHTML = `
      <div class="cm-overlay" id="cmHubOverlay" hidden role="dialog" aria-modal="true" aria-label="PROTrader Community"></div>
      <div class="cm-overlay" id="cmComposerOverlay" hidden role="dialog" aria-modal="true" aria-label="Publish to Community"></div>
      <div class="cm-overlay" id="cmAuxOverlay" hidden role="dialog" aria-modal="true" aria-label="Community dialog"></div>
    `;
    document.body.appendChild(root);

    root.addEventListener('click', e => {
      if (e.target.id === 'cmHubOverlay') closeHub();
      if (e.target.id === 'cmComposerOverlay') closeComposer();
      if (e.target.id === 'cmAuxOverlay') closeAux();
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!document.getElementById('cmAuxOverlay').hidden) return closeAux();
      if (!document.getElementById('cmComposerOverlay').hidden) return closeComposer();
      if (!document.getElementById('cmHubOverlay').hidden) return closeHub();
    });
  }

  function closeAux() {
    const el = document.getElementById('cmAuxOverlay');
    if (el) { el.hidden = true; el.innerHTML = ''; }
  }

  function closeComposer() {
    state.composerOpen = false;
    const el = document.getElementById('cmComposerOverlay');
    if (el) { el.hidden = true; el.innerHTML = ''; }
  }

  function closeHub() {
    state.hubOpen = false;
    state.detailPost = null;
    state.profileView = null;
    const el = document.getElementById('cmHubOverlay');
    if (el) { el.hidden = true; el.innerHTML = ''; }
  }

  // ── House Rules Modal ──────────────────────────────────────────────────────

  function renderRulesModal() {
    ensureOverlays();
    const box = document.getElementById('cmAuxOverlay');
    const r = state.rules || { version: '2026-12-v1', sections: [], disclaimer: '' };
    box.innerHTML = `
      <div class="cm-shell cm-modal-sm">
        <div class="cm-hdr">
          <div class="cm-hdr-title"><h2>PROTrader Community House Rules</h2><span class="cm-badge cm-b-pt">${esc(r.version)}</span></div>
          <button type="button" class="cm-btn cm-btn-sm" id="cmRulesClose">Close</button>
        </div>
        <div class="cm-body">
          <p class="cm-notice">Before your first post or comment, please review and accept our House Rules. These protect every Academy trader from spam, manipulation, and unauthorized financial solicitations.</p>
          ${r.sections.map(s => `<div style="margin-bottom:12px"><strong style="font-size:13.5px">${esc(s.title)}</strong><p style="font-size:12.5px;color:var(--tx-2);margin-top:3px;line-height:1.5">${esc(s.body)}</p></div>`).join('')}
          <div class="cm-status-bar cm-status-warn"><strong>Educational Framing (Nigerian SEC):</strong> ${esc(r.disclaimer)}</div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">
            <button type="button" class="cm-btn" id="cmRulesCancel">Cancel</button>
            <button type="button" class="cm-btn cm-btn-primary" id="cmRulesAccept">I Agree &amp; Continue</button>
          </div>
        </div>
      </div>
    `;
    box.hidden = false;
    document.getElementById('cmRulesClose').onclick = closeAux;
    document.getElementById('cmRulesCancel').onclick = closeAux;
    document.getElementById('cmRulesAccept').onclick = async () => {
      try {
        const res = await apiFetch('/rules/accept', { method: 'POST' });
        if (state.me && res.profile) state.me.profile = res.profile;
        closeAux();
        toast('House Rules accepted — welcome to PROTrader Community!', 3500);
        const next = state.pendingAfterRules;
        state.pendingAfterRules = null;
        if (typeof next === 'function') next();
      } catch (e) {
        toast(e.message || 'Could not save House Rules acceptance.');
      }
    };
  }

  function openSnapshotQuickDialog(saved, fullUrl, localSnap) {
    ensureOverlays();
    const box = document.getElementById('cmAuxOverlay');
    box.innerHTML = `
      <div class="cm-shell cm-modal-sm">
        <div class="cm-hdr">
          <div class="cm-hdr-title"><h2>Workspace Snapshot Ready</h2><span class="cm-badge cm-b-pt">${saved.panes_count || 1} chart${(saved.panes_count || 1) > 1 ? 's' : ''} · ${saved.markups_count || 0} markup${saved.markups_count === 1 ? '' : 's'}</span><span class="cm-badge cm-b-verified">✓ Order labels stripped</span></div>
          <button type="button" class="cm-btn cm-btn-sm" id="cmSqClose">Close</button>
        </div>
        <div class="cm-body">
          <div class="cm-preview-box" style="margin-bottom:12px"><img src="${esc(saved.image_url)}" alt="Chart snapshot"/></div>
          <div class="cm-field">
            <label>Permanent shareable link (OG preview ready for Telegram, WhatsApp &amp; X)</label>
            <div style="display:flex;gap:8px">
              <input class="cm-input" readonly value="${esc(fullUrl)}" id="cmSqUrl"/>
              <button type="button" class="cm-btn cm-btn-primary" id="cmSqCopy">Copy</button>
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:14px">
            <div style="display:flex;gap:8px">
              <a class="cm-btn" href="${esc(saved.image_url)}" download="protrader-${esc(String(saved.symbol || 'workspace').replace(/[^a-z0-9]+/gi, '-').toLowerCase())}-${esc(saved.id || 'snapshot')}.webp">⬇ Download</a>
              <a class="cm-btn" href="${esc(saved.url)}" target="_blank" rel="noopener">Open Share Page ↗</a>
            </div>
            <div style="display:flex;gap:8px">
              <button type="button" class="cm-btn" id="cmSqFeature">💡 Suggest a Feature</button>
              <button type="button" class="cm-btn cm-btn-primary" id="cmSqIdea">📈 Publish as Idea</button>
            </div>
          </div>
        </div>
      </div>
    `;
    box.hidden = false;
    document.getElementById('cmSqClose').onclick = closeAux;
    document.getElementById('cmSqCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(fullUrl); toast('Snapshot link copied!', 2500); } catch (_) {}
    };
    document.getElementById('cmSqIdea').onclick = () => { closeAux(); openComposer('idea', localSnap); };
    document.getElementById('cmSqFeature').onclick = () => { closeAux(); openComposer('feature', localSnap); };
  }

  // ── Unified Publish Composer (Publish Idea / Speak your mind / Suggest a feature) ──

  async function openComposer(mode, preCapturedSnap) {
    ensureOverlays();
    await refreshMe();
    if (state.unavailable) {
      toast('Community is temporarily paused. Your charts and trading tools continue working normally.', 5000);
      return;
    }
    if (!requireSignedIn('publish to Community')) return;
    if (!state.me.profile.house_rules_accepted) {
      await ensureHouseRulesAccepted(() => openComposer(mode, preCapturedSnap));
      return;
    }

    state.composerMode = mode || 'idea';
    state.composerOpen = true;
    state.composerSimilar = [];
    state.composerPrecheck = null;
    try {
      state.composerSnap = preCapturedSnap || await captureChartSnapshot({ stripOrders: true });
    } catch (e) {
      state.composerSnap = null;
      toast(e.message, 4000);
    }
    renderComposer();
  }

  function renderComposer() {
    const box = document.getElementById('cmComposerOverlay');
    if (!box) return;
    const mode = state.composerMode;
    const snap = state.composerSnap;
    const ctx = getActiveChartContext();
    const attachDefault = mode !== 'mind';

    box.innerHTML = `
      <div class="cm-shell cm-modal-md">
        <div class="cm-hdr">
          <div class="cm-hdr-title">
            <div class="cm-chips" role="tablist">
              <button type="button" class="cm-chip ${mode === 'idea' ? 'is-on' : ''}" data-cm-mode="idea">📈 Publish Idea</button>
              <button type="button" class="cm-chip ${mode === 'mind' ? 'is-on' : ''}" data-cm-mode="mind">💬 Speak your mind</button>
              <button type="button" class="cm-chip ${mode === 'feature' ? 'is-on' : ''}" data-cm-mode="feature">💡 Suggest a feature</button>
            </div>
          </div>
          <button type="button" class="cm-btn cm-btn-sm" id="cmCompClose">Close</button>
        </div>
        <div class="cm-body">
          <div class="cm-comp-grid">
            <div>
              <div class="cm-field">
                <label>Chart Snapshot Preview (${esc(ctx.symbol)} · ${esc(ctx.timeframe.toUpperCase())})</label>
                <div class="cm-preview-box" id="cmSnapPreview">
                  ${snap ? `<img src="${snap.dataUrl}" alt="Chart preview"/>` : '<span style="color:var(--tx-3);font-size:12.5px">No chart snapshot captured yet</span>'}
                </div>
              </div>
              <div style="padding:10px 12px;border:1px solid var(--bd-1);border-radius:10px;background:var(--bg-3)">
                <strong style="font-size:12px;display:block;margin-bottom:4px">Privacy Stripper &amp; Snapshot</strong>
                ${mode === 'mind' ? `<label class="cm-check-row"><input type="checkbox" id="cmAttachSnap" ${attachDefault ? 'checked' : ''}/><span>Attach chart snapshot to this note</span></label>` : ''}
                <label class="cm-check-row">
                  <input type="checkbox" id="cmFullWorkspace" ${(!snap || snap.full_workspace !== false) ? 'checked' : ''}/>
                  <span>Capture full workspace (all split charts, markups &amp; analysis readout)</span>
                </label>
                <label class="cm-check-row">
                  <input type="checkbox" id="cmStripOrders" ${(!snap || snap.stripped_order_labels) ? 'checked' : ''}/>
                  <span>Strip open positions, SL/TP &amp; broker P&amp;L labels (recommended)</span>
                </label>
                <label class="cm-check-row">
                  <input type="checkbox" checked disabled/>
                  <span>Account balance &amp; broker header automatically excluded</span>
                </label>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;gap:8px">
                  <span style="font-size:11.5px;color:var(--tx-3)">Detected: ${snap ? snap.drawings_count : ctx.drawings_count} drawings · ${(snap ? snap.indicators : ctx.indicators).join(', ') || 'none'}</span>
                  <button type="button" class="cm-btn cm-btn-sm" id="cmRecaptureBtn">↻ Re-capture</button>
                </div>
              </div>
              ${mode === 'feature' ? `
                <div class="cm-notice" style="margin-top:10px;font-size:12px">
                  <strong>Auto-captured context (sent with request):</strong><br/>
                  Tool: <code>${esc(ctx.context_snapshot.tool)}</code> · Panel: <code>${esc(ctx.context_snapshot.panel)}</code> · Layout: <code>${esc(ctx.context_snapshot.layout)}</code> · ${esc(ctx.symbol)} ${esc(ctx.timeframe.toUpperCase())} (${esc(ctx.theme)})
                </div>` : ''}
            </div>

            <div>
              ${mode !== 'mind' ? `
                <div class="cm-field">
                  <label for="cmTitle">${mode === 'feature' ? 'Feature request title *' : 'Idea title *'}</label>
                  <input class="cm-input" id="cmTitle" maxlength="140" placeholder="${mode === 'feature' ? 'e.g., Add keyboard shortcut to toggle all chart drawings hidden' : 'e.g., XAU/USD 15M liquidity sweep & structural reclaim'}"/>
                </div>` : `
                <div class="cm-field">
                  <label>Market Symbol</label>
                  <div style="display:flex;align-items:center;gap:8px"><span class="cm-badge cm-b-pt">${esc(ctx.symbol)}</span><span style="font-size:12px;color:var(--tx-3)">${esc(ctx.timeframe.toUpperCase())} · Short note (max 500 chars)</span></div>
                </div>`}

              ${mode === 'feature' ? `<div id="cmSimilarWrap" hidden></div>` : ''}

              ${mode === 'idea' ? `
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:11px">
                  <div class="cm-field" style="margin:0">
                    <label for="cmDir">Bias</label>
                    <select class="cm-select" id="cmDir">
                      <option value="long">Long (Bullish)</option>
                      <option value="short">Short (Bearish)</option>
                      <option value="neutral">Neutral / Watch</option>
                    </select>
                  </div>
                  <div class="cm-field" style="margin:0">
                    <label for="cmCat">Category</label>
                    <select class="cm-select" id="cmCat">
                      <option value="price_action">Price Action</option>
                      <option value="smc_liquidity">SMC &amp; Liquidity</option>
                      <option value="trend_structure">Trend Structure</option>
                      <option value="multi_timeframe">Multi-Timeframe</option>
                      <option value="indicators">Indicators</option>
                      <option value="risk_management">Risk Management</option>
                      <option value="macro_news">Macro &amp; News</option>
                    </select>
                  </div>
                  <div class="cm-field" style="margin:0">
                    <label for="cmVis">Visibility</label>
                    <select class="cm-select" id="cmVis">
                      <option value="public">Public</option>
                      <option value="private">Private (only me / link)</option>
                    </select>
                  </div>
                </div>` : ''}

              <div class="cm-field">
                <label for="cmBody">${mode === 'feature' ? 'What problem are you solving & how should it work? *' : (mode === 'mind' ? 'Speak your mind *' : 'Analysis, key levels & invalidation *')}</label>
                <textarea class="cm-textarea" id="cmBody" rows="${mode === 'mind' ? 4 : 6}" maxlength="${mode === 'mind' ? 500 : 8000}" placeholder="${mode === 'feature' ? 'Explain where you run into friction and what ideal behavior looks like...' : (mode === 'mind' ? 'Quick market observation on ' + ctx.symbol + '...' : 'Explain higher-timeframe bias, structure, and where your idea is invalidated...')}"></textarea>
              </div>

              ${mode !== 'feature' ? `
                <label class="cm-check-row" style="margin-bottom:8px">
                  <input type="checkbox" id="cmDisclaimer" ${mode === 'mind' ? 'checked' : ''}/>
                  <span>I confirm this post is <strong>educational analysis only</strong> (not financial advice or guaranteed returns) and contains no off-platform links or signal solicitations.</span>
                </label>` : ''}

              <div id="cmPrecheckBox" class="cm-status-bar">Ready to check quality &amp; compliance before publishing.</div>

              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px">
                <button type="button" class="cm-btn" id="cmCompCancel">Cancel</button>
                <button type="button" class="cm-btn cm-btn-primary" id="cmSubmitBtn">
                  ${mode === 'feature' ? 'Submit Feature Request' : (mode === 'mind' ? 'Post Note' : 'Publish Idea')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    box.hidden = false;

    box.querySelectorAll('[data-cm-mode]').forEach(btn => {
      btn.onclick = () => {
        state.composerMode = btn.getAttribute('data-cm-mode');
        renderComposer();
      };
    });
    document.getElementById('cmCompClose').onclick = closeComposer;
    document.getElementById('cmCompCancel').onclick = closeComposer;

    const recapture = async () => {
      const strip = document.getElementById('cmStripOrders').checked;
      const fullWs = document.getElementById('cmFullWorkspace') ? document.getElementById('cmFullWorkspace').checked : true;
      try {
        state.composerSnap = await captureChartSnapshot({ stripOrders: strip, fullWorkspace: fullWs });
        const prev = document.getElementById('cmSnapPreview');
        if (prev && state.composerSnap) prev.innerHTML = `<img src="${state.composerSnap.dataUrl}" alt="Chart preview"/>`;
        schedulePrecheck();
      } catch (e) { toast(e.message); }
    };
    document.getElementById('cmRecaptureBtn').onclick = recapture;
    document.getElementById('cmStripOrders').onchange = recapture;
    const fwChk = document.getElementById('cmFullWorkspace');
    if (fwChk) fwChk.onchange = recapture;

    const titleEl = document.getElementById('cmTitle');
    const bodyEl = document.getElementById('cmBody');
    const discEl = document.getElementById('cmDisclaimer');

    const scheduleSimilar = () => {
      if (state.composerMode !== 'feature') return;
      clearTimeout(state._simTimer);
      state._simTimer = setTimeout(async () => {
        const q = `${titleEl ? titleEl.value : ''} ${bodyEl ? bodyEl.value : ''}`.trim();
        const wrap = document.getElementById('cmSimilarWrap');
        if (!wrap) return;
        if (q.length < 4) { wrap.hidden = true; wrap.innerHTML = ''; return; }
        try {
          const res = await apiFetch('/features/similar?q=' + encodeURIComponent(q) + '&limit=3');
          const items = res.items || [];
          if (!items.length) { wrap.hidden = true; wrap.innerHTML = ''; return; }
          wrap.hidden = false;
          wrap.innerHTML = `
            <div class="cm-similar-box">
              <strong style="font-size:12px;display:block;margin-bottom:4px">Similar requests already open — upvote instead to combine votes:</strong>
              ${items.map(it => `
                <div class="cm-similar-row">
                  <div style="min-width:0">
                    <span class="cm-badge cm-b-status-${esc(it.status)}">${esc(statusLabel(it.status))}</span>
                    <strong style="margin-left:5px">${esc(it.title)}</strong>
                  </div>
                  <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" data-cm-upvote-instead="${esc(it.id)}">▲ ${it.votes_count} Upvote instead</button>
                </div>`).join('')}
            </div>`;
          wrap.querySelectorAll('[data-cm-upvote-instead]').forEach(b => {
            b.onclick = async () => {
              const id = b.getAttribute('data-cm-upvote-instead');
              try {
                await apiFetch(`/posts/${encodeURIComponent(id)}/vote`, { method: 'POST' });
                toast('Upvoted existing request! Duplicate avoided.', 3500);
                closeComposer();
                openHub('features');
              } catch (e) { toast(e.message); }
            };
          });
        } catch (_) {}
      }, 280);
    };

    const schedulePrecheck = () => {
      clearTimeout(state._preTimer);
      state._preTimer = setTimeout(async () => {
        const pbox = document.getElementById('cmPrecheckBox');
        if (!pbox) return;
        const attach = mode !== 'mind' || (document.getElementById('cmAttachSnap') && document.getElementById('cmAttachSnap').checked);
        try {
          const res = await apiFetch('/posts/precheck', {
            method: 'POST',
            body: {
              post_type: state.composerMode,
              title: titleEl ? titleEl.value : '',
              body: bodyEl ? bodyEl.value : '',
              symbol: ctx.symbol,
              timeframe: ctx.timeframe,
              direction: document.getElementById('cmDir') ? document.getElementById('cmDir').value : 'neutral',
              has_snapshot: !!(attach && state.composerSnap),
              drawings_count: state.composerSnap ? state.composerSnap.drawings_count : ctx.drawings_count,
              indicators: state.composerSnap ? state.composerSnap.indicators : ctx.indicators,
              disclaimer_accepted: discEl ? discEl.checked : true,
            },
          });
          state.composerPrecheck = res;
          if (!res.ok) {
            pbox.className = 'cm-status-bar cm-status-err';
            pbox.innerHTML = res.blocking_errors.map(e => `• ${esc(e.message)}`).join('<br/>');
          } else if (res.warnings && res.warnings.length) {
            pbox.className = 'cm-status-bar cm-status-warn';
            pbox.innerHTML = res.warnings.map(w => `⚠ ${esc(w.message)}`).join('<br/>');
          } else {
            pbox.className = 'cm-status-bar cm-status-ok';
            pbox.textContent = '✓ Ready to publish — passes quality, link, and Nigerian SEC educational checks.';
          }
        } catch (_) {}
      }, 260);
    };

    if (titleEl) titleEl.addEventListener('input', () => { scheduleSimilar(); schedulePrecheck(); });
    if (bodyEl) bodyEl.addEventListener('input', () => { scheduleSimilar(); schedulePrecheck(); });
    if (discEl) discEl.addEventListener('change', schedulePrecheck);
    const attEl = document.getElementById('cmAttachSnap');
    if (attEl) attEl.addEventListener('change', schedulePrecheck);

    document.getElementById('cmSubmitBtn').onclick = async () => {
      const btn = document.getElementById('cmSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Publishing…';
      try {
        const attach = mode !== 'mind' || (document.getElementById('cmAttachSnap') && document.getElementById('cmAttachSnap').checked);
        const vis = document.getElementById('cmVis') ? document.getElementById('cmVis').value : 'public';
        let snapshotId = null;
        if (attach && state.composerSnap) {
          const uploaded = await uploadSnapshot(state.composerSnap, vis === 'private' ? 'private' : 'public');
          snapshotId = uploaded.id;
        }
        const payload = {
          post_type: state.composerMode,
          title: titleEl ? titleEl.value.trim() : '',
          body: bodyEl ? bodyEl.value.trim() : '',
          symbol: ctx.symbol,
          timeframe: ctx.timeframe,
          direction: document.getElementById('cmDir') ? document.getElementById('cmDir').value : 'neutral',
          category: document.getElementById('cmCat') ? document.getElementById('cmCat').value : 'general',
          snapshot_id: snapshotId,
          visibility: vis,
          disclaimer_accepted: discEl ? discEl.checked : true,
          chart_anchor_time: ctx.chart_timestamp,
          chart_anchor_price: ctx.chart_price,
          drawings_count: state.composerSnap ? state.composerSnap.drawings_count : ctx.drawings_count,
          indicators: state.composerSnap ? state.composerSnap.indicators : ctx.indicators,
          context_snapshot: state.composerMode === 'feature' ? ctx.context_snapshot : null,
        };
        const out = await apiFetch('/posts', { method: 'POST', body: payload });
        closeComposer();
        if (out.post.moderation_state === 'sec_hold') {
          toast('Saved and held for Nigerian SEC educational compliance review. You can edit wording anytime from My Posts.', 6500);
          openHub('mine');
        } else if (out.post.moderation_state === 'unsuggested') {
          toast('Published as Unsuggested (add chart drawings + deeper notes to qualify for Popular).', 5500);
          openHub(state.composerMode === 'feature' ? 'features' : 'symbol');
        } else {
          toast(state.composerMode === 'feature' ? 'Feature request published! Builders review within 7 days.' : 'Published to PROTrader Community!', 4000);
          openHub(state.composerMode === 'feature' ? 'features' : (state.composerMode === 'mind' ? 'symbol' : 'popular'));
        }
      } catch (e) {
        if (e.status === 428) {
          ensureHouseRulesAccepted(() => { btn.disabled = false; });
        } else if (e.status === 422 && e.detail && e.detail.blocking_errors) {
          const pbox = document.getElementById('cmPrecheckBox');
          if (pbox) {
            pbox.className = 'cm-status-bar cm-status-err';
            pbox.innerHTML = e.detail.blocking_errors.map(x => `• ${esc(x.message)}`).join('<br/>');
          }
        } else {
          toast(e.message || 'Could not publish.', 5000);
        }
        btn.disabled = false;
        btn.textContent = mode === 'feature' ? 'Submit Feature Request' : (mode === 'mind' ? 'Post Note' : 'Publish Idea');
      }
    };
  }

  // ── Community Hub Overlay (Feeds, Feature Ideas, Builders' Corner, Staff) ──

  async function openHub(tab, opts) {
    ensureOverlays();
    state.hubOpen = true;
    state.detailPost = null;
    state.profileView = null;
    if (tab) state.activeTab = tab;
    await refreshMe();
    renderHubShell();
    if (opts && opts.postId) {
      await openPostDetail(opts.postId);
      return;
    }
    if (opts && opts.profileHandle) {
      await openProfile(opts.profileHandle);
      return;
    }
    await loadCurrentTab();
  }

  function renderHubShell() {
    const box = document.getElementById('cmHubOverlay');
    if (!box) return;
    const ctx = getActiveChartContext();
    const prof = state.me && state.me.profile;
    const isMod = !!(prof && prof.is_moderator);
    const unread = (state.me && state.me.unread_notifications) || 0;
    const modTotal = state.me && state.me.mod_counts
      ? (state.me.mod_counts.reports + state.me.mod_counts.sec_holds + state.me.mod_counts.appeals)
      : 0;

    const tabs = [
      { id: 'popular', label: 'Popular' },
      { id: 'following', label: 'Following' },
      { id: 'editors', label: "Editors' Picks" },
      { id: 'symbol', label: `${ctx.symbol}` },
      { id: 'features', label: '💡 Feature Ideas' },
      { id: 'builders', label: "🛠 Builders' Corner" },
      { id: 'mine', label: unread > 0 ? `My Posts & Inbox (${unread})` : 'My Posts & Inbox' },
    ];
    if (isMod) {
      tabs.push({ id: 'staff', label: modTotal > 0 ? `🛡 Staff & Mod (${modTotal})` : '🛡 Staff & Mod' });
    }

    box.innerHTML = `
      <div class="cm-shell">
        <div class="cm-hdr">
          <div class="cm-hdr-title">
            <h2>PROTrader Community</h2>
            ${prof ? `<span class="cm-badge cm-b-verified">@${esc(prof.handle)} · ${prof.reputation_score} rep</span>` : '<span class="cm-badge cm-b-neutral">Guest (read-only)</span>'}
          </div>
          <div class="cm-hdr-actions">
            <button type="button" class="cm-btn cm-btn-sm" id="cmHubSuggest">💡 Suggest Feature</button>
            <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" id="cmHubPublish">+ Publish Idea</button>
            <button type="button" class="cm-btn cm-btn-sm" id="cmHubClose">Close</button>
          </div>
        </div>
        <div class="cm-tabs" role="tablist">
          ${tabs.map(t => `<button type="button" class="cm-tab ${state.activeTab === t.id && !state.detailPost && !state.profileView ? 'is-active' : ''}" data-cm-tab="${t.id}">${esc(t.label)}</button>`).join('')}
        </div>
        <div class="cm-body" id="cmHubBody">
          ${state.unavailable ? '<div class="cm-notice">PROTrader Community is temporarily paused. Your live charts, ARIA, Oracle, and trading execution remain completely unaffected.</div>' : '<div class="cm-empty">Loading…</div>'}
        </div>
      </div>
    `;
    box.hidden = false;

    document.getElementById('cmHubClose').onclick = closeHub;
    document.getElementById('cmHubPublish').onclick = () => openComposer('idea');
    document.getElementById('cmHubSuggest').onclick = () => openComposer('feature');
    box.querySelectorAll('[data-cm-tab]').forEach(btn => {
      btn.onclick = () => {
        state.activeTab = btn.getAttribute('data-cm-tab');
        state.detailPost = null;
        state.profileView = null;
        renderHubShell();
        loadCurrentTab();
      };
    });
  }

  async function loadCurrentTab() {
    if (state.unavailable) return;
    const body = document.getElementById('cmHubBody');
    if (!body) return;
    body.innerHTML = '<div class="cm-empty">Loading…</div>';
    try {
      if (state.activeTab === 'staff') {
        await loadStaffWorkspace();
        return;
      }
      const ctx = getActiveChartContext();
      const params = new URLSearchParams({ tab: state.activeTab, limit: '25' });
      if (state.activeTab === 'symbol') params.set('symbol', ctx.symbol);
      if (state.activeTab === 'features') {
        if (state.featureStatus) params.set('status', state.featureStatus);
        params.set('sort', state.featureSort);
      }
      if (state.searchQ.trim()) params.set('q', state.searchQ.trim());

      const res = await apiFetch('/feed?' + params.toString());
      state.feedItems = res.items || [];
      let notifs = null;
      if (state.activeTab === 'mine' && state.me && state.me.signed_in) {
        notifs = await apiFetch('/notifications');
      }
      renderFeedBody(notifs);
    } catch (e) {
      body.innerHTML = `<div class="cm-notice">${esc(e.message || 'Unable to load community feed right now.')}</div>`;
    }
  }

  function renderAuthorBadges(a) {
    const out = [];
    if (a.is_verified) out.push('<span class="cm-badge cm-b-verified" title="Verified Academy member">✓</span>');
    if (a.is_product_team) out.push('<span class="cm-badge cm-b-pt">Product Team</span>');
    else if (a.is_moderator) out.push('<span class="cm-badge cm-b-mod">Mod</span>');
    if (a.shaped_product) out.push('<span class="cm-badge cm-b-shaped">🏆 Shaped the product</span>');
    return out.join('');
  }

  let _activeMseCleanup = null;

  function stopActiveVideoStream() {
    if (_activeMseCleanup) {
      try { _activeMseCleanup(); } catch (_) {}
      _activeMseCleanup = null;
    }
  }

  function detectMseCodec(head, mimeType) {
    const base = String(mimeType || 'video/mp4').split(';')[0].trim().toLowerCase();
    const ascii = (start, len) => {
      let s = '';
      const end = Math.min(head.length, start + len);
      for (let i = start; i < end; i++) s += String.fromCharCode(head[i]);
      return s;
    };
    const findTag = (tag) => {
      const n = tag.length;
      for (let i = 0; i <= head.length - n; i++) {
        let ok = true;
        for (let j = 0; j < n; j++) { if (head[i + j] !== tag.charCodeAt(j)) { ok = false; break; } }
        if (ok) return i;
      }
      return -1;
    };
    if (base === 'video/mp4') {
      const avcIdx = findTag('avcC');
      let vCodec = 'avc1.420028';
      if (avcIdx >= 0 && avcIdx + 8 < head.length) {
        const h2 = (b) => b.toString(16).padStart(2, '0');
        vCodec = `avc1.${h2(head[avcIdx + 5])}${h2(head[avcIdx + 6])}${h2(head[avcIdx + 7])}`;
      }
      const hasMp4a = findTag('mp4a') >= 0;
      const hasOpus = findTag('Opus') >= 0;
      if (hasMp4a) return `video/mp4; codecs="${vCodec}, mp4a.40.2"`;
      if (hasOpus) return `video/mp4; codecs="${vCodec}, opus"`;
      return `video/mp4; codecs="${vCodec}"`;
    }
    if (base === 'video/webm') {
      const sample = ascii(0, Math.min(head.length, 4096));
      const vCodec = sample.includes('V_VP9') ? 'vp9' : (sample.includes('V_VP8') ? 'vp8' : 'vp9');
      const hasOpus = sample.includes('A_OPUS');
      return hasOpus ? `video/webm; codecs="${vCodec}, opus"` : `video/webm; codecs="${vCodec}"`;
    }
    return '';
  }

  function attachInstantVideoPlayer(vidEl, vd) {
    stopActiveVideoStream();
    if (!vidEl || !vd) return;
    const srcUrl = vd.stream_url || vd.video_url;
    if (!srcUrl) return;

    const dur = Number(vd.duration_sec) || 0;
    const ts = Number(vd.trim_start_sec) || 0;
    const te = Number(vd.trim_end_sec) || 0;
    const hasTrimStart = ts > 0.5;
    const hasTrimEnd = te > 0 && dur > 0 && te < dur - 0.5;
    if (hasTrimStart) {
      vidEl.addEventListener('loadedmetadata', () => {
        try { if (vidEl.currentTime < ts) vidEl.currentTime = ts; } catch (_) {}
      }, { once: true });
    }
    if (hasTrimEnd) {
      vidEl.addEventListener('timeupdate', () => {
        if (vidEl.currentTime >= te) { try { vidEl.pause(); } catch (_) {} }
      });
    }

    const fallbackDirect = () => {
      if (!document.contains(vidEl)) return;
      if (vidEl.getAttribute('src') !== srcUrl) {
        vidEl.src = srcUrl;
        try { vidEl.load(); } catch (_) {}
      }
    };

    const MS = typeof window !== 'undefined' ? window.MediaSource : null;
    if (!MS || typeof fetch !== 'function' || typeof ReadableStream === 'undefined') {
      fallbackDirect();
      return;
    }

    const ctrl = new AbortController();
    let objectUrl = '';
    let aborted = false;
    const cleanup = () => {
      if (aborted) return;
      aborted = true;
      try { ctrl.abort(); } catch (_) {}
      if (objectUrl) { try { URL.revokeObjectURL(objectUrl); } catch (_) {} objectUrl = ''; }
    };
    _activeMseCleanup = cleanup;

    (async () => {
      try {
        const res = await fetch(srcUrl, { mode: 'cors', signal: ctrl.signal });
        if (!res.ok || !res.body) { fallbackDirect(); return; }
        const reader = res.body.getReader();
        const pending = [];
        let buffered = 0;
        let eof = false;
        while (buffered < 65536 && !eof) {
          const { done, value } = await reader.read();
          if (done) { eof = true; break; }
          if (value && value.byteLength) { pending.push(value); buffered += value.byteLength; }
        }
        if (aborted || !document.contains(vidEl) || !buffered) { cleanup(); return; }

        const head = new Uint8Array(Math.min(buffered, 65536));
        let off = 0;
        for (let i = 0; i < pending.length && off < head.length; i++) {
          const take = Math.min(pending[i].byteLength, head.length - off);
          head.set(pending[i].subarray(0, take), off);
          off += take;
        }
        const codec = detectMseCodec(head, vd.mime_type);
        if (!codec || !MS.isTypeSupported(codec)) {
          try { await reader.cancel(); } catch (_) {}
          fallbackDirect();
          return;
        }

        const ms = new MS();
        objectUrl = URL.createObjectURL(ms);
        vidEl.src = objectUrl;
        await new Promise((resolve, reject) => {
          ms.addEventListener('sourceopen', resolve, { once: true });
          ms.addEventListener('error', reject, { once: true });
          setTimeout(() => reject(new Error('sourceopen timeout')), 4000);
        });
        if (aborted || !document.contains(vidEl)) { cleanup(); return; }

        const sb = ms.addSourceBuffer(codec);
        if (dur > 0) {
          try { ms.duration = dur; } catch (_) {}
        }
        const waitUpdate = () => sb.updating
          ? new Promise(r => sb.addEventListener('updateend', r, { once: true }))
          : Promise.resolve();
        const appendChunk = async (chunk) => {
          if (aborted || !document.contains(vidEl) || ms.readyState !== 'open') return false;
          await waitUpdate();
          try {
            sb.appendBuffer(chunk);
            await waitUpdate();
            return true;
          } catch (_) {
            return false;
          }
        };

        const concat = (arr) => {
          if (arr.length === 1) return arr[0];
          const total = arr.reduce((a, b) => a + b.byteLength, 0);
          const out = new Uint8Array(total);
          let p = 0;
          for (let i = 0; i < arr.length; i++) { out.set(arr[i], p); p += arr[i].byteLength; }
          return out;
        };

        if (!(await appendChunk(concat(pending)))) { fallbackDirect(); return; }
        pending.length = 0;

        let batch = [];
        let batchBytes = 0;
        const BATCH_TARGET = 512 * 1024;
        while (!eof && !aborted && document.contains(vidEl)) {
          const { done, value } = await reader.read();
          if (done) { eof = true; break; }
          if (!value || !value.byteLength) continue;
          batch.push(value);
          batchBytes += value.byteLength;
          if (batchBytes >= BATCH_TARGET) {
            const ok = await appendChunk(concat(batch));
            batch = [];
            batchBytes = 0;
            if (!ok) break;
          }
        }
        if (batch.length && !aborted && document.contains(vidEl)) {
          await appendChunk(concat(batch));
        }
        if (!aborted && ms.readyState === 'open') {
          await waitUpdate();
          try { ms.endOfStream(); } catch (_) {}
        }
      } catch (err) {
        if (!aborted && err && err.name !== 'AbortError') fallbackDirect();
      }
    })();
  }

  function renderPostCard(p) {
    if (p.post_type === 'feature') {
      const fm = p.feature || {};
      const st = fm.status || 'new';
      return `
        <article class="cm-card" data-post-id="${esc(p.id)}">
          <div class="cm-feature-row">
            <button type="button" class="cm-vote-col ${p.viewer_voted ? 'is-voted' : ''}" data-cm-vote="${esc(p.id)}" title="One upvote per trader">
              <span>▲</span><span>${p.votes_count}</span>
            </button>
            <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:7px">
              <div class="cm-card-hdr">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span class="cm-badge cm-b-status-${esc(st)}">${esc(statusLabel(st))}</span>
                  <button type="button" class="cm-author-btn" data-cm-profile="${esc(p.author.handle)}">@${esc(p.author.handle)} ${renderAuthorBadges(p.author)}</button>
                  <span>· ${relTime(p.created_at)}</span>
                  ${p.symbol ? `<span>· ${esc(p.symbol)}</span>` : ''}
                </div>
                <button type="button" class="cm-btn cm-btn-sm" data-cm-report="${esc(p.id)}" title="Report">⚑</button>
              </div>
              <div class="cm-card-title" data-cm-open="${esc(p.id)}">${esc(p.title)}</div>
              <div class="cm-card-body">${esc(p.body.length > 260 ? p.body.slice(0, 260) + '…' : p.body)}</div>
              ${fm.official_response ? `
                <div class="cm-official-box">
                  <strong>📌 Official Response · @${esc(fm.official_response.author_handle)}</strong> <span class="cm-badge cm-b-pt">Product Team</span>
                  <div style="margin-top:4px">${esc(fm.official_response.body)}</div>
                </div>` : ''}
              <div class="cm-card-foot">
                <div class="cm-card-actions">
                  <button type="button" class="cm-btn cm-btn-sm" data-cm-open="${esc(p.id)}">💬 ${p.comments_count} Comments</button>
                  ${p.snapshot ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-open="${esc(p.id)}">🖼 Snapshot attached</button>` : ''}
                  <button type="button" class="cm-btn cm-btn-sm" data-cm-share="${esc(p.url)}">🔗 Share</button>
                </div>
                <button type="button" class="cm-btn cm-btn-sm" data-cm-open="${esc(p.id)}">Details →</button>
              </div>
            </div>
          </div>
        </article>`;
    }

    const isShipped = p.post_type === 'builder_update';
    const dirCls = p.direction === 'long' ? 'cm-b-long' : (p.direction === 'short' ? 'cm-b-short' : 'cm-b-neutral');
    const secBadge = p.moderation_state === 'sec_hold'
      ? '<span class="cm-badge cm-b-sec">⏳ Held: NG SEC Compliance Review</span>'
      : (p.moderation_state === 'unsuggested' ? '<span class="cm-badge cm-b-neutral">Unsuggested</span>' : '');

    return `
      <article class="cm-card ${isShipped ? 'cm-card-shipped' : ''}" data-post-id="${esc(p.id)}">
        <div class="cm-card-hdr">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <button type="button" class="cm-author-btn" data-cm-profile="${esc(p.author.handle)}">${esc(p.author.display_name)} <span style="color:var(--tx-3);font-weight:500">@${esc(p.author.handle)}</span> ${renderAuthorBadges(p.author)}</button>
            <span>· ${relTime(p.created_at)}</span>
          </div>
          <div style="display:flex;align-items:center;gap:5px">
            ${p.video ? '<span class="cm-badge cm-b-video">🎬 VIDEO</span>' : ''}
            ${p.post_type === 'idea' ? `<span class="cm-badge ${dirCls}">${esc(p.direction.toUpperCase())}</span>` : ''}
            ${p.post_type === 'mind' ? '<span class="cm-badge cm-b-neutral">MIND</span>' : ''}
            ${isShipped ? '<span class="cm-badge cm-b-status-shipped">🎉 YOU ASKED, WE BUILT</span>' : ''}
            ${p.is_editors_pick ? '<span class="cm-badge cm-b-shaped">★ Pick</span>' : ''}
            ${secBadge}
          </div>
        </div>
        ${p.symbol ? `<div style="font-size:12px;color:var(--tx-3);display:flex;align-items:center;justify-content:space-between"><span><strong>${esc(p.symbol)}</strong> ${p.timeframe ? '· ' + esc(p.timeframe.toUpperCase()) : ''}</span>${p.updates_count ? `<span>${p.updates_count} update(s)</span>` : ''}</div>` : ''}
        ${p.video ? (() => {
          const vd = p.video;
          const dur = Math.max(0, Math.round(Number(vd.trim_end_sec > vd.trim_start_sec ? (vd.trim_end_sec - vd.trim_start_sec) : vd.duration_sec) || 0));
          const durTxt = `${String(Math.floor(dur / 60)).padStart(2, '0')}:${String(dur % 60).padStart(2, '0')}`;
          const poster = vd.poster_url || (p.snapshot && p.snapshot.image_url) || '';
          return `<div class="cm-vid-thumb" data-cm-open="${esc(p.id)}">${poster ? `<img src="${esc(poster)}" alt="${esc(p.title || p.symbol)}" loading="lazy"/>` : ''}<span class="cm-vid-play" aria-hidden="true">▶</span><span class="cm-vid-dur">${durTxt}</span></div>`;
        })() : (p.snapshot ? `<img class="cm-snap-thumb" src="${esc(p.snapshot.image_url)}" alt="${esc(p.title || p.symbol)}" data-cm-open="${esc(p.id)}" loading="lazy"/>` : '')}
        ${p.title ? `<div class="cm-card-title" data-cm-open="${esc(p.id)}">${esc(p.title)}</div>` : ''}
        <div class="cm-card-body">${esc(p.body.length > 260 ? p.body.slice(0, 260) + '…' : p.body)}</div>
        ${p.post_type === 'idea' ? '<div class="cm-disclaimer">⚠ Educational market analysis only — not financial advice.</div>' : ''}
        <div class="cm-card-foot">
          <div class="cm-card-actions">
            <button type="button" class="cm-btn cm-btn-sm ${p.viewer_voted ? 'cm-btn-voted' : ''}" data-cm-vote="${esc(p.id)}">👍 ${p.votes_count}</button>
            <button type="button" class="cm-btn cm-btn-sm" data-cm-open="${esc(p.id)}">💬 ${p.comments_count}</button>
            <button type="button" class="cm-btn cm-btn-sm" data-cm-share="${esc(p.unlisted_url || p.url)}">🔗 Share</button>
            <button type="button" class="cm-btn cm-btn-sm" data-cm-report="${esc(p.id)}" title="Report">⚑</button>
          </div>
          <button type="button" class="cm-btn cm-btn-sm" data-cm-open="${esc(p.id)}">Open →</button>
        </div>
      </article>`;
  }

  function renderFeedBody(notifs) {
    const body = document.getElementById('cmHubBody');
    if (!body) return;
    const ctx = getActiveChartContext();
    let headerHtml = '';

    if (state.activeTab === 'features') {
      const statuses = ['', 'new', 'under_review', 'planned', 'in_progress', 'shipped', 'not_planned'];
      headerHtml = `
        <div class="cm-toolbar">
          <div class="cm-chips">
            ${statuses.map(s => `<button type="button" class="cm-chip ${state.featureStatus === s ? 'is-on' : ''}" data-cm-fstatus="${s}">${s ? statusLabel(s) : 'All Statuses'}</button>`).join('')}
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <select class="cm-select" id="cmFeatSort" style="width:auto;padding:5px 9px;font-size:12.5px">
              <option value="top" ${state.featureSort === 'top' ? 'selected' : ''}>Top Voted</option>
              <option value="trending" ${state.featureSort === 'trending' ? 'selected' : ''}>Trending</option>
              <option value="new" ${state.featureSort === 'new' ? 'selected' : ''}>Newest</option>
            </select>
            <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" id="cmFeatNew">+ Suggest Feature</button>
          </div>
        </div>
        <div class="cm-notice" style="font-size:12.5px"><strong>Talk to the builders:</strong> Every feature request gets a Product Team response within <strong>7 days</strong>. Authors of shipped requests earn the <strong>🏆 Shaped the product</strong> badge.</div>`;
    } else if (state.activeTab === 'symbol') {
      headerHtml = `
        <div class="cm-toolbar">
          <div style="display:flex;align-items:center;gap:8px">
            <strong>${esc(ctx.symbol)} Community Stream</strong>
            <button type="button" class="cm-btn cm-btn-sm" id="cmFollowSymBtn">+ Follow ${esc(ctx.symbol)}</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="cm-btn cm-btn-sm" id="cmSymVideo">🎬 Record Video</button>
            <button type="button" class="cm-btn cm-btn-sm" id="cmSymMind">💬 Speak your mind</button>
            <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" id="cmSymIdea">📈 Publish ${esc(ctx.symbol)} Idea</button>
          </div>
        </div>`;
    } else if (state.activeTab === 'builders') {
      headerHtml = `
        <div class="cm-notice">
          <strong>🛠 Builders' Corner</strong> — Release notes, roadmap milestones, and <strong>"You asked, we built"</strong> cards straight from the PROTrader Product Team.
        </div>`;
    } else if (state.activeTab === 'mine' && notifs) {
      headerHtml = `
        <div class="cm-card" style="margin-bottom:14px">
          <div class="cm-card-hdr">
            <strong>Notifications (${notifs.unread} unread)</strong>
            ${notifs.unread > 0 ? '<button type="button" class="cm-btn cm-btn-sm" id="cmMarkRead">Mark all read</button>' : ''}
          </div>
          ${notifs.items.length ? notifs.items.slice(0, 8).map(n => `
            <div style="padding:7px 0;border-top:1px solid var(--bd-1);font-size:12.5px;display:flex;justify-content:space-between;gap:8px">
              <div><strong style="${n.is_read ? 'font-weight:500;color:var(--tx-2)' : ''}">${esc(n.title)}</strong><div style="color:var(--tx-3);font-size:12px">${esc(n.body)}</div></div>
              <span style="color:var(--tx-3);white-space:nowrap;font-size:11.5px">${relTime(n.created_at)}</span>
            </div>`).join('') : '<div style="color:var(--tx-3);font-size:12.5px">No notifications yet.</div>'}
        </div>`;
    } else {
      headerHtml = `
        <div class="cm-toolbar">
          <input class="cm-input" id="cmSearchInput" placeholder="Search ideas, symbols, or feature requests…" value="${esc(state.searchQ)}" style="max-width:340px"/>
          <span style="font-size:12px;color:var(--tx-3)">Educational analysis only · Academy-verified authors</span>
        </div>`;
    }

    const useList = state.activeTab === 'features' || state.activeTab === 'builders' || state.activeTab === 'mine';
    const itemsHtml = state.feedItems.length
      ? `<div class="${useList ? 'cm-list' : 'cm-grid'}">${state.feedItems.map(renderPostCard).join('')}</div>`
      : `<div class="cm-empty">${state.activeTab === 'following' ? 'Follow traders or symbols to build your custom Following feed.' : 'No posts here yet — be the first to publish from your chart!'}</div>`;

    body.innerHTML = headerHtml + itemsHtml;
    wireFeedInteractions(body);
  }

  function wireFeedInteractions(root) {
    const search = document.getElementById('cmSearchInput');
    if (search) {
      let t = 0;
      search.addEventListener('input', () => {
        state.searchQ = search.value;
        clearTimeout(t);
        t = setTimeout(loadCurrentTab, 320);
      });
    }
    root.querySelectorAll('[data-cm-fstatus]').forEach(b => {
      b.onclick = () => { state.featureStatus = b.getAttribute('data-cm-fstatus'); loadCurrentTab(); };
    });
    const fsort = document.getElementById('cmFeatSort');
    if (fsort) fsort.onchange = () => { state.featureSort = fsort.value; loadCurrentTab(); };
    const fnew = document.getElementById('cmFeatNew');
    if (fnew) fnew.onclick = () => openComposer('feature');
    const symVid = document.getElementById('cmSymVideo');
    if (symVid) symVid.onclick = () => { if (window.VIDEO_STUDIO) window.VIDEO_STUDIO.open(); };
    const symMind = document.getElementById('cmSymMind');
    if (symMind) symMind.onclick = () => openComposer('mind');
    const symIdea = document.getElementById('cmSymIdea');
    if (symIdea) symIdea.onclick = () => openComposer('idea');
    const followSym = document.getElementById('cmFollowSymBtn');
    if (followSym) {
      followSym.onclick = async () => {
        if (!requireSignedIn('follow symbols')) return;
        try {
          const r = await apiFetch('/follow', { method: 'POST', body: { target_type: 'symbol', target_key: getActiveChartContext().symbol } });
          followSym.textContent = r.following ? `✓ Following ${r.target_key}` : `+ Follow ${r.target_key}`;
          toast(r.following ? `Following ${r.target_key} ideas` : `Unfollowed ${r.target_key}`);
        } catch (e) { toast(e.message); }
      };
    }
    const markRead = document.getElementById('cmMarkRead');
    if (markRead) {
      markRead.onclick = async () => {
        await apiFetch('/notifications/read', { method: 'POST' });
        await refreshMe();
        loadCurrentTab();
      };
    }

    root.querySelectorAll('[data-cm-vote]').forEach(btn => {
      btn.onclick = async () => {
        if (!requireSignedIn('vote or like')) return;
        const id = btn.getAttribute('data-cm-vote');
        try {
          const r = await apiFetch(`/posts/${encodeURIComponent(id)}/vote`, { method: 'POST' });
          if (state.detailPost && state.detailPost.id === id) {
            openPostDetail(id);
          } else {
            loadCurrentTab();
          }
        } catch (e) { toast(e.message); }
      };
    });

    root.querySelectorAll('[data-cm-open]').forEach(el => {
      el.onclick = () => openPostDetail(el.getAttribute('data-cm-open'));
    });
    root.querySelectorAll('[data-cm-profile]').forEach(el => {
      el.onclick = () => openProfile(el.getAttribute('data-cm-profile'));
    });
    root.querySelectorAll('[data-cm-share]').forEach(el => {
      el.onclick = async () => {
        const u = window.location.origin + el.getAttribute('data-cm-share');
        try { await navigator.clipboard.writeText(u); toast('Shareable link copied: ' + el.getAttribute('data-cm-share'), 3000); }
        catch (_) { toast(u, 4500); }
      };
    });
    root.querySelectorAll('[data-cm-report]').forEach(el => {
      el.onclick = () => openReportDialog('post', el.getAttribute('data-cm-report'));
    });
  }

  // ── Post Detail View (Comments, Timeline Updates, Staff Controls) ──────────

  async function openPostDetail(postId) {
    const body = document.getElementById('cmHubBody');
    if (!body) return;
    body.innerHTML = '<div class="cm-empty">Loading post…</div>';
    try {
      const p = await apiFetch(`/posts/${encodeURIComponent(postId)}`);
      state.detailPost = p;
      const prof = state.me && state.me.profile;
      const isAuthor = !!(prof && prof.user_id === p.author.user_id);
      const isMod = !!(prof && prof.is_moderator);
      const isAdmin = !!(prof && prof.is_admin);
      const isPT = !!(prof && prof.is_product_team);
      const fm = p.feature || null;

      body.innerHTML = `
        <div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <button type="button" class="cm-btn cm-btn-sm" id="cmBackFeed">← Back to Feed</button>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="cm-btn cm-btn-sm" data-cm-share="${esc(p.unlisted_url || p.url)}">🔗 Copy Share Link</button>
            <a class="cm-btn cm-btn-sm" href="${esc(p.unlisted_url || p.url)}" target="_blank" rel="noopener">Open Public Page ↗</a>
            ${isMod && p.post_type === 'idea' ? `<button type="button" class="cm-btn cm-btn-sm" id="cmTogglePick">${p.is_editors_pick ? 'Remove Pick' : "★ Editors' Pick"}</button>` : ''}
            ${isMod && p.post_type !== 'feature' ? `<button type="button" class="cm-btn cm-btn-sm" id="cmPromoteBtn">💡 Promote to Feature Request</button>` : ''}
            ${(isAuthor || isMod) ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-danger" id="cmDeletePost">Delete</button>` : ''}
          </div>
        </div>

        ${p.moderation_state === 'sec_hold' ? `
          <div class="cm-status-bar cm-status-warn" style="margin-bottom:12px">
            <strong>⏳ Held for Nigerian SEC Educational Compliance Review:</strong>
            This post is visible only to you and Admins. Edit wording to remove return promises or off-platform solicitations to re-submit cleanly.
          </div>` : ''}

        <div class="cm-card">
          <div class="cm-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <button type="button" class="cm-author-btn" data-cm-profile="${esc(p.author.handle)}">${esc(p.author.display_name)} (@${esc(p.author.handle)}) ${renderAuthorBadges(p.author)}</button>
              <span>· ${relTime(p.created_at)}</span>
              ${p.symbol ? `<span>· <strong>${esc(p.symbol)}</strong> ${esc(p.timeframe.toUpperCase())}</span>` : ''}
            </div>
            <div style="display:flex;gap:6px">
              ${p.post_type === 'idea' ? `<span class="cm-badge ${p.direction === 'long' ? 'cm-b-long' : (p.direction === 'short' ? 'cm-b-short' : 'cm-b-neutral')}">${esc(p.direction.toUpperCase())}</span>` : ''}
              ${fm ? `<span class="cm-badge cm-b-status-${esc(fm.status)}">${esc(statusLabel(fm.status))}</span>` : ''}
            </div>
          </div>
          ${p.title ? `<h3 style="font-size:18px;line-height:1.35">${esc(p.title)}</h3>` : ''}
          ${p.video ? (() => {
            const vd = p.video;
            const srcUrl = vd.stream_url || vd.video_url;
            const poster = vd.poster_url || (p.snapshot && p.snapshot.image_url) || '';
            const layoutLbl = vd.layout_mode === 'side' ? 'Side-by-Side Split' : (vd.layout_mode === 'vertical' ? 'Vertical 9:16' : 'Floating Corner Cam');
            return `<div style="display:flex;flex-direction:column;gap:6px"><video id="cmDetailVideo" class="cm-vid-player" controls playsinline preload="auto" data-src="${esc(srcUrl)}" ${poster ? `poster="${esc(poster)}"` : ''}></video><div style="font-size:11.5px;color:var(--tx-3);display:flex;gap:10px;flex-wrap:wrap"><span>🎬 ${layoutLbl}</span><span>${vd.privacy_shield ? '🛡 P&L Hidden' : '👁 Live P&L Shown'}</span></div></div>`;
          })() : (p.snapshot ? `<img src="${esc(p.snapshot.image_url)}" alt="${esc(p.title || p.symbol)}" style="width:100%;border-radius:10px;border:1px solid var(--bd-1)"/>` : '')}
          <div class="cm-card-body" style="font-size:14px;color:var(--tx-1)">${esc(p.body)}</div>
          ${p.post_type === 'idea' ? '<div class="cm-disclaimer">⚠ Educational market analysis only — not financial advice or an investment solicitation.</div>' : ''}
          <div class="cm-card-foot">
            <div class="cm-card-actions">
              <button type="button" class="cm-btn cm-btn-sm ${p.viewer_voted ? 'cm-btn-voted' : ''}" data-cm-vote="${esc(p.id)}">${p.post_type === 'feature' ? '▲ Upvote' : '👍 Like'} (${p.votes_count})</button>
              ${!isAuthor ? `<button type="button" class="cm-btn cm-btn-sm" id="cmFollowAuthor">${p.viewer_following_author ? '✓ Following Author' : '+ Follow Author'}</button>` : ''}
              <button type="button" class="cm-btn cm-btn-sm" data-cm-report="${esc(p.id)}">⚑ Report</button>
            </div>
          </div>
        </div>

        ${fm && isAdmin ? `
          <div class="cm-card" style="margin-top:12px">
            <strong style="font-size:13px">🛠 Product Team Feature Controls</strong>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <select class="cm-select" id="cmFeatStSel" style="width:auto">
                ${['new', 'under_review', 'planned', 'in_progress', 'not_planned'].map(s => `<option value="${s}" ${fm.status === s ? 'selected' : ''}>${statusLabel(s)}</option>`).join('')}
              </select>
              <input class="cm-input" id="cmFeatStNote" placeholder="Status note (required for Not Planned)" style="flex:1;min-width:200px"/>
              <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" id="cmFeatStSave">Update Status</button>
              ${fm.status !== 'shipped' ? '<button type="button" class="cm-btn cm-btn-sm" id="cmFeatShipBtn">🚀 Ship &amp; Publish Changelog</button>' : ''}
            </div>
          </div>` : ''}

        ${p.post_type === 'idea' && (isAuthor || (p.updates && p.updates.length)) ? `
          <div class="cm-card" style="margin-top:12px">
            <strong style="font-size:13.5px">Timeline Updates (${(p.updates || []).length})</strong>
            ${(p.updates || []).map(u => `
              <div style="padding:10px;border-left:3px solid var(--blue);background:var(--bg-2);border-radius:0 8px 8px 0">
                <div style="font-size:12px;color:var(--tx-3);margin-bottom:4px"><strong>${esc(statusLabel(u.update_type))}</strong> · ${relTime(u.created_at)}</div>
                <div style="font-size:13px">${esc(u.body)}</div>
                ${u.snapshot ? `<img src="${esc(u.snapshot.image_url)}" alt="Update snapshot" style="width:100%;max-height:260px;object-fit:contain;margin-top:8px;border-radius:6px"/>` : ''}
              </div>`).join('')}
            ${isAuthor ? `
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
                <select class="cm-select" id="cmUpdType" style="width:auto">
                  <option value="active">Active</option>
                  <option value="target_hit">Target hit</option>
                  <option value="stopped_out">Stopped out</option>
                  <option value="news_impact">News impact</option>
                </select>
                <input class="cm-input" id="cmUpdBody" placeholder="Post an immutable update with a fresh chart snapshot…" style="flex:1;min-width:200px"/>
                <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" id="cmUpdSend">Add Update</button>
              </div>` : ''}
          </div>` : ''}

        <div class="cm-card" style="margin-top:12px">
          <strong style="font-size:13.5px">Discussion (${(p.comments || []).length})</strong>
          <div style="margin-bottom:8px">
            <textarea class="cm-textarea" id="cmCommentBody" rows="2" placeholder="Add a constructive comment or question…"></textarea>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;gap:8px;flex-wrap:wrap">
              ${isPT ? '<label class="cm-check-row" style="margin:0"><input type="checkbox" id="cmOfficialChk"/><span>Pin as official Product Team response</span></label>' : '<span></span>'}
              <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" id="cmCommentSend">Post Comment</button>
            </div>
          </div>
          ${(p.comments || []).length ? p.comments.map(c => `
            <div class="cm-comment ${c.parent_comment_id ? 'is-reply' : ''} ${c.is_official_reply ? 'is-official' : ''}">
              <div class="cm-card-hdr" style="margin-bottom:4px">
                <button type="button" class="cm-author-btn" data-cm-profile="${esc(c.author.handle)}">@${esc(c.author.handle)} ${renderAuthorBadges(c.author)}</button>
                <span>${c.is_official_reply ? '📌 Official Response · ' : ''}${relTime(c.created_at)}</span>
              </div>
              <div style="font-size:13px;line-height:1.5;white-space:pre-wrap">${esc(c.body)}</div>
              ${isMod ? `<div style="margin-top:6px"><button type="button" class="cm-btn cm-btn-sm" data-cm-promote-cmt="${esc(c.id)}">💡 Promote comment to Feature Request</button></div>` : ''}
            </div>`).join('') : '<div style="color:var(--tx-3);font-size:12.5px">No comments yet.</div>'}
        </div>
      `;

      wireFeedInteractions(body);
      const vidEl = document.getElementById('cmDetailVideo');
      if (vidEl && p.video) attachInstantVideoPlayer(vidEl, p.video);
      document.getElementById('cmBackFeed').onclick = () => { stopActiveVideoStream(); state.detailPost = null; renderHubShell(); loadCurrentTab(); };

      const followA = document.getElementById('cmFollowAuthor');
      if (followA) {
        followA.onclick = async () => {
          if (!requireSignedIn('follow traders')) return;
          const r = await apiFetch('/follow', { method: 'POST', body: { target_type: 'user', target_key: String(p.author.user_id) } });
          followA.textContent = r.following ? '✓ Following Author' : '+ Follow Author';
        };
      }
      const delBtn = document.getElementById('cmDeletePost');
      if (delBtn) {
        delBtn.onclick = async () => {
          if (!confirm('Delete this post?')) return;
          await apiFetch(`/posts/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
          toast('Post deleted.');
          state.detailPost = null;
          renderHubShell();
          loadCurrentTab();
        };
      }
      const pickBtn = document.getElementById('cmTogglePick');
      if (pickBtn) {
        pickBtn.onclick = async () => {
          await apiFetch('/mod/actions', {
            method: 'POST',
            body: { target_type: 'post', target_id: p.id, action: p.is_editors_pick ? 'unpick_editors' : 'editors_pick', reason: "Curated Editors' Pick toggle" },
          });
          toast("Updated Editors' Pick status.");
          openPostDetail(p.id);
        };
      }
      const promBtn = document.getElementById('cmPromoteBtn');
      if (promBtn) {
        promBtn.onclick = async () => {
          const title = prompt('Title for the new Feature Request (original author will be credited):', p.title || '');
          if (!title || title.trim().length < 6) return;
          const created = await apiFetch('/promote-to-feature', { method: 'POST', body: { source_type: 'post', source_id: p.id, title: title.trim() } });
          toast('Promoted to Feature Request!', 3500);
          openPostDetail(created.id);
        };
      }
      body.querySelectorAll('[data-cm-promote-cmt]').forEach(b => {
        b.onclick = async () => {
          const cid = b.getAttribute('data-cm-promote-cmt');
          const title = prompt('Feature Request title (commenter will be credited):');
          if (!title || title.trim().length < 6) return;
          const created = await apiFetch('/promote-to-feature', { method: 'POST', body: { source_type: 'comment', source_id: cid, title: title.trim() } });
          toast('Comment promoted to Feature Request!', 3500);
          openPostDetail(created.id);
        };
      });
      const stSave = document.getElementById('cmFeatStSave');
      if (stSave) {
        stSave.onclick = async () => {
          try {
            await apiFetch(`/features/${encodeURIComponent(p.id)}/status`, {
              method: 'POST',
              body: { status: document.getElementById('cmFeatStSel').value, note: document.getElementById('cmFeatStNote').value.trim() },
            });
            toast('Feature status updated & voters notified.');
            openPostDetail(p.id);
          } catch (e) { toast(e.message, 5000); }
        };
      }
      const shipBtn = document.getElementById('cmFeatShipBtn');
      if (shipBtn) {
        shipBtn.onclick = async () => {
          const ver = prompt('Release version tag (e.g. v106):', 'v106');
          if (!ver) return;
          const sum = prompt('Release summary for "You asked, we built" card & voter notification:');
          if (!sum || sum.trim().length < 10) return;
          try {
            const r = await apiFetch(`/features/${encodeURIComponent(p.id)}/ship`, {
              method: 'POST',
              body: { version_tag: ver.trim(), summary_md: sum.trim() },
            });
            toast(`Shipped! Notified ${r.notified_count} voter(s)/commenter(s) & published changelog.`, 5000);
            openPostDetail(p.id);
          } catch (e) { toast(e.message, 5000); }
        };
      }
      const updSend = document.getElementById('cmUpdSend');
      if (updSend) {
        updSend.onclick = async () => {
          const txt = document.getElementById('cmUpdBody').value.trim();
          if (txt.length < 5) { toast('Write a brief update first.'); return; }
          try {
            let sid = null;
            try {
              const ls = await captureChartSnapshot({ stripOrders: true });
              const up = await uploadSnapshot(ls, 'public');
              sid = up.id;
            } catch (_) {}
            await apiFetch(`/posts/${encodeURIComponent(p.id)}/updates`, {
              method: 'POST',
              body: { update_type: document.getElementById('cmUpdType').value, body: txt, snapshot_id: sid },
            });
            toast('Idea timeline update posted & followers notified.');
            openPostDetail(p.id);
          } catch (e) { toast(e.message, 5000); }
        };
      }
      document.getElementById('cmCommentSend').onclick = async () => {
        if (!requireSignedIn('comment')) return;
        const txt = document.getElementById('cmCommentBody').value.trim();
        if (txt.length < 2) return;
        try {
          await apiFetch(`/posts/${encodeURIComponent(p.id)}/comments`, {
            method: 'POST',
            body: {
              body: txt,
              is_official_reply: !!(document.getElementById('cmOfficialChk') && document.getElementById('cmOfficialChk').checked),
            },
          });
          openPostDetail(p.id);
        } catch (e) {
          if (e.status === 428) ensureHouseRulesAccepted(() => {});
          else toast(e.message, 5000);
        }
      };
    } catch (e) {
      body.innerHTML = `<div class="cm-notice">${esc(e.message || 'Post not found.')}</div>`;
    }
  }

  // ── Trader Profile View ────────────────────────────────────────────────────

  async function openProfile(handle) {
    const body = document.getElementById('cmHubBody');
    if (!body) return;
    body.innerHTML = '<div class="cm-empty">Loading profile…</div>';
    try {
      const p = await apiFetch(`/profiles/${encodeURIComponent(handle)}`);
      state.profileView = p;
      const isMe = !!(state.me && state.me.profile && state.me.profile.user_id === p.user_id);
      body.innerHTML = `
        <div style="margin-bottom:12px"><button type="button" class="cm-btn cm-btn-sm" id="cmProfBack">← Back</button></div>
        <div class="cm-card">
          <div class="cm-card-hdr">
            <div>
              <h3 style="font-size:18px;display:flex;align-items:center;gap:6px;flex-wrap:wrap">${esc(p.display_name)} <span style="color:var(--tx-3);font-size:14px;font-weight:500">@${esc(p.handle)}</span> ${renderAuthorBadges(p)}</h3>
              <p style="margin-top:6px;color:var(--tx-2);font-size:13.5px">${esc(p.bio || 'PROTrader Academy member.')}</p>
            </div>
            ${!isMe ? `
              <div style="display:flex;gap:6px">
                <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" id="cmProfFollow">${p.is_following ? '✓ Following' : '+ Follow'}</button>
                <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" id="cmProfBlock">${p.is_blocked ? 'Unblock' : 'Block'}</button>
              </div>` : ''}
          </div>
          <div style="display:flex;gap:18px;flex-wrap:wrap;font-size:13px;padding-top:8px;border-top:1px solid var(--bd-1)">
            <span><strong>${p.reputation_score}</strong> Reputation</span>
            <span><strong>${p.followers_count || 0}</strong> Followers</span>
            <span><strong>${p.following_count || 0}</strong> Following</span>
            <span><strong>${p.ideas_count || 0}</strong> Ideas</span>
            <span><strong>${p.shaped_product_count || 0}</strong> Shipped Features</span>
          </div>
        </div>
      `;
      document.getElementById('cmProfBack').onclick = () => { state.profileView = null; renderHubShell(); loadCurrentTab(); };
      const fb = document.getElementById('cmProfFollow');
      if (fb) fb.onclick = async () => {
        if (!requireSignedIn('follow traders')) return;
        const r = await apiFetch('/follow', { method: 'POST', body: { target_type: 'user', target_key: String(p.user_id) } });
        fb.textContent = r.following ? '✓ Following' : '+ Follow';
      };
      const bb = document.getElementById('cmProfBlock');
      if (bb) bb.onclick = async () => {
        if (!requireSignedIn('block users')) return;
        const r = await apiFetch(`/block/${p.user_id}`, { method: 'POST' });
        toast(r.blocked ? `Blocked @${p.handle}` : `Unblocked @${p.handle}`);
        openProfile(handle);
      };
    } catch (e) {
      body.innerHTML = `<div class="cm-notice">${esc(e.message)}</div>`;
    }
  }

  // ── Report Dialog ──────────────────────────────────────────────────────────

  function openReportDialog(targetType, targetId) {
    if (!requireSignedIn('report content')) return;
    ensureOverlays();
    const box = document.getElementById('cmAuxOverlay');
    box.innerHTML = `
      <div class="cm-shell cm-modal-sm">
        <div class="cm-hdr">
          <div class="cm-hdr-title"><h2>Report Content</h2></div>
          <button type="button" class="cm-btn cm-btn-sm" id="cmRepClose">Close</button>
        </div>
        <div class="cm-body">
          <div class="cm-field">
            <label for="cmRepReason">Reason</label>
            <select class="cm-select" id="cmRepReason">
              <option value="promised_returns_sec">Promises guaranteed returns (Nigerian SEC risk)</option>
              <option value="scam_or_signal_selling">Scam, paid signals, or account management solicitation</option>
              <option value="self_promo_link">Self-promotion or external Telegram/WhatsApp link</option>
              <option value="spam_or_low_effort">Spam or low-effort post</option>
              <option value="harassment">Harassment or disrespectful behavior</option>
              <option value="plagiarism">Plagiarism</option>
              <option value="manipulation">Vote/reputation manipulation</option>
              <option value="other">Other House Rules violation</option>
            </select>
          </div>
          <div class="cm-field">
            <label for="cmRepNotes">Additional details (optional)</label>
            <textarea class="cm-textarea" id="cmRepNotes" rows="3" maxlength="500"></textarea>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button type="button" class="cm-btn" id="cmRepCancel">Cancel</button>
            <button type="button" class="cm-btn cm-btn-primary" id="cmRepSubmit">Submit Report</button>
          </div>
        </div>
      </div>
    `;
    box.hidden = false;
    document.getElementById('cmRepClose').onclick = closeAux;
    document.getElementById('cmRepCancel').onclick = closeAux;
    document.getElementById('cmRepSubmit').onclick = async () => {
      try {
        await apiFetch('/reports', {
          method: 'POST',
          body: { target_type: targetType, target_id: targetId, reason_code: document.getElementById('cmRepReason').value, notes: document.getElementById('cmRepNotes').value.trim() },
        });
        closeAux();
        toast('Report submitted to the PROTrader Moderation Queue. Thank you.', 4000);
      } catch (e) { toast(e.message, 4500); }
    };
  }

  // ── Staff Moderation, Nigerian SEC Compliance & Builders Prioritization ────

  async function loadStaffWorkspace() {
    const body = document.getElementById('cmHubBody');
    const [q, dash, met] = await Promise.all([
      apiFetch('/mod/queue'),
      apiFetch('/builders/dashboard?sort=' + encodeURIComponent(state.buildersSort)),
      apiFetch('/builders/metrics?days=30'),
    ]);
    state.modQueue = q;
    state.buildersDash = dash;
    state.metrics = met;
    renderStaffWorkspace();
  }

  function renderStaffWorkspace() {
    const body = document.getElementById('cmHubBody');
    if (!body) return;
    const q = state.modQueue || { reports: [], sec_holds: [], unsuggested: [], appeals: [], anti_gaming: [] };
    const dash = state.buildersDash || { items: [], summary: {} };
    const met = state.metrics || {};
    const isAdmin = !!(state.me && state.me.profile && state.me.profile.is_admin);
    const sub = state.staffSubtab;

    body.innerHTML = `
      <div class="cm-toolbar">
        <div class="cm-chips">
          <button type="button" class="cm-chip ${sub === 'reports' ? 'is-on' : ''}" data-cm-ssub="reports">Reports (${q.reports.length})</button>
          <button type="button" class="cm-chip ${sub === 'sec' ? 'is-on' : ''}" data-cm-ssub="sec">🇳🇬 SEC Holds (${q.sec_holds.length})</button>
          <button type="button" class="cm-chip ${sub === 'builders' ? 'is-on' : ''}" data-cm-ssub="builders">🛠 Feature Prioritization (${dash.items.length})</button>
          <button type="button" class="cm-chip ${sub === 'metrics' ? 'is-on' : ''}" data-cm-ssub="metrics">📊 Metrics &amp; Anti-Gaming</button>
        </div>
        ${isAdmin && sub === 'builders' ? `
          <div style="display:flex;gap:6px">
            <a class="cm-btn cm-btn-sm" href="${API}/builders/export?fmt=csv" target="_blank">Export CSV</a>
            <a class="cm-btn cm-btn-sm" href="${API}/builders/export?fmt=github" target="_blank">Export GitHub JSON</a>
          </div>` : ''}
      </div>
      <div id="cmStaffContent"></div>
    `;
    body.querySelectorAll('[data-cm-ssub]').forEach(b => {
      b.onclick = () => { state.staffSubtab = b.getAttribute('data-cm-ssub'); renderStaffWorkspace(); };
    });

    const out = document.getElementById('cmStaffContent');
    if (sub === 'reports') {
      out.innerHTML = q.reports.length ? `<div class="cm-list">${q.reports.map(r => `
        <div class="cm-card">
          <div class="cm-card-hdr">
            <span><strong>${esc(r.reason_code)}</strong> · ${esc(r.target_type)} <code>${esc(r.target_id)}</code> · by @${esc(r.reporter_handle)}</span>
            <span>${relTime(r.created_at)}</span>
          </div>
          ${r.notes ? `<div class="cm-card-body">${esc(r.notes)}</div>` : ''}
          <div class="cm-card-actions">
            ${r.target_type === 'post' ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-open="${esc(r.target_id)}">Inspect</button>` : ''}
            <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-mact="hide" data-tt="${esc(r.target_type)}" data-tid="${esc(r.target_id)}" data-rid="${r.id}">Hide</button>
            <button type="button" class="cm-btn cm-btn-sm" data-cm-mact="unsuggest" data-tt="${esc(r.target_type)}" data-tid="${esc(r.target_id)}" data-rid="${r.id}">Unsuggest</button>
            <button type="button" class="cm-btn cm-btn-sm" data-cm-dismiss="${r.id}">Dismiss</button>
          </div>
        </div>`).join('')}</div>` : '<div class="cm-empty">Moderation report queue is clean.</div>';
    } else if (sub === 'sec') {
      out.innerHTML = q.sec_holds.length ? `<div class="cm-list">${q.sec_holds.map(s => `
        <div class="cm-card">
          <div class="cm-card-hdr">
            <span><strong>${esc(s.title || s.post_type)}</strong> by @${esc(s.author_handle)} · ${esc(s.symbol)}</span>
            <span class="cm-badge cm-b-sec">NG SEC Hold</span>
          </div>
          <div class="cm-card-body">${esc(s.body)}</div>
          <div style="font-size:12px;color:var(--amber)">Matched rules: ${esc((s.matched_rules || []).map(x => `${x.rule} ("${x.excerpt || ''}")`).join(', '))}</div>
          ${isAdmin ? `
            <div class="cm-card-actions">
              <button type="button" class="cm-btn cm-btn-sm cm-btn-primary" data-cm-sec="approved_educational" data-pid="${esc(s.post_id)}">✓ Approve Educational</button>
              <button type="button" class="cm-btn cm-btn-sm" data-cm-sec="edit_required" data-pid="${esc(s.post_id)}">Request Edit</button>
              <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-sec="rejected_noncompliant" data-pid="${esc(s.post_id)}">Reject Non-Compliant</button>
            </div>` : '<div style="font-size:12px;color:var(--tx-3)">Admin approval required for Nigerian SEC holds.</div>'}
        </div>`).join('')}</div>` : '<div class="cm-empty">No posts currently held in the Nigerian SEC compliance queue.</div>';
    } else if (sub === 'builders') {
      out.innerHTML = `
        <div class="cm-notice" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <span>Open Requests: <strong>${dash.summary.total || 0}</strong> · SLA Breaches (&gt;7d): <strong style="color:var(--red)">${dash.summary.sla_breaches || 0}</strong> · Due &lt;48h: <strong style="color:var(--amber)">${dash.summary.sla_warning_48h || 0}</strong></span>
          <select class="cm-select" id="cmBldSort" style="width:auto;padding:4px 8px;font-size:12px">
            <option value="weighted" ${state.buildersSort === 'weighted' ? 'selected' : ''}>Sort: Weighted Score</option>
            <option value="votes" ${state.buildersSort === 'votes' ? 'selected' : ''}>Sort: Raw Votes</option>
            <option value="sla" ${state.buildersSort === 'sla' ? 'selected' : ''}>Sort: SLA Urgency</option>
            <option value="recency" ${state.buildersSort === 'recency' ? 'selected' : ''}>Sort: Newest</option>
          </select>
        </div>
        <div class="cm-table-wrap">
          <table class="cm-table">
            <thead><tr><th>Request</th><th>Status</th><th>Votes</th><th>Weighted</th><th>7d SLA</th><th>Actions</th></tr></thead>
            <tbody>
              ${dash.items.map(it => `
                <tr>
                  <td><strong style="cursor:pointer" data-cm-open="${esc(it.id)}">${esc(it.title)}</strong><div style="font-size:11.5px;color:var(--tx-3)">#${esc(it.id)} · @${esc(it.author_handle)}</div></td>
                  <td><span class="cm-badge cm-b-status-${esc(it.status)}">${esc(statusLabel(it.status))}</span></td>
                  <td>${it.votes_count}</td>
                  <td>${it.weighted_vote_score}</td>
                  <td>${it.first_builder_reply_at ? '<span style="color:var(--green)">✓ Replied</span>' : (it.sla_breached ? '<span style="color:var(--red);font-weight:700">Breached</span>' : `${it.sla_hours_left}h left`)}</td>
                  <td style="white-space:nowrap">
                    <button type="button" class="cm-btn cm-btn-sm" data-cm-open="${esc(it.id)}">Manage</button>
                    <button type="button" class="cm-btn cm-btn-sm" data-cm-merge="${esc(it.id)}">Merge</button>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    } else {
      out.innerHTML = `
        <div class="cm-grid" style="margin-bottom:14px">
          <div class="cm-card"><span style="font-size:12px;color:var(--tx-3)">Weekly Active Publishers</span><strong style="font-size:22px">${met.weekly_active_publishers ?? 0}</strong></div>
          <div class="cm-card"><span style="font-size:12px;color:var(--tx-3)">7-Day Builder SLA Compliance</span><strong style="font-size:22px">${met.sla_7d_compliance_pct != null ? met.sla_7d_compliance_pct + '%' : '—'}</strong></div>
          <div class="cm-card"><span style="font-size:12px;color:var(--tx-3)">Median Builder Response</span><strong style="font-size:22px">${met.median_builder_response_hours != null ? met.median_builder_response_hours + 'h' : '—'}</strong></div>
          <div class="cm-card"><span style="font-size:12px;color:var(--tx-3)">Report Rate (30d)</span><strong style="font-size:22px">${met.report_rate_pct ?? 0}%</strong></div>
          <div class="cm-card"><span style="font-size:12px;color:var(--tx-3)">Voted Requests Shipped</span><strong style="font-size:22px">${met.voted_requests_shipped_pct ?? 0}%</strong></div>
          <div class="cm-card"><span style="font-size:12px;color:var(--tx-3)">Snapshots / Views</span><strong style="font-size:22px">${met.snapshots_created ?? 0} / ${met.snapshot_views ?? 0}</strong></div>
        </div>
        <div class="cm-card">
          <strong style="font-size:13px">Anti-Gaming Signals (${q.anti_gaming.length})</strong>
          ${q.anti_gaming.length ? q.anti_gaming.map(a => `<div style="font-size:12px;padding:6px 0;border-top:1px solid var(--bd-1)"><strong>${esc(a.signal_type)}</strong> · @${esc(a.user_handle)} · ${esc(a.details_json)}</div>`).join('') : '<div style="font-size:12.5px;color:var(--tx-3)">No anti-gaming anomalies detected.</div>'}
        </div>`;
    }

    wireFeedInteractions(out);
    const bsort = document.getElementById('cmBldSort');
    if (bsort) bsort.onchange = () => { state.buildersSort = bsort.value; loadStaffWorkspace(); };
    out.querySelectorAll('[data-cm-mact]').forEach(b => {
      b.onclick = async () => {
        const reason = prompt('Audit log reason for moderation action:', 'Violates House Rules');
        if (!reason) return;
        await apiFetch('/mod/actions', {
          method: 'POST',
          body: { target_type: b.getAttribute('data-tt'), target_id: b.getAttribute('data-tid'), action: b.getAttribute('data-cm-mact'), reason, report_id: Number(b.getAttribute('data-rid')) || null },
        });
        toast('Moderation action applied.');
        loadStaffWorkspace();
      };
    });
    out.querySelectorAll('[data-cm-dismiss]').forEach(b => {
      b.onclick = async () => {
        await apiFetch(`/mod/reports/${b.getAttribute('data-cm-dismiss')}/dismiss`, { method: 'POST' });
        loadStaffWorkspace();
      };
    });
    out.querySelectorAll('[data-cm-sec]').forEach(b => {
      b.onclick = async () => {
        const notes = prompt('Compliance audit notes:', 'Reviewed under NG SEC educational framing.');
        if (notes == null) return;
        await apiFetch(`/mod/sec/${encodeURIComponent(b.getAttribute('data-pid'))}/decide`, {
          method: 'POST',
          body: { decision: b.getAttribute('data-cm-sec'), notes },
        });
        toast('Nigerian SEC review recorded.');
        loadStaffWorkspace();
      };
    });
    out.querySelectorAll('[data-cm-merge]').forEach(b => {
      b.onclick = async () => {
        const srcId = b.getAttribute('data-cm-merge');
        const tgtId = prompt(`Enter the canonical target Feature Request ID to merge #${srcId} into (all unique votes will combine):`);
        if (!tgtId || !tgtId.trim()) return;
        try {
          const r = await apiFetch(`/features/${encodeURIComponent(srcId)}/merge`, { method: 'POST', body: { target_id: tgtId.trim() } });
          toast(`Merged! +${r.votes_moved} unique votes moved (${r.votes_deduped} overlapping deduped). Total: ${r.target_votes_count}.`, 5000);
          loadStaffWorkspace();
        } catch (e) { toast(e.message, 5000); }
      };
    });
  }

  // ── Boot & Deep-Link Wiring ────────────────────────────────────────────────

  function init() {
    if (state.booted) return;
    state.booted = true;
    ensureOverlays();

    // Non-blocking background identity/unread badge check (never delays chart first paint)
    setTimeout(() => {
      refreshMe().then(() => {
        const sp = new URLSearchParams(window.location.search);
        const snapId = sp.get('snapshot');
        const postId = sp.get('community_post');
        const tab = sp.get('community_tab');
        const prof = sp.get('community_profile');
        if (snapId) restoreSnapshotById(snapId);
        else if (postId) openHub('popular', { postId });
        else if (prof) openHub('popular', { profileHandle: prof });
        else if (tab) openHub(tab);
      });
    }, 600);
  }

  window.COMMUNITY = {
    init,
    openHub,
    openComposer,
    quickSnapshot,
    captureChartSnapshot,
    captureWorkspaceSnapshot: captureChartSnapshot,
    restoreWorkspaceState,
    restoreSnapshotById,
    closeHub,
    closeComposer,
    refreshMe,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
