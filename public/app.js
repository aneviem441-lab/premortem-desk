/* PreMortem — app shell: loads data, talks to Bitget live, renders the desk. */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const isNum = (x) => typeof x === 'number' && isFinite(x);
  const money = (x, d) => { if (!isNum(x)) return '—'; d = d || 0; return (x < 0 ? '−$' : '$') + Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }); };
  const pct = (x, d, sign) => { if (!isNum(x)) return '—'; d = d == null ? 1 : d; const s = (x * 100).toFixed(d); return (sign !== false && x > 0 ? '+' : '') + s.replace('-', '−') + '%'; };
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };
  const API = 'https://api.bitget.com';
  const EXAMPLES = [
    'Long NVDA 3x over the weekend with $2k margin, account $10k',
    'Short TSLA into earnings, 2x, $1,500 margin',
    'Buy rCOIN after a 10% drop, hold 5 days, stop 8%',
    'Long MSTR 5x overnight with $1k margin',
    'Long QQQ 3x for 2 weeks, account $20k, risk 2%',
    'Buy $3,000 of rAAPL and hold one month, take profit 10%'
  ];
  const st = { M: null, series: {}, live: {}, spec: null, res: null, idea: '', parsed: null, costs: null, meta: null };

  async function getJSON(u) {
    if (window.PM_DATA && window.PM_DATA[u]) return window.PM_DATA[u];   // single-file build: data is embedded
    const r = await fetch(u, { cache: 'force-cache' }); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json();
  }
  async function loadSeries(t) {
    if (st.series[t]) return st.series[t];
    const S = await getJSON('data/' + t + '.json');
    PM.prepare(S, st.M); st.series[t] = S; return S;
  }

  // ---------------- Bitget live ----------------
  function timed(p, ms) { return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]); }
  async function bg(path) { const r = await timed(fetch(API + path), 7000); const j = await r.json(); if (j.code !== '00000') throw new Error(j.msg || 'bitget'); return j.data; }
  async function fetchLive(t) {
    const sym = 'R' + t + 'USDT', perp = t + 'USDT', out = { t, at: Date.now() };
    const r = await Promise.allSettled([
      bg(`/api/v2/spot/market/tickers?symbol=${sym}`),
      bg(`/api/v2/mix/market/ticker?symbol=${perp}&productType=USDT-FUTURES`),
      bg(`/api/v2/spot/market/orderbook?symbol=${sym}&type=step0&limit=150`),
      bg(`/api/v2/mix/market/merge-depth?symbol=${perp}&productType=USDT-FUTURES&limit=max`),
      bg(`/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=${perp}`)
    ]);
    const v = (i) => (r[i].status === 'fulfilled' ? r[i].value : null);
    const rt = v(0), pt = v(1), rb = v(2), pb = v(3), ct = v(4);
    if (rt && rt[0]) out.rtoken = { sym, last: +rt[0].lastPr, bid: +rt[0].bidPr, ask: +rt[0].askPr, chg: +rt[0].change24h, vol: +rt[0].usdtVolume, ts: +rt[0].ts };
    if (pt && pt[0]) out.perp = { sym: perp, last: +pt[0].lastPr, bid: +pt[0].bidPr, ask: +pt[0].askPr, chg: +pt[0].change24h, funding: +pt[0].fundingRate, mark: +pt[0].markPrice, vol: +pt[0].usdtVolume, ts: +pt[0].ts };
    const book = (b) => b && b.asks && b.bids ? { asks: b.asks.map((a) => [+a[0], +a[1]]), bids: b.bids.map((a) => [+a[0], +a[1]]) } : null;
    out.rbook = book(rb); out.pbook = book(pb);
    if (ct && ct[0]) out.contract = { taker: +ct[0].takerFeeRate, maker: +ct[0].makerFeeRate, fundInterval: +ct[0].fundInterval || 8, maxLever: +ct[0].maxLever };
    out.ok = !!(out.rtoken || out.perp);
    return out;
  }
  function slippage(book, notional, side) {
    if (!book || !book.asks.length || !book.bids.length) return null;
    const lv = side > 0 ? book.asks : book.bids, mid = (book.asks[0][0] + book.bids[0][0]) / 2;
    let rem = notional, cost = 0, qty = 0;
    for (const [p, q] of lv) { const take = Math.min(rem, p * q); cost += take; qty += take / p; rem -= take; if (rem <= 1e-9) break; }
    if (qty <= 0) return null;
    const vwap = cost / qty;
    return { bps: Math.abs(vwap - mid) / mid, filled: (notional - rem) / notional, depth: lv.reduce((s, [p, q]) => s + p * q, 0), mid, spread: (book.asks[0][0] - book.bids[0][0]) / mid };
  }
  function costsFor(spec, live) {
    const perp = spec.instrument === 'perp' || spec.leverage > 1, notional = spec.margin * spec.leverage;
    const sl = slippage(perp ? live && live.pbook : live && live.rbook, notional, spec.side);
    const fee = perp ? (live && live.contract && isNum(live.contract.taker) ? live.contract.taker : PM.FEES.perp) : PM.FEES.rtoken;
    let slip = sl ? sl.bps : 0.0005; if (sl && sl.filled < 1) slip = Math.max(slip, 0.003);
    const interval = live && live.contract ? live.contract.fundInterval : 8;
    const funding = perp && live && live.perp && isNum(live.perp.funding) ? live.perp.funding * (8 / interval) : 0;
    return { fee, slip, funding, sl, perp, notional, feeSrc: perp && live && live.contract ? 'Bitget contract spec' : (perp ? 'default' : 'assumed spot taker'), slipSrc: sl ? 'live order book' : 'default 5 bps' };
  }
  async function pingFeed() {
    const pill = $('#pill-data');
    try { const d = await bg('/api/v2/spot/market/tickers?symbol=BTCUSDT'); pill.innerHTML = `<span class="dot on"></span>Bitget live · BTC $${(+d[0].lastPr).toLocaleString('en-US', { maximumFractionDigits: 0 })}`; }
    catch (e) { pill.innerHTML = '<span class="dot off"></span>Bitget feed unreachable (using defaults)'; }
  }

  // ---------------- main flow ----------------
  async function run(text, isBoot) {
    text = (text == null ? $('#idea').value : text).trim(); if (!text) return;
    if (!isBoot && window.PMPay && !window.PMPay.isPro()) {
      if (!window.PMPay.recordCustomRun()) {
        window.PMPay.openCheckout('pass_24h');
        return;
      }
    }
    st.idea = text; ls.set('pm.lastIdea', text);
    const btn = $('#run'); btn.disabled = true; btn.textContent = 'Running…';
    try {
      const keep = st.spec ? { account: st.spec.account, riskPct: st.spec.riskPct } : undefined;
      const off = PMParse.parse(text, keep);
      let spec = off.spec, how = 'offline parser', notes = off.notes.slice();
      if (PMLLM.enabled()) {
        try { spec = await PMLLM.parseIdea(text, off.spec); how = 'LLM (' + PMLLM.store.get().model + ')'; }
        catch (e) { notes.push('LLM parse failed (' + e.message + '); used the offline parser.'); }
      }
      st.parsed = { how, notes };
      await analyzeSpec(spec);
    } catch (e) { console.error(e); $('#verdict').innerHTML = `<div class="loading">Error: ${esc(e.message)}</div>`; }
    finally { btn.disabled = false; btn.textContent = 'Run pre-mortem'; }
  }

  async function analyzeSpec(spec) {
    spec = PMParse.sanitize(spec, spec); st.spec = spec;
    const S = await loadSeries(spec.ticker);
    let live = st.live[spec.ticker];
    if (!live || Date.now() - live.at > 60000) { try { live = await fetchLive(spec.ticker); } catch (e) { live = { ok: false, at: Date.now() }; } st.live[spec.ticker] = live; }
    const costs = costsFor(spec, live); st.costs = costs;
    const res = PM.analyze(S, st.M, spec, { costs }); st.res = res; st.S = S;
    renderDesk(S, res, live, costs);
    memo(res);
  }

  // ---------------- renderers ----------------
  function specLine(sp, S) {
    const parts = [
      `<b>${sp.side > 0 ? 'Long' : 'Short'} ${sp.ticker}</b>`,
      sp.instrument === 'perp' ? `${sp.ticker}USDT perp ${sp.leverage}x` : `r${sp.ticker} spot (1x)`,
      `${money(sp.margin)} margin${sp.leverage > 1 ? ` (${money(sp.margin * sp.leverage)} notional)` : ''}`,
      PM.hLabel(sp.horizon)
    ];
    if (sp.stopPct) parts.push(`stop ${pct(sp.stopPct, 1, false)}`);
    if (sp.tpPct) parts.push(`target ${pct(sp.tpPct, 1, false)}`);
    const c = sp.context || {};
    if (c.afterDrop) parts.push(`only after a ≥${pct(c.afterDrop, 0, false)} 5-day drop`);
    if (c.afterRally) parts.push(`only after a ≥${pct(c.afterRally, 0, false)} 5-day rally`);
    if (c.nearHigh) parts.push('only near 52-week highs');
    parts.push(`account ${money(sp.account)} · risk budget ${sp.riskPct}% (${money(sp.account * sp.riskPct / 100)})`);
    return parts.join(' · ');
  }

  function renderDesk(S, res, live, costs) {
    const sp = res.spec;
    $('#parse-note').innerHTML = `Read as: ${specLine(sp, S)} <span class="tagx">${esc(st.parsed ? st.parsed.how : 'form')}</span>` + (st.parsed && st.parsed.notes.length ? `<br><span class="mut">${st.parsed.notes.map(esc).join(' ')}</span>` : '');
    renderSpecForm(sp);
    renderVerdict($('#verdict'), res);
    renderKpis($('#kpis'), res);
    $('#cone-sub').textContent = `${res.stats.n} analogs from ${res.pool.toLocaleString('en-US')} comparable windows · as of close ${res.asOfDate}`;
    PMCharts.cone($('#cone'), res);
    $('#cone-cap').textContent = 'Bands: 5–95% and 25–75% of analog price paths after entry. Line: median. Faint lines: individual analogs. Dashed: your stop, target and liquidation levels.';
    $('#hist-sub').textContent = `after fees, slippage & funding · tail calibrated (k=${res.tailK})`;
    PMCharts.hist($('#hist'), res);
    renderStress($('#stress'), res);
    renderLive(S, res, live, costs);
    renderState(S, res);
    renderAnalogs(res);
    $('#decide-msg').textContent = '';
  }

  function renderVerdict(box, res) {
    const v = res.verdict, sp = res.spec, sz = res.sizing || {};
    let head = '';
    if (v.level === 'RESIZE' || v.level === 'RETHINK') {
      const opts = [];
      if (sz.levSameMargin) opts.push(`${sz.levSameMargin.leverage}x leverage (CVaR95 ${money(sz.levSameMargin.cvar$)})`);
      if (isNum(sz.marginSameLev)) opts.push(`${money(sz.marginSameLev)} margin at ${sp.leverage}x`);
      head = opts.length ? `To fit your ${money(sz.budget)} budget: ${opts.join(' or ')}.` : '';
    } else if (v.level === 'HEDGE') head = 'Size fits, but the risk is concentrated in one jump. Consider cutting before the event or hedging.';
    else head = 'Risk fits your budget. Still check the stress tests.';
    box.className = 'card verdict v-' + v.level;
    box.innerHTML = `<div><div class="vh">Risk verdict</div><div class="lv">${v.level}</div></div><div><div style="font-weight:600">${esc(head)}</div><ul>${v.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>`;
  }

  function renderKpis(box, res) {
    const s = res.stats, sp = res.spec, m = sp.margin, budget = sp.account * sp.riskPct / 100;
    const k = [
      ['Analogs', s.n, `of ${res.pool.toLocaleString('en-US')} windows`, ''],
      ['Win rate', pct(s.win, 0, false), res.base ? `all history ${pct(res.base.win, 0, false)}` : '', ''],
      ['Median outcome', pct(s.median), money(s.median * m) + ' on margin', s.median >= 0 ? 'good' : 'bad'],
      ['1-in-20 loss', money(-s.var95 * m), 'VaR95 ' + pct(-s.var95, 1), 'bad'],
      ['Avg worst 5%', money(-s.cvar95 * m), `CVaR95 · budget ${money(budget)}`, s.cvar95 * m > budget ? 'bad' : 'good'],
      [sp.stopPct ? 'Stop hit' : 'Biggest dip (median)', sp.stopPct ? pct(res.pStop, 0, false) : pct(-res.maeMedian, 1), sp.stopPct ? `gap-through ${pct(res.pGapStop, 0, false)}` : 'adverse excursion', sp.stopPct && res.pStop > 0.35 ? 'warn' : ''],
      ['Liquidated', sp.leverage > 1 ? pct(res.pLiq, 1, false) : 'n/a', sp.leverage > 1 ? (res.base ? `all history ${pct(res.base.pLiq, 1, false)}` : '') : 'spot, no leverage', res.pLiq > 0.02 ? 'bad' : '']
    ];
    box.innerHTML = k.map(([a, b, c, cls]) => `<div class="kpi"><div class="k">${a}</div><div class="v ${cls}">${b}</div><div class="s">${c}</div></div>`).join('');
  }

  function renderStress(box, res) {
    const m = res.spec.margin;
    const unlocked = !window.PMPay || window.PMPay.isPro() || box.id === 'case-stress';
    const rows = unlocked ? res.stress : res.stress.slice(0, 2);
    const lockHtml = unlocked ? '' : window.PMPay.renderLockCard(
      'Full Stress Test Suite (' + res.stress.length + ' scenarios)',
      'Unlock the remaining ' + Math.max(0, res.stress.length - 2) + ' scenarios — including 2020 crash, worst earnings shock, BTC weekend shock, and liquidation distance.'
    );
    box.innerHTML = `<div class="tbl"><table><tr><th>Scenario</th><th class="n">Price move</th><th class="n">At your size</th><th>When</th></tr>${rows.map((t) => `
      <tr><td>${esc(t.name)}<div class="note">${esc(t.note || '')}</div></td>
      <td class="n ${isNum(t.move) && t.move < 0 ? 'neg' : ''}">${isNum(t.move) ? pct(t.move) : '—'}</td>
      <td class="n ${isNum(t.pnl) && t.pnl < 0 ? 'neg' : ''}">${isNum(t.pnl) ? money(t.pnl * m) + `<div class="note">${pct(t.pnl, 0)} of margin</div>` : '—'}</td>
      <td class="mut">${t.date || ''}</td></tr>`).join('')}</table></div>` + lockHtml;
  }

  function renderLive(S, res, live, costs) {
    const box = $('#live'), sp = res.spec, close = S.c[S.c.length - 1], cd = S.dates[S.dates.length - 1];
    if (!live || !live.ok) { box.innerHTML = '<div class="sub">Bitget public API unreachable from this browser. Default costs used (5 bps slippage, standard fees).</div>'; $('#live-ts').textContent = ''; return; }
    const rows = [];
    if (live.rtoken) rows.push(['r' + S.t + ' (spot)', `$${live.rtoken.last} <span class="${live.rtoken.chg >= 0 ? 'pos' : 'neg'}">${pct(live.rtoken.chg)}</span>`]);
    if (live.perp) rows.push([S.t + 'USDT perp', `$${live.perp.last} <span class="${live.perp.chg >= 0 ? 'pos' : 'neg'}">${pct(live.perp.chg)}</span>`]);
    rows.push([`NYSE close ${cd}`, '$' + close]);
    const ref = live.perp ? live.perp.last : live.rtoken.last;
    const drift = ref / close - 1;
    rows.push(['24/7 drift vs. close', `<span class="${drift >= 0 ? 'pos' : 'neg'}">${pct(drift, 2)}</span>`]);
    rows.push(['hr']);
    rows.push(['Your notional', money(costs.notional)]);
    if (costs.sl) rows.push(['Spread / slippage', `${(costs.sl.spread * 1e4).toFixed(1)} / ${(costs.slip * 1e4).toFixed(1)} bps`]);
    else rows.push(['Slippage', `${(costs.slip * 1e4).toFixed(1)} bps (default)`]);
    if (costs.sl && costs.sl.filled < 1) rows.push(['Book depth', `<span class="neg">only ${money(costs.sl.depth)} visible</span>`]);
    rows.push(['Taker fee', (costs.fee * 100).toFixed(3) + '% / side']);
    if (costs.perp) rows.push(['Funding (8h)', live.perp ? (costs.funding * 100).toFixed(4) + '%' : '—']);
    const rt = sp.leverage * (2 * costs.fee + 2 * costs.slip);
    rows.push(['Round-trip cost', `${money(rt * sp.margin, 2)} <span class="mut">(${pct(rt, 2, false)} of margin)</span>`]);
    box.innerHTML = `<div class="kv">${rows.map((r) => r[0] === 'hr' ? '<div class="hr"></div>' : `<div class="k">${r[0]}</div><div class="v">${r[1]}</div>`).join('')}</div><div class="src">Bitget public API v2 · fee: ${costs.feeSrc} · slippage: ${costs.slipSrc}. Entry is modeled at the last NYSE close. The 24/7 drift shows how much of the next gap is already priced in.</div>`;
    $('#live-ts').textContent = new Date(live.at).toLocaleTimeString();
  }

  function renderState(S, res) {
    const s = res.state, nx = S.next;
    const rows = [
      ['5-day / 20-day', `${pct(s.r5)} / ${pct(s.r20)}`],
      ['Realized vol (20d)', `${pct(s.vol20, 0, false)} <span class="mut">p${Math.round(s.volPct * 100)}</span>`],
      ['From 52-week high', pct(s.dd52)],
      ['S&P 500, 20d', pct(s.spy20)],
      ['VIX', isNum(s.vix) ? s.vix.toFixed(1) : '—'],
      ['BTC, 7d', pct(s.btc7)],
      ['Next earnings', nx ? `${nx.d}${nx.est ? ' <span class="tagx">est.</span>' : ''} ${nx.t === 'amc' ? 'AMC' : nx.t === 'bmo' ? 'BMO' : ''}` : (S.t === 'SPY' || S.t === 'QQQ' ? 'ETF' : '—')],
      ['Earnings in window', res.eventInWindow ? '<span class="neg">yes</span>' : 'no']
    ];
    $('#state').innerHTML = `<div class="kv">${rows.map((r) => `<div class="k">${r[0]}</div><div class="v">${r[1]}</div>`).join('')}</div><div class="src">State at close ${res.asOfDate} · earnings calendar via bitget-mcp-server</div>`;
    $('#state-sub').textContent = S.name;
  }

  function renderAnalogs(res) {
    const top = res.analogs.slice().sort((a, b) => a.dist - b.dist).slice(0, 12);
    const mx = Math.max(...top.map((a) => Math.abs(a.rom)), 0.01);
    $('#an-sub').textContent = 'most similar first';
    $('#analogs').innerHTML = top.map((a) => `<div class="an-row"><span>${a.date}</span><span><div class="bar" style="width:${Math.max(4, Math.abs(a.rom) / mx * 100)}%;background:${a.rom >= 0 ? 'var(--good)' : 'var(--bad)'}"></div></span><span style="text-align:right" class="${a.rom >= 0 ? 'pos' : 'neg'}">${pct(a.rom, 1)}</span></div>`).join('') + '<div class="src">Return on margin if you had taken the same trade at that close (managed with your stop / target / liquidation).</div>';
  }

  function renderSpecForm(sp) {
    const f = $('#spec');
    const tick = (st.meta ? st.meta.universe : PMParse.TICKERS.map((t) => ({ t, name: t }))).map((u) => `<option value="${u.t}" ${u.t === sp.ticker ? 'selected' : ''}>${u.t} · ${esc(u.name)}</option>`).join('');
    const hz = sp.horizon.type === 'days' ? 'd' + sp.horizon.n : sp.horizon.type;
    const hopts = [['d1', '1 day'], ['d2', '2 days'], ['d3', '3 days'], ['d5', '5 days'], ['d10', '10 days'], ['d15', '15 days'], ['d20', '20 days'], ['d40', '40 days'], ['d60', '60 days'], ['weekend', 'Weekend (Fri→Mon)'], ['overnight', 'Overnight'], ['earnings', 'Through earnings']];
    if (!hopts.some((o) => o[0] === hz)) hopts.unshift([hz, sp.horizon.n + ' days']);
    const c = sp.context || {};
    const ctx = c.afterDrop ? 'drop' + Math.round(c.afterDrop * 100) : c.afterRally ? 'rally' + Math.round(c.afterRally * 100) : c.nearHigh ? 'high' : '';
    const copts = [['', 'Any (no filter)'], ['drop5', 'After ≥5% 5d drop'], ['drop10', 'After ≥10% 5d drop'], ['rally10', 'After ≥10% 5d rally'], ['high', 'Near 52-week high']];
    if (ctx && !copts.some((o) => o[0] === ctx)) copts.push([ctx, ctx]);
    f.innerHTML = `
      <label class="full">Ticker<select name="ticker">${tick}</select></label>
      <label>Side<select name="side"><option value="1" ${sp.side > 0 ? 'selected' : ''}>Long</option><option value="-1" ${sp.side < 0 ? 'selected' : ''}>Short</option></select></label>
      <label>Instrument<select name="instrument"><option value="rtoken" ${sp.instrument === 'rtoken' ? 'selected' : ''}>rToken spot</option><option value="perp" ${sp.instrument === 'perp' ? 'selected' : ''}>USDT perp</option></select></label>
      <label>Leverage<input name="leverage" type="number" min="1" max="50" step="0.5" value="${sp.leverage}"></label>
      <label>Margin $<input name="margin" type="number" min="10" step="50" value="${Math.round(sp.margin)}"></label>
      <label class="full">Horizon<select name="horizon">${hopts.map((o) => `<option value="${o[0]}" ${o[0] === hz ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label>
      <label>Stop %<input name="stop" type="number" min="0" step="0.5" placeholder="none" value="${sp.stopPct ? +(sp.stopPct * 100).toFixed(2) : ''}"></label>
      <label>Target %<input name="tp" type="number" min="0" step="0.5" placeholder="none" value="${sp.tpPct ? +(sp.tpPct * 100).toFixed(2) : ''}"></label>
      <label>Account $<input name="account" type="number" min="100" step="500" value="${Math.round(sp.account)}"></label>
      <label>Risk budget %<input name="risk" type="number" min="0.1" step="0.5" value="${sp.riskPct}"></label>
      <label class="full">Only match setups<select name="ctx">${copts.map((o) => `<option value="${o[0]}" ${o[0] === ctx ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label>
      <button class="btn-ghost" type="submit">Re-run with these settings</button>`;
  }
  function specFromForm() {
    const f = $('#spec'), g = (n) => f.elements[n].value;
    const hz = g('horizon'), ctx = g('ctx');
    const context = {};
    if (ctx.startsWith('drop')) context.afterDrop = +ctx.slice(4) / 100;
    if (ctx.startsWith('rally')) context.afterRally = +ctx.slice(5) / 100;
    if (ctx === 'high') context.nearHigh = true;
    const lev = Math.max(1, +g('leverage') || 1);
    return {
      ticker: g('ticker'), side: +g('side'), instrument: lev > 1 ? 'perp' : g('instrument'), leverage: lev, margin: +g('margin') || 1000,
      horizon: hz.startsWith('d') ? { type: 'days', n: +hz.slice(1) } : { type: hz },
      stopPct: +g('stop') > 0 ? +g('stop') / 100 : undefined, tpPct: +g('tp') > 0 ? +g('tp') / 100 : undefined,
      account: +g('account') || 10000, riskPct: +g('risk') || 2, context
    };
  }

  // ---------------- memo ----------------
  function downloadMemoMd(text, ticker) {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'premortem-' + (ticker || 'report').toLowerCase() + '.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }
  function attachMemoExport(box, text, ticker) {
    const div = document.createElement('div');
    div.className = 'memo-export';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-sm';
    btn.textContent = 'Download Pre-Mortem (.md)';
    btn.onclick = () => downloadMemoMd(text, ticker);
    div.appendChild(btn);
    box.appendChild(div);
  }
  async function memo(res) {
    const box = $('#memo'), src = $('#memo-src'), gr = $('#ground');
    const tmpl = PMLLM.templateMemo(res.facts, res);
    const unlocked = !window.PMPay || window.PMPay.isPro();
    if (!unlocked) {
      const preview = tmpl.split('\n\n').slice(0, 1).join('\n\n');
      box.innerHTML = PMLLM.md(preview) + window.PMPay.renderLockCard(
        'Complete Pre-Mortem Memo & Risk Sizing Plan',
        'Unlock the full failure-mode breakdown, exact risk-budget resize plan, LLM grounding check, and Markdown report export.'
      );
      src.textContent = 'Free preview · Unlock Pro for full memo';
      gr.innerHTML = '';
      return;
    }
    box.innerHTML = PMLLM.md(tmpl);
    attachMemoExport(box, tmpl, res.spec && res.spec.ticker);
    src.textContent = 'deterministic writer · no LLM';
    gr.innerHTML = '<span class="ok">✓</span> Every number above comes from the engine\'s FACTS object. Connect an LLM (top right) for a model-written memo with a live grounding check.';
    if (!PMLLM.enabled()) return;
    const myRes = res;
    src.textContent = 'writing with ' + PMLLM.store.get().model + '…';
    try {
      const text = await PMLLM.writeMemo(res.facts, st.idea);
      if (st.res !== myRes) return;
      box.innerHTML = PMLLM.md(text);
      const g = PMLLM.grounding(text, res.facts);
      src.textContent = 'written by ' + PMLLM.store.get().model;
      gr.innerHTML = g.ungrounded.length
        ? `<span class="ko">✗</span> Grounding check: ${g.total - g.ungrounded.length}/${g.total} numbers trace to FACTS. Not traceable: <b class="ko">${g.ungrounded.map(esc).join(', ')}</b>, so treat them as unverified.`
        : `<span class="ok">✓</span> Grounding check: all ${g.total} numbers in the memo trace to the engine's FACTS.`;
    } catch (e) {
      src.textContent = 'LLM failed, showing the deterministic memo';
      gr.innerHTML = `<span class="ko">LLM error:</span> ${esc(e.message)}. Showing the deterministic memo.`;
    }
  }

  // ---------------- decisions / journal ----------------
  function bindDecide() {
    $$('.decide-row button').forEach((b) => b.addEventListener('click', () => {
      if (!st.res) return;
      const res = st.res, sp = res.spec, sz = res.sizing || {}, live = st.live[sp.ticker] || {};
      let lev = sp.leverage, margin = sp.margin;
      if (b.dataset.dec === 'resize') { if (sz.levSameMargin) lev = sz.levSameMargin.leverage; else if (isNum(sz.marginSameLev)) margin = sz.marginSameLev; }
      const px = sp.instrument === 'perp' ? (live.perp && live.perp.last) : (live.rtoken && live.rtoken.last);
      const j = ls.get('pm.journal', []);
      j.unshift({ id: Date.now(), ts: new Date().toISOString(), idea: st.idea, ticker: sp.ticker, side: sp.side, instrument: sp.instrument, lev, margin, horizon: PM.hLabel(sp.horizon), verdict: res.verdict.level, cvar: res.stats.cvar95 * margin, decision: b.dataset.dec, note: $('#note').value, entry: px || res.price, entrySrc: px ? 'Bitget live' : 'last close' });
      ls.set('pm.journal', j.slice(0, 200));
      $('#decide-msg').innerHTML = `Logged: <b>${b.dataset.dec}</b>${b.dataset.dec === 'resize' ? ` (${lev}x, ${money(margin)} margin)` : ''} at ${px ? '$' + px + ' (Bitget live)' : 'last close'}. See the Journal tab.`;
      $('#note').value = '';
    }));
  }
  async function renderJournal() {
    const box = $('#tab-journal'), j = ls.get('pm.journal', []);
    if (!j.length) { box.innerHTML = '<div class="card empty">No decisions logged yet. Run a pre-mortem on the Desk and click <b>Take</b>, <b>Take resized</b> or <b>Skip</b>. The journal tracks what would have happened, with live Bitget prices.</div>'; return; }
    box.innerHTML = '<div class="card"><div class="loading">Checking live prices…</div></div>';
    const tick = [...new Set(j.map((e) => e.ticker))], px = {};
    await Promise.all(tick.map(async (t) => { try { const l = await fetchLive(t); px[t] = { perp: l.perp && l.perp.last, rtoken: l.rtoken && l.rtoken.last }; } catch (e) { px[t] = {}; } }));
    let over = 0, overLoss = 0;
    const rows = j.map((e) => {
      const now = e.instrument === 'perp' ? px[e.ticker].perp : px[e.ticker].rtoken;
      const mv = now && e.entry ? e.side * (now / e.entry - 1) : null;
      const pnl = isNum(mv) ? Math.max(-1, mv * e.lev) * e.margin : null;
      if (e.verdict === 'RETHINK' && e.decision !== 'skip') { over++; if (pnl < 0) overLoss++; }
      return `<tr><td class="mut">${e.ts.slice(0, 16).replace('T', ' ')}</td><td>${esc(e.idea)}${e.note ? `<div class="note">“${esc(e.note)}”</div>` : ''}</td><td>${e.verdict}</td><td>${e.decision}${e.decision === 'resize' ? ` <span class="mut">${e.lev}x · ${money(e.margin)}</span>` : ''}</td><td class="n">$${e.entry}</td><td class="n">${now ? '$' + now : '—'}</td><td class="n ${pnl < 0 ? 'neg' : 'pos'}">${e.decision === 'skip' ? `<span class="mut">would be ${isNum(pnl) ? money(pnl) : '—'}</span>` : (isNum(pnl) ? money(pnl) : '—')}</td></tr>`;
    }).join('');
    box.innerHTML = `<div class="card"><div class="card-h"><h3>Decision journal</h3><span class="sub">stored only in this browser · marked to live Bitget prices</span></div>
      <p class="sub">You overrode a RETHINK verdict ${over} time${over === 1 ? '' : 's'}${over ? `; ${overLoss} of those are under water right now` : ''}. Over time, this is your personal calibration check: do you beat the desk when you ignore it?</p>
      <table><tr><th>When</th><th>Idea</th><th>Verdict</th><th>Decision</th><th class="n">Entry</th><th class="n">Now</th><th class="n">P&L</th></tr>${rows}</table>
      <div style="margin-top:10px"><button class="btn-ghost" id="jclear">Clear journal</button></div></div>`;
    $('#jclear').onclick = () => { ls.set('pm.journal', []); renderJournal(); };
  }

  // ---------------- case study ----------------
  async function renderCase() {
    const box = $('#tab-case');
    if (box.dataset.done) return;
    const S = await loadSeries('NVDA');
    const asOf = S._p.idxOf.get('2025-01-24');
    const idea = 'Long NVDA 3x over the weekend with $2k margin, account $10k';
    const spec = PMParse.parse(idea).spec;
    const costs = { fee: 0.0006, slip: 0.0005, funding: 0 };
    const res = PM.analyze(S, st.M, spec, { asOf, costs });
    const real = PM.simulate(S, asOf, res.spec, costs);
    const sz = res.sizing, m = spec.margin;
    const lev2 = sz.levSameMargin ? sz.levSameMargin.leverage : spec.leverage;
    const real2 = PM.simulate(S, asOf, Object.assign({}, res.spec, { leverage: lev2 }), costs);
    const real3 = isNum(sz.marginSameLev) ? real.rom * sz.marginSameLev : null;
    const mon = asOf + 1, gap = S.o[mon] / S.c[asOf] - 1, day = S.c[mon] / S.c[asOf] - 1;
    const gapT = res.stress.find((t) => t.key === 'gap');
    const f = res.facts;
    box.innerHTML = `
      <div class="card"><div class="card-h"><h3>Research task: would PreMortem have caught DeepSeek Monday?</h3><span class="sub">replayed live in your browser with data up to Fri 2025-01-24 only</span></div>
        <div class="step"><div class="num">1</div><div><h4>The question (Friday 24 Jan 2025, after the close)</h4><div class="quote">“${esc(idea)}. Is this sane?”</div></div></div>
        <div class="step"><div class="num">2</div><div><h4>What the desk understood</h4><p>${specLine(res.spec, S)}</p></div></div>
        <div class="step"><div class="num">3</div><div><h4>What history said, before the weekend</h4>
          <p>${res.stats.n} weekends that looked most like this one, out of ${res.pool} Friday-to-Monday windows since 2016, matched on trend, volatility, drawdown, S&amp;P trend, VIX and BTC. Win rate <b>${pct(res.stats.win, 0, false)}</b>, median <b>${pct(res.stats.median)}</b> on margin. A 1-in-20 weekend loses <b>${money(-res.stats.var95 * m)}</b>, and the average of the worst 5% loses <b>${money(-res.stats.cvar95 * m)}</b>, against a <b>${money(sz.budget)}</b> risk budget.</p>
          <div id="case-hist"></div></div></div>
        <div class="step"><div class="num">4</div><div><h4>The stress test that mattered</h4>
          <p>Worst NVDA opening gap against a long before that date: <b class="neg">${pct(gapT.move)}</b> (${gapT.date}). At 3x that is <b class="neg">${money(gapT.pnl * m)}</b>, or ${pct(gapT.pnl, 0)} of margin. ${pct(res.gapShare, 0, false)} of the analogs' losses came at the Monday open, where no stop can fill.</p>
          <div id="case-stress"></div></div></div>
        <div class="step"><div class="num">5</div><div><h4>The actionable insight</h4>
          <p>Verdict <b class="neg">${res.verdict.level}</b>: ${esc(res.verdict.reasons.join(' '))} To fit the budget: <b>${lev2}x</b> with the same margin (CVaR95 ${sz.levSameMargin ? money(sz.levSameMargin.cvar$) : '—'})${isNum(sz.marginSameLev) ? `, or at most <b>${money(sz.marginSameLev)}</b> margin at 3x` : ''}.</p></div></div>
        <div class="step"><div class="num">6</div><div><h4>What actually happened</h4>
          <p>Monday 27 Jan 2025, the DeepSeek-R1 shock: NVDA opened <b class="neg">${pct(gap)}</b> and closed <b class="neg">${pct(day)}</b>.</p>
          <div class="statgrid">
            <div class="stat"><div class="lbl">As planned: 3x, ${money(m)} margin</div><div class="val neg">${money(real.rom * m)}</div><div class="cmp">${pct(real.rom, 0)} of margin</div></div>
            <div class="stat"><div class="lbl">Desk's resize: ${lev2}x, same margin</div><div class="val neg">${money(real2.rom * m)}</div><div class="cmp">${pct(real2.rom, 0)} of margin · ${money((real2.rom - real.rom) * m)} saved</div></div>
            ${isNum(real3) ? `<div class="stat"><div class="lbl">Or: 3x with ${money(sz.marginSameLev)} margin</div><div class="val neg">${money(real3)}</div><div class="cmp">${money(real3 - real.rom * m)} saved</div></div>` : ''}
          </div></div></div>
        <div class="step"><div class="num">7</div><div><h4>What it teaches, and why the desk is built this way</h4>
          <p>The realized loss (${money(real.rom * m)}) was ${(real.rom / -res.stats.cvar95).toFixed(1)}× the analogs' CVaR95. That was a tail event, and one-in-twenty estimates <em>will</em> be exceeded (out-of-sample breach rate in our validation: ${st.val ? pct(st.val.sets.oos.A.breach95, 1, false) : '~4%'}). That is why every verdict comes with look-ahead-free stress tests: the worst-gap row (${pct(gapT.pnl, 0)} of margin) came within a few points of the realized hit (${pct(real.rom, 0)}), and the memo ranked the Monday gap as failure mode #1. Following the desk's resize would have cut the damage roughly in half without needing to predict the news.</p></div></div>
      </div>
      <div class="card memo"><div class="card-h"><h3>The memo the desk would have written that Friday</h3><span class="sub">deterministic writer, data up to 2025-01-24</span></div><div>${PMLLM.md(PMLLM.templateMemo(f, res))}</div></div>
      <div class="card"><div class="card-h"><h3>Analog price paths (as of 2025-01-24)</h3></div><div id="case-cone"></div></div>`;
    PMCharts.hist($('#case-hist'), res, { height: 180 });
    renderStress($('#case-stress'), res);
    PMCharts.cone($('#case-cone'), res, { height: 220 });
    box.dataset.done = '1';
  }

  // ---------------- validation ----------------
  async function renderValidation() {
    const box = $('#tab-validation');
    if (box.dataset.done) return;
    const v = st.val || await getJSON('data/validation.json'); st.val = v;
    const o = v.sets.oos, d = v.sets.dev, A = o.A, B = o.B, C = o.C, E = o.earningsWindow, bv = o.byVerdict;
    const p1 = (x) => pct(x, 1, false);
    const mrow = (name, x) => `<tr><td>${name}</td><td class="n">${p1(x.breach95)}</td><td class="n">${p1(x.cover90)}</td><td class="n">${x.pinball05.toFixed(4)}</td><td class="n">${x.brier.toFixed(3)}</td><td class="n">${x.n}</td></tr>`;
    box.innerHTML = `
      <div class="statgrid">
        <div class="stat"><div class="lbl">1-in-20 loss exceeded (out-of-sample)</div><div class="val">${p1(A.breach95)}</div><div class="cmp">target 5.0% · ${A.n.toLocaleString('en-US')} trade ideas, ${o.from} → ${o.to}</div></div>
        <div class="stat"><div class="lbl">Outcomes inside the 90% band</div><div class="val">${p1(A.cover90)}</div><div class="cmp">target 90%</div></div>
        <div class="stat"><div class="lbl">Tail misses in earnings windows</div><div class="val">${p1(E.A.breach95)}</div><div class="cmp">vs ${p1(E.C.breach95)} with event-blind analogs (n=${E.n})</div></div>
        <div class="stat"><div class="lbl">Liquidated after a RETHINK flag</div><div class="val neg">${p1(bv.RETHINK.liqRate)}</div><div class="cmp">vs ${p1(bv.PASS.liqRate)} after PASS</div></div>
      </div>
      <div class="card prose" style="max-width:none">
        <h3>How we tested it</h3>
        <p>${v.N.toLocaleString('en-US')} random trade ideas across all 16 tickers: random side, horizon (1–20 days, weekend, overnight, through earnings), leverage (1–10x), margin and stop. For each idea the engine saw <b>only</b> analogs whose forward windows had closed before the entry date. Then the idea was replayed on what actually happened, with the same fees, stops and liquidation rules. The tail factor k (1.25, or 1.4 with earnings in the window) was fit on <b>2018–2022 entries only</b>. Everything below is out-of-sample (entries ${o.from} → ${o.to}). Source: <a href="validate.js">validate.js</a>, raw numbers in <a href="data/validation.json">validation.json</a>.</p>
        <table><tr><th>Method (out-of-sample)</th><th class="n">VaR95 breach</th><th class="n">90% coverage</th><th class="n">Pinball loss @5%</th><th class="n">Brier P(loss)</th><th class="n">n</th></tr>
          ${mrow('<b>PreMortem</b>: event-aware nearest analogs', A)}${mrow('All comparable history, no similarity', B)}${mrow('Nearest analogs, event-blind', C)}</table>
        <p class="sub">Pinball loss scores the 5% tail quantile; lower is better. A Brier score near 0.25 means direction is a coin flip. <b>PreMortem does not claim to predict direction. It estimates how big the downside is.</b> Similarity matching gives a small edge on tail accuracy over all-history (${(100 * (1 - A.pinball05 / B.pinball05)).toFixed(1)}% lower pinball loss). Event-awareness matters most where it should: inside earnings windows it cuts tail misses from ${p1(E.C.breach95)} to ${p1(E.A.breach95)}. 2023–2026 was calmer than the 2018–2022 period the tail factor was fit on, so out-of-sample breaches (${p1(A.breach95)}) land slightly below the 5% target. That is conservative, which is the side you want for a risk tool.</p>
        <h3>Does the verdict separate good ideas from bad ones?</h3>
        <table><tr><th>Verdict</th><th class="n">Ideas</th><th class="n">Liquidated</th><th class="n">Loss &gt; risk budget</th><th class="n">Lost &gt; 50% of margin</th><th class="n">Mean return on margin</th></tr>
          ${['PASS', 'HEDGE', 'RESIZE', 'RETHINK'].filter((k) => bv[k]).map((k) => `<tr><td><b class="${k === 'RETHINK' ? 'neg' : k === 'PASS' ? 'pos' : ''}">${k}</b></td><td class="n">${bv[k].n}</td><td class="n">${p1(bv[k].liqRate)}</td><td class="n">${p1(bv[k].budgetBreach)}</td><td class="n">${p1(bv[k].bigLoss50)}</td><td class="n">${pct(bv[k].meanROM, 1)}</td></tr>`).join('')}</table>
        <div id="val-bars"></div>
        <p class="sub">Development period (${d.from} → ${d.to}, n=${d.n}): PreMortem VaR95 breach ${p1(d.A.breach95)}, by construction of k. By horizon, out-of-sample breach: ${Object.entries(o.byHorizon).map(([h, x]) => `${h} ${p1(x.A.breach95)}`).join(' · ')}.</p>
      </div>`;
    PMCharts.bars($('#val-bars'), ['PASS', 'HEDGE', 'RESIZE', 'RETHINK'].filter((k) => bv[k]).map((k) => ({ label: k + ': loss > budget', value: bv[k].budgetBreach, color: k === 'RETHINK' ? 'var(--bad)' : k === 'RESIZE' ? 'var(--warn)' : k === 'HEDGE' ? 'var(--hedge)' : 'var(--good)', fmt: (x) => pct(x, 1, false) })), { labelWidth: 160 });
    box.dataset.done = '1';
  }

  // ---------------- chrome: tabs, chips, LLM dialog ----------------
  function bindTabs() {
    $$('#tabs button').forEach((b) => b.addEventListener('click', () => {
      $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
      $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
      const t = b.dataset.tab;
      if (t === 'case') renderCase().catch((e) => { $('#tab-case').innerHTML = `<div class="card">Error: ${esc(e.message)}</div>`; });
      if (t === 'validation') renderValidation().catch((e) => { $('#tab-validation').innerHTML = `<div class="card">Error: ${esc(e.message)}</div>`; });
      if (t === 'journal') renderJournal();
      if (t === 'desk' && st.res) { PMCharts.cone($('#cone'), st.res); PMCharts.hist($('#hist'), st.res); }
      history.replaceState(null, '', '#' + t);
    }));
  }
  function renderChips() {
    $('#chips').innerHTML = EXAMPLES.map((e) => `<button class="chip" type="button">${esc(e)}</button>`).join('');
    $$('#chips .chip').forEach((c) => c.addEventListener('click', () => { $('#idea').value = c.textContent; run(c.textContent); }));
  }
  function llmPill() {
    const s = PMLLM.store.get();
    $('#pill-llm').innerHTML = PMLLM.enabled() ? `<span class="dot on"></span>LLM: ${esc(s.model)}` : '<span class="dot"></span>LLM: offline parser · connect';
  }
  function bindLLM() {
    const dlg = $('#llm-dlg'), sel = $('#llm-preset');
    sel.innerHTML = Object.entries(PMLLM.PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join('');
    const fill = (k) => { const p = PMLLM.PRESETS[k]; $('#llm-base').value = p.base; $('#llm-model').value = p.model; };
    sel.onchange = () => fill(sel.value);
    $('#pill-llm').onclick = () => {
      const s = PMLLM.store.get();
      if (s) { sel.value = s.preset || 'custom'; $('#llm-base').value = s.base; $('#llm-model').value = s.model; $('#llm-key').value = s.key; }
      else { sel.value = 'bitget-qwen'; fill('bitget-qwen'); $('#llm-key').value = ''; }
      dlg.showModal();
    };
    $('#llm-cancel').onclick = () => dlg.close();
    $('#llm-clear').onclick = () => { PMLLM.store.clear(); llmPill(); dlg.close(); if (st.res) memo(st.res); };
    $('#llm-save').onclick = () => {
      const p = PMLLM.PRESETS[sel.value];
      PMLLM.store.set({ preset: sel.value, kind: p.kind, base: $('#llm-base').value.trim(), model: $('#llm-model').value.trim(), key: $('#llm-key').value.trim() });
      llmPill(); dlg.close(); if (st.res) memo(st.res);
    };
    llmPill();
  }

  async function boot() {
    bindTabs(); renderChips(); bindLLM(); bindDecide();
    $('#run').addEventListener('click', () => run());
    $('#idea').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); } });
    $('#spec').addEventListener('submit', (e) => { e.preventDefault(); st.parsed = { how: 'edited', notes: [] }; analyzeSpec(specFromForm()); });
    const [meta, market, spy] = await Promise.all([getJSON('data/meta.json'), getJSON('data/market.json'), getJSON('data/SPY.json')]);
    st.meta = meta;
    PM.prepare(spy, { VIX: market.VIX, BTC: market.BTC });
    st.M = { SPY: spy, VIX: market.VIX, BTC: market.BTC };
    st.series.SPY = spy;
    pingFeed();
    getJSON('data/validation.json').then((v) => { st.val = v; }).catch(() => {});
    const q = new URLSearchParams(location.search).get('q');
    const idea = q || ls.get('pm.lastIdea', EXAMPLES[0]);
    $('#idea').value = idea;
    await run(idea, true);
    if (window.PMPay && window.PMPay.onChange) {
      window.PMPay.onChange(() => {
        if (st.res && st.S) { renderDesk(st.S, st.res, st.live[st.spec.ticker], st.costs); memo(st.res); }
      });
    }
    const h = (location.hash || '').slice(1);
    if (h && h !== 'desk') { const b = $(`#tabs button[data-tab="${h}"]`); if (b) b.click(); }
    let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (st.res && $('#tab-desk').classList.contains('active')) { PMCharts.cone($('#cone'), st.res); PMCharts.hist($('#hist'), st.res); } }, 200); });
  }
  boot().catch((e) => { console.error(e); $('#verdict').innerHTML = `<div class="loading">Failed to load: ${esc(e.message)}</div>`; });
})();
