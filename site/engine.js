/* PreMortem engine — historical-analog pre-trade stress testing.
 * Pure JS, no dependencies. Runs in the browser and in Node (validation).
 * Numbers are computed here, never by the LLM.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PM = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MMR = 0.01;                       // maintenance margin rate assumed for liquidation
  const FEES = { rtoken: 0.001, perp: 0.0006 };   // taker fee per side (assumption, editable)
  const CRYPTO_LINKED = new Set(['COIN', 'MSTR', 'HOOD']);
  const DAY = 86400000;
  const TAIL_K = { normal: 1.25, event: 1.4 };   // calibrated on 2018-2022 only (see validate.js)

  // ---------- small utils ----------
  const isNum = (x) => typeof x === 'number' && isFinite(x);
  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  const mean = (a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  function std(a) { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) * (x - m)))); }
  const dms = (iso) => Date.parse(iso + 'T00:00:00Z');

  // value of a (dates, values) series on or before a given ISO date (binary search)
  function asOfLookup(dates, vals) {
    const t = dates.map(dms);
    return function (iso) {
      const x = dms(iso);
      let lo = 0, hi = t.length - 1, ans = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (t[mid] <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
      return ans < 0 ? NaN : vals[ans];
    };
  }

  // ---------- preparation ----------
  // S: ticker series {t, dates, o,h,l,c, earn:[{d,t,rx}], next}
  // M: {SPY: series, VIX:{dates,c}, BTC:{dates,c}}
  function prepare(S, M) {
    const n = S.c.length, c = S.c;
    const lr = new Float64Array(n);
    for (let i = 1; i < n; i++) lr[i] = Math.log(c[i] / c[i - 1]);
    const vol20 = new Float64Array(n).fill(NaN), r5 = new Float64Array(n).fill(NaN), r20 = new Float64Array(n).fill(NaN), dd52 = new Float64Array(n).fill(NaN);
    for (let i = 20; i < n; i++) {
      let s = 0, s2 = 0;
      for (let k = i - 19; k <= i; k++) { s += lr[k]; s2 += lr[k] * lr[k]; }
      const m = s / 20; vol20[i] = Math.sqrt(Math.max(1e-10, (s2 / 20 - m * m) * 20 / 19) * 252);
      r5[i] = c[i] / c[i - 5] - 1; r20[i] = c[i] / c[i - 20] - 1;
    }
    // rolling 252d max (simple O(n*252) is fine for ~2.8k rows)
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 251); let mx = -Infinity;
      for (let k = a; k <= i; k++) if (S.h[k] > mx) mx = S.h[k];
      dd52[i] = i >= 120 ? c[i] / mx - 1 : NaN;
    }
    const spyAt = M && M.SPY ? asOfLookup(M.SPY.dates, M.SPY.c) : null;
    const vixAt = M && M.VIX ? asOfLookup(M.VIX.dates, M.VIX.c) : null;
    const btcAt = M && M.BTC ? asOfLookup(M.BTC.dates, M.BTC.c) : null;
    const spy20 = new Float64Array(n).fill(NaN), lvix = new Float64Array(n).fill(NaN), btc7 = new Float64Array(n).fill(NaN);
    const gapDays = new Int16Array(n);  // calendar days to next session
    for (let i = 0; i < n; i++) {
      const d = S.dates[i];
      if (spyAt && M.SPY.t !== S.t) {
        const p0 = spyAt(d), p1 = spyAt(new Date(dms(d) - 28 * DAY).toISOString().slice(0, 10));
        spy20[i] = p0 / p1 - 1;
      } else spy20[i] = r20[i];
      if (vixAt) lvix[i] = Math.log(vixAt(d));
      if (btcAt) btc7[i] = btcAt(d) / btcAt(new Date(dms(d) - 7 * DAY).toISOString().slice(0, 10)) - 1;
      gapDays[i] = i < n - 1 ? Math.round((dms(S.dates[i + 1]) - dms(d)) / DAY) : 1;
    }
    // earnings reaction days
    const idxOf = new Map(S.dates.map((d, i) => [d, i]));
    const isRx = new Uint8Array(n);
    const rxList = [];
    for (const e of (S.earn || [])) { const i = idxOf.get(e.rx); if (i !== undefined) { isRx[i] = 1; rxList.push(i); } }
    rxList.sort((a, b) => a - b);
    // next reaction day index strictly after i (or -1)
    const nextRx = new Int32Array(n).fill(-1);
    let nx = -1;
    for (let i = n - 1; i >= 0; i--) { nextRx[i] = nx; if (isRx[i]) nx = i; }
    S._p = { n, lr, vol20, r5, r20, dd52, spy20, lvix, btc7, gapDays, isRx, rxList, nextRx, idxOf };
    return S;
  }

  // business days between two ISO dates (approx, ignores holidays)
  function bizDaysBetween(aIso, bIso) {
    let a = new Date(dms(aIso)), b = new Date(dms(bIso)), k = 0;
    while (a < b) { a = new Date(a.getTime() + DAY); const wd = a.getUTCDay(); if (wd !== 0 && wd !== 6) k++; }
    return k;
  }

  // ---------- horizon helpers ----------
  function horizonN(spec) {
    const h = spec.horizon || { type: 'days', n: 5 };
    if (h.type === 'days') return Math.max(1, Math.min(60, h.n | 0));
    return 1; // weekend, overnight, earnings
  }

  // does the window (j, j+n] contain an earnings reaction day?
  function windowHasRx(P, j, n) { const r = P.nextRx[j]; return r !== -1 && r <= j + n; }

  // for asOf index, is there an earnings reaction inside the target window?
  function targetHasEarnings(S, asOf, spec) {
    const P = S._p, n = horizonN(spec), h = spec.horizon || {};
    if (h.type === 'earnings') return true;
    if (asOf < P.n - 1) return windowHasRx(P, asOf, n);       // historical evaluation
    if (!S.next) return false;                                  // live: use upcoming date
    const rxIso = S.next.t === 'bmo' ? S.next.d : nextBizDay(S.next.d);
    const k = bizDaysBetween(S.dates[asOf], rxIso);
    return k >= 1 && k <= n;
  }
  function nextBizDay(iso) { let d = new Date(dms(iso) + DAY); while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d = new Date(d.getTime() + DAY); return d.toISOString().slice(0, 10); }

  // ---------- forward simulation of one entry ----------
  // returns outcome for entering at close of index j
  function simulate(S, j, spec, costs) {
    const P = S._p, s = spec.side, L = Math.max(1, spec.leverage || 1), perp = spec.instrument === 'perp' || L > 1;
    const h = spec.horizon || { type: 'days', n: 5 };
    const n = horizonN(spec);
    const c0 = S.c[j];
    const liqDist = perp ? Math.max(0.002, 1 / L - MMR) : Infinity;
    const stop = isNum(spec.stopPct) && spec.stopPct > 0 ? spec.stopPct : null;
    const tp = isNum(spec.tpPct) && spec.tpPct > 0 ? spec.tpPct : null;
    let mae = 0, mfe = 0, exitRet = null, how = 'time', firstGap = null;
    const path = [];
    const lastK = Math.min(n, P.n - 1 - j);
    if (lastK < 1) return null;
    for (let k = 1; k <= lastK; k++) {
      const i = j + k;
      const gap = S.o[i] / c0 - 1, sGap = s * gap;
      if (k === 1) firstGap = gap;
      if (sGap < mae) mae = sGap; if (sGap > mfe) mfe = sGap;
      if (sGap <= -liqDist) { how = 'liq'; exitRet = s * -liqDist; break; }
      if (stop && sGap <= -stop) { how = 'stop-gap'; exitRet = gap; break; }
      if (tp && sGap >= tp) { how = 'tp-gap'; exitRet = gap; break; }
      if (h.type === 'overnight') { exitRet = gap; how = 'time'; path.push(gap); break; }
      const adv = s > 0 ? S.l[i] / c0 - 1 : S.h[i] / c0 - 1, sAdv = s * adv;
      const fav = s > 0 ? S.h[i] / c0 - 1 : S.l[i] / c0 - 1, sFav = s * fav;
      if (sAdv < mae) mae = sAdv; if (sFav > mfe) mfe = sFav;
      const stopFirst = stop && stop < liqDist;
      if (stopFirst && sAdv <= -stop) { how = 'stop'; exitRet = s * -stop; break; }
      if (sAdv <= -liqDist) { how = 'liq'; exitRet = s * -liqDist; break; }
      if (stop && sAdv <= -stop) { how = 'stop'; exitRet = s * -stop; break; }
      if (tp && sFav >= tp) { how = 'tp'; exitRet = s * tp; break; }
      path.push(S.c[i] / c0 - 1);
      if (k === lastK) exitRet = S.c[i] / c0 - 1;
    }
    if (exitRet === null) exitRet = S.c[j + lastK] / c0 - 1;
    // full unmanaged path for the cone (price moves, not side-adjusted)
    const cone = [];
    if (h.type === 'overnight') cone.push(S.o[j + 1] / c0 - 1);
    else for (let k = 1; k <= lastK; k++) cone.push(S.c[j + k] / c0 - 1);
    // calendar days held (for funding)
    const exitIdx = Math.min(P.n - 1, j + (h.type === 'overnight' ? 1 : lastK));
    const calDays = Math.max(h.type === 'overnight' ? 0.67 : 1, (dms(S.dates[exitIdx]) - dms(S.dates[j])) / DAY - (h.type === 'overnight' ? 0.33 : 0));
    const fee = costs && isNum(costs.fee) ? costs.fee : (perp ? FEES.perp : FEES.rtoken);
    const slip = costs && isNum(costs.slip) ? costs.slip : 0.0005;
    const fr = perp && costs && isNum(costs.funding) ? costs.funding : 0;
    const costOnMargin = L * (2 * fee + 2 * slip) + (perp ? s * fr * calDays * 3 * L : 0);
    const priceRetSide = s * exitRet;
    let rom = how === 'liq' ? -1 : L * priceRetSide;
    rom = Math.max(-1, rom - costOnMargin);
    const unmanaged = s * cone[cone.length - 1];
    return { j, date: S.dates[j], rom, priceRetSide, unmanaged, mae, mfe, how, firstGap: s * firstGap, cone, calDays, cost: costOnMargin };
  }

  // ---------- analog selection ----------
  const FEAT = ['r5', 'r20', 'lvol', 'dd52', 'spy20', 'lvix', 'btc7'];
  function featVec(P, i) { return [P.r5[i], P.r20[i], Math.log(P.vol20[i]), P.dd52[i], P.spy20[i], P.lvix[i], P.btc7[i]]; }

  function candidates(S, asOf, spec, eventAware) {
    const P = S._p, n = horizonN(spec), h = spec.horizon || { type: 'days' };
    const out = [];
    if (h.type === 'earnings') {
      for (const rx of P.rxList) { const j = rx - 1; if (j >= 1 && rx <= asOf) out.push(j); }
      return out;
    }
    const tgtE = targetHasEarnings(S, asOf, spec);
    const ctx = spec.context || {};
    const start = 260;
    for (let j = start; j + n <= asOf; j++) {
      if (!isNum(P.vol20[j]) || !isNum(P.dd52[j])) continue;
      if (h.type === 'weekend' && P.gapDays[j] < 3) continue;
      if (eventAware && windowHasRx(P, j, n) !== tgtE) continue;
      if (isNum(ctx.afterDrop) && !(P.r5[j] <= -Math.abs(ctx.afterDrop))) continue;
      if (isNum(ctx.afterRally) && !(P.r5[j] >= Math.abs(ctx.afterRally))) continue;
      if (ctx.nearHigh && !(P.dd52[j] >= -0.03)) continue;
      out.push(j);
    }
    return out;
  }

  function selectAnalogs(S, asOf, spec, opts) {
    opts = opts || {};
    const P = S._p, n = horizonN(spec), h = spec.horizon || { type: 'days' };
    const eventAware = opts.eventAware !== false;
    let cand = candidates(S, asOf, spec, eventAware);
    if (h.type === 'earnings') {
      return { idx: cand.slice().reverse(), dist: cand.map(() => 0), pool: cand.length, mode: 'all past earnings' };
    }
    if (opts.unconditional) return { idx: cand, dist: cand.map(() => 0), pool: cand.length, mode: 'unconditional' };
    const x0 = featVec(P, asOf);
    const w = [1.0, 1.0, 1.5, 0.7, 0.7, 1.0, CRYPTO_LINKED.has(S.t) ? 1.0 : 0.35];
    // standardize over candidates
    const vecs = cand.map((j) => featVec(P, j));
    const mu = [], sd = [];
    for (let k = 0; k < FEAT.length; k++) {
      const col = vecs.map((v) => v[k]).filter(isNum);
      mu[k] = mean(col); sd[k] = std(col) || 1;
    }
    const scored = [];
    for (let a = 0; a < cand.length; a++) {
      const v = vecs[a]; let d2 = 0, used = 0;
      for (let k = 0; k < FEAT.length; k++) {
        if (!isNum(v[k]) || !isNum(x0[k])) continue;
        const z = (v[k] - x0[k]) / sd[k]; d2 += w[k] * z * z; used += w[k];
      }
      if (used > 0) scored.push([cand[a], Math.sqrt(d2 / used)]);
    }
    scored.sort((p, q) => p[1] - q[1]);
    const K = Math.max(opts.minK || 40, Math.min(opts.maxK || 220, Math.round(0.12 * scored.length)));
    const spacing = Math.max(1, Math.floor(n / 2));
    const chosen = [], dist = [], taken = new Uint8Array(P.n);
    for (const [j, d] of scored) {
      if (chosen.length >= K) break;
      let ok = true;
      for (let k = Math.max(0, j - spacing + 1); k <= Math.min(P.n - 1, j + spacing - 1); k++) if (taken[k]) { ok = false; break; }
      if (!ok) continue;
      taken[j] = 1; chosen.push(j); dist.push(d);
    }
    return { idx: chosen, dist, pool: cand.length, mode: 'nearest neighbours' };
  }

  // ---------- stats ----------
  function distStats(R) {
    const s = R.slice().sort((a, b) => a - b);
    const p5 = quantile(s, 0.05);
    const tail = s.filter((x) => x <= p5 + 1e-12);
    return {
      n: R.length, win: R.filter((x) => x > 0).length / (R.length || 1), mean: mean(R), median: quantile(s, 0.5),
      p5, p10: quantile(s, 0.10), p25: quantile(s, 0.25), p75: quantile(s, 0.75), p95: quantile(s, 0.95),
      var95: -p5, cvar95: -mean(tail.length ? tail : [s[0]]), worst: s[0], best: s[s.length - 1]
    };
  }

  // ---------- stress tests ----------
  function stressTests(S, spec, M, asOf) {
    const P = S._p, END = isNum(asOf) ? asOf : S._p.n - 1, s = spec.side, L = Math.max(1, spec.leverage || 1), perp = spec.instrument === 'perp' || L > 1;
    const n = horizonN(spec), out = [];
    const onMargin = (move) => Math.max(-1, L * move);
    const liqDist = perp ? 1 / L - MMR : Infinity;
    // 1. worst overnight/weekend gap against the position
    let wg = 0, wgd = null;
    for (let j = 260; j + 1 <= END; j++) { const g = s * (S.o[j + 1] / S.c[j] - 1); if (g < wg) { wg = g; wgd = S.dates[j + 1]; } }
    out.push({ key: 'gap', name: 'Worst opening gap against you', move: wg, date: wgd, pnl: onMargin(wg), note: 'Stops cannot fill inside a gap.' });
    // 2. worst adverse excursion inside any window of your horizon
    let ww = 0, wwd = null;
    for (let j = 260; j + n <= END; j++) {
      for (let k = 1; k <= n; k++) { const ex = s > 0 ? S.l[j + k] / S.c[j] - 1 : S.h[j + k] / S.c[j] - 1; const v = s * ex; if (v < ww) { ww = v; wwd = S.dates[j]; } }
    }
    out.push({ key: 'window', name: `Worst ${n}-day adverse excursion`, move: ww, date: wwd, pnl: onMargin(ww), note: 'Path low (or high for shorts) vs. entry.' });
    // 3. COVID crash replay
    const a = P.idxOf.get('2020-02-19'), b = P.idxOf.get('2020-03-23');
    if (a !== undefined && b !== undefined && b + n <= END) {
      let wc = 0, wcd = null;
      for (let j = a; j <= b && j + n < P.n; j++) { const v = s * (S.c[Math.min(j + n, P.n - 1)] / S.c[j] - 1); if (v < wc) { wc = v; wcd = S.dates[j]; } }
      out.push({ key: 'covid', name: 'Feb–Mar 2020 crash replay', move: wc, date: wcd, pnl: onMargin(wc), note: `Worst ${n}-day close-to-close window in the 2020 crash.` });
    } else out.push({ key: 'covid', name: 'Feb–Mar 2020 crash replay', move: null, date: null, pnl: null, note: 'Not listed in 2020.' });
    // 4. earnings shock
    if (P.rxList.length) {
      let we = 0, wed = null;
      const rxs = P.rxList.filter((rx) => rx <= END);
      for (const rx of rxs) { const v = s * (S.c[rx] / S.c[rx - 1] - 1); if (v < we) { we = v; wed = S.dates[rx]; } }
      const abs = rxs.map((rx) => Math.abs(S.c[rx] / S.c[rx - 1] - 1));
      out.push({ key: 'earn', name: 'Worst earnings reaction against you', move: we, date: wed, pnl: onMargin(we), note: `Avg absolute earnings-day move: ${(mean(abs) * 100).toFixed(1)}%.` });
    }
    // 5. weekend crypto shock (beta of Monday gap to BTC weekend move, since 2023)
    const beta = btcWeekendBeta(S, M, END);
    if (beta) {
      const mv = -Math.abs(beta.beta * 0.10);
      out.push({ key: 'btc', name: 'Weekend crypto shock (BTC ±10%)', move: mv, date: null, pnl: onMargin(mv), note: `Monday-gap beta to BTC weekend move: ${beta.beta.toFixed(2)} (R² ${beta.r2.toFixed(2)}, n=${beta.n}).`, beta });
    }
    // 6. distance to liquidation
    if (perp) out.push({ key: 'liq', name: 'Price move that liquidates you', move: -liqDist, date: null, pnl: -1, note: `Isolated margin, ${L}x, MMR ${MMR * 100}% (assumed).` });
    return out;
  }

  function btcWeekendBeta(S, M, END) {
    if (!M || !M.BTC) return null;
    const btcAt = asOfLookup(M.BTC.dates, M.BTC.c), P = S._p;
    const xs = [], ys = [];
    const lastJ = isNum(END) ? END - 1 : P.n - 2;
    const fromIso = new Date(dms(S.dates[Math.min(lastJ + 1, P.n - 1)]) - 3 * 365 * DAY).toISOString().slice(0, 10);
    for (let j = 260; j <= lastJ; j++) {
      if (P.gapDays[j] < 3 || S.dates[j] < fromIso) continue;
      const fri = S.dates[j], sun = new Date(dms(S.dates[j + 1]) - DAY).toISOString().slice(0, 10);
      const bx = btcAt(sun) / btcAt(fri) - 1, gy = S.o[j + 1] / S.c[j] - 1;
      if (isNum(bx) && isNum(gy)) { xs.push(bx); ys.push(gy); }
    }
    if (xs.length < 30) return null;
    const mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < xs.length; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
    const beta = sxy / sxx, r2 = (sxy * sxy) / (sxx * syy);
    return { beta, r2, n: xs.length };
  }

  // ---------- main analysis ----------
  function analyze(S, M, spec, opts) {
    opts = opts || {};
    const P = S._p;
    const asOf = isNum(opts.asOf) ? opts.asOf : P.n - 1;
    spec = Object.assign({ side: 1, leverage: 1, margin: 1000, instrument: 'rtoken', horizon: { type: 'days', n: 5 }, account: 10000, riskPct: 2 }, spec);
    if (spec.leverage > 1) spec.instrument = 'perp';
    const costs = opts.costs || {};
    const sel = selectAnalogs(S, asOf, spec, opts);
    let outs = sel.idx.map((j) => simulate(S, j, spec, costs)).filter(Boolean);
    const R = outs.map((o) => o.rom);
    const evWin = targetHasEarnings(S, asOf, spec);
    // Tail calibration: stretch the downside of the analog distribution by k (fit on 2018-2022 walk-forward
    // data only; validated out-of-sample on 2023-2026). Empirical tails from 40-220 analogs are too thin.
    const tailK = isNum(opts.tailK) ? opts.tailK : (evWin ? TAIL_K.event : TAIL_K.normal);
    const medR = quantile(R.slice().sort((a, b) => a - b), 0.5);
    const Rc = R.map((x) => x < medR ? Math.max(-1, medR + tailK * (x - medR)) : x);
    const st = distStats(Rc);
    const stRaw = distStats(R);
    const pStop = outs.filter((o) => o.how === 'stop' || o.how === 'stop-gap').length / (outs.length || 1);
    const pTp = outs.filter((o) => o.how === 'tp' || o.how === 'tp-gap').length / (outs.length || 1);
    const pLiq = outs.filter((o) => o.how === 'liq').length / (outs.length || 1);
    const pGapStop = outs.filter((o) => o.how === 'stop-gap').length / (outs.length || 1);
    // loss decomposition: share of total losses explained by the first opening gap
    let lossTot = 0, lossGap = 0;
    const L = Math.max(1, spec.leverage || 1);
    for (const o of outs) if (o.rom < 0) { lossTot += -o.rom; lossGap += Math.min(-o.rom, Math.max(0, -o.firstGap * L)); }
    const gapShare = lossTot > 0 ? lossGap / lossTot : 0;
    // MAE of eventual winners (unmanaged) -> stop placement hint
    const winMae = outs.filter((o) => o.unmanaged > 0).map((o) => -o.mae).sort((a, b) => a - b);
    const maeAll = outs.map((o) => -o.mae).sort((a, b) => a - b);
    // unconditional baseline (all comparable history, event-aware)
    let base = null;
    if (!opts.skipBaseline) {
      const all = selectAnalogs(S, asOf, spec, Object.assign({}, opts, { unconditional: true }));
      const ob = all.idx.map((j) => simulate(S, j, spec, costs)).filter(Boolean);
      const Rb = ob.map((o) => o.rom);
      const medB = quantile(Rb.slice().sort((a, b) => a - b), 0.5);
      base = distStats(Rb.map((x) => x < medB ? Math.max(-1, medB + tailK * (x - medB)) : x));
      base.pLiq = ob.filter((o) => o.how === 'liq').length / (ob.length || 1);
    }
    // cone quantiles
    const H = outs.length ? Math.max(...outs.map((o) => o.cone.length)) : 0, cone = [];
    for (let k = 0; k < H; k++) {
      const col = outs.map((o) => o.cone[k]).filter(isNum).sort((a, b) => a - b);
      cone.push({ k: k + 1, p5: quantile(col, 0.05), p25: quantile(col, 0.25), p50: quantile(col, 0.5), p75: quantile(col, 0.75), p95: quantile(col, 0.95) });
    }
    const res = {
      spec, asOf, asOfDate: S.dates[asOf], ticker: S.t, name: S.name, price: S.c[asOf],
      analogs: outs.map((o, i) => Object.assign(o, { dist: sel.dist[i] })), pool: sel.pool, selMode: sel.mode,
      stats: st, statsRaw: stRaw, tailK, pStop, pTp, pLiq, pGapStop, gapShare,
      maeWinP80: quantile(winMae, 0.8), maeMedian: quantile(maeAll, 0.5), maeP90: quantile(maeAll, 0.9),
      base, cone, eventInWindow: evWin,
      state: { r5: P.r5[asOf], r20: P.r20[asOf], vol20: P.vol20[asOf], dd52: P.dd52[asOf], spy20: P.spy20[asOf], vix: Math.exp(P.lvix[asOf]), btc7: P.btc7[asOf],
        volPct: pctRank(Array.from(P.vol20).filter(isNum), P.vol20[asOf]) }
    };
    if (!opts.light) {
      res.stress = stressTests(S, spec, M, asOf);
      res.sizing = sizing(S, M, spec, res, opts);
      res.verdict = verdict(res);
      res.facts = facts(S, res);
    } else {
      res.verdict = verdict(res);
    }
    return res;
  }

  function pctRank(arr, x) { if (!isNum(x)) return NaN; let k = 0; for (const v of arr) if (v <= x) k++; return k / arr.length; }

  // ---------- sizing ----------
  function sizing(S, M, spec, res, opts) {
    const budget = spec.account * spec.riskPct / 100;
    const cvar$ = res.stats.cvar95 * spec.margin;
    const out = { budget, cvar$, var$: res.stats.var95 * spec.margin, within: cvar$ <= budget };
    if (!out.within && res.stats.cvar95 > 0) {
      out.marginSameLev = Math.max(0, Math.floor(budget / res.stats.cvar95));
      // try lower leverage with same margin
      let L = spec.leverage, best = null;
      const steps = [10, 8, 6, 5, 4, 3, 2.5, 2, 1.5, 1].filter((x) => x < L);
      for (const l2 of steps) {
        const r2 = analyze(S, M, Object.assign({}, spec, { leverage: l2, instrument: l2 > 1 ? 'perp' : spec.instrument }), Object.assign({}, opts, { light: true, skipBaseline: true }));
        if (r2.stats.cvar95 * spec.margin <= budget) { best = { leverage: l2, cvar$: r2.stats.cvar95 * spec.margin, pLiq: r2.pLiq }; break; }
      }
      out.levSameMargin = best;
    }
    return out;
  }

  // ---------- verdict ----------
  function verdict(res) {
    const sp = res.spec, st = res.stats, reasons = [];
    const budget = sp.account * sp.riskPct / 100, cvar$ = st.cvar95 * sp.margin;
    const L = Math.max(1, sp.leverage || 1);
    const ev = res.eventInWindow, gappy = ['weekend', 'overnight', 'earnings'].includes((sp.horizon || {}).type) || ev;
    const baseLiq = res.base ? res.base.pLiq : 0;
    let level = 'PASS';
    if (res.pLiq >= 0.05 || baseLiq >= 0.03) { level = 'RETHINK'; reasons.push(`Liquidation hit in ${(res.pLiq * 100).toFixed(0)}% of similar setups (${(baseLiq * 100).toFixed(1)}% across all history).`); }
    if (cvar$ > 2 * budget && (ev || (gappy && L >= 3))) { level = 'RETHINK'; reasons.push(`Tail loss (CVaR95 $${fmt(cvar$)}) is ${(cvar$ / budget).toFixed(1)}× your risk budget, with gap/event risk in the window.`); }
    if (level === 'PASS' && cvar$ > budget) { level = 'RESIZE'; reasons.push(`Tail loss (CVaR95 $${fmt(cvar$)}) exceeds your risk budget of $${fmt(budget)}.`); }
    if (level === 'PASS' && ev) { level = 'HEDGE'; reasons.push('An earnings release falls inside your holding window — the outcome is dominated by one gap.'); }
    if (level === 'PASS' && res.gapShare > 0.5 && L >= 2) { level = 'HEDGE'; reasons.push(`${(res.gapShare * 100).toFixed(0)}% of historical losses came from the opening gap, which a stop cannot protect.`); }
    const wipe = (res.stress || []).filter((t) => t.key !== 'liq' && isNum(t.pnl) && t.pnl <= -0.999);
    if (level === 'PASS' && wipe.length && L >= 2) { level = 'HEDGE'; reasons.push(`Within budget on typical days, but ${wipe.length === 1 ? 'one stress scenario' : wipe.length + ' stress scenarios'} (${wipe.map((t) => t.name.toLowerCase()).join('; ')}) would wipe out the full margin.`); }
    if (level === 'PASS') reasons.push(`Tail loss (CVaR95 $${fmt(cvar$)}) is within your $${fmt(budget)} risk budget.`);
    if (st.n < 30) reasons.push(`Small sample (${st.n} analogs) — treat probabilities as rough.`);
    return { level, reasons };
  }

  function fmt(x) { if (!isNum(x)) return '—'; const a = Math.abs(x); return a >= 1000 ? Math.round(x).toLocaleString('en-US') : a >= 100 ? x.toFixed(0) : x.toFixed(2); }

  // ---------- facts (the only numbers an LLM may use) ----------
  function facts(S, r) {
    const sp = r.spec, st = r.stats, pc = (x) => isNum(x) ? +(x * 100).toFixed(1) : null, d$ = (x) => isNum(x) ? Math.round(x) : null;
    const f = {
      ticker: S.t, company: S.name, as_of_close: r.asOfDate, last_close: r.price,
      side: sp.side > 0 ? 'long' : 'short', instrument: sp.instrument === 'perp' ? `${S.t}USDT perpetual` : `r${S.t} (tokenized stock, spot)`, leverage: sp.leverage,
      margin_usd: sp.margin, notional_usd: sp.margin * sp.leverage, horizon: hLabel(sp.horizon), stop_pct: sp.stopPct ? pc(sp.stopPct) : null, take_profit_pct: sp.tpPct ? pc(sp.tpPct) : null,
      account_usd: sp.account, risk_budget_usd: d$(sp.account * sp.riskPct / 100),
      analogs: st.n, analog_pool: r.pool, earnings_in_window: r.eventInWindow,
      win_rate_pct: pc(st.win), median_return_on_margin_pct: pc(st.median), mean_return_on_margin_pct: pc(st.mean),
      p5_return_on_margin_pct: pc(st.p5), p95_return_on_margin_pct: pc(st.p95), var95_usd: d$(st.var95 * sp.margin), cvar95_usd: d$(st.cvar95 * sp.margin),
      worst_analog_return_on_margin_pct: pc(st.worst), prob_stop_pct: pc(r.pStop), prob_take_profit_pct: pc(r.pTp), prob_liquidation_pct: pc(r.pLiq),
      loss_share_from_opening_gap_pct: pc(r.gapShare), median_adverse_excursion_pct: pc(r.maeMedian), p90_adverse_excursion_pct: pc(r.maeP90), winners_p80_adverse_excursion_pct: pc(r.maeWinP80),
      baseline_win_rate_pct: r.base ? pc(r.base.win) : null, baseline_cvar95_usd: r.base ? d$(r.base.cvar95 * sp.margin) : null,
      trailing_5d_return_pct: pc(r.state.r5), trailing_20d_return_pct: pc(r.state.r20), realized_vol_20d_pct: pc(r.state.vol20), vol_percentile_pct: pc(r.state.volPct), drawdown_from_52w_high_pct: pc(r.state.dd52), vix: isNum(r.state.vix) ? +r.state.vix.toFixed(1) : null, btc_7d_return_pct: pc(r.state.btc7),
      next_earnings: nextEarnLabel(S, r.asOf),
      verdict: r.verdict.level
    };
    for (const t of r.stress || []) if (isNum(t.move)) { f[`stress_${t.key}_move_pct`] = pc(t.move); f[`stress_${t.key}_pnl_usd`] = d$(t.pnl * sp.margin); if (t.date) f[`stress_${t.key}_date`] = t.date; }
    if (r.sizing) { f.suggested_margin_same_leverage_usd = r.sizing.marginSameLev ?? null; f.suggested_leverage_same_margin = r.sizing.levSameMargin ? r.sizing.levSameMargin.leverage : null; }
    return f;
  }
  function nextEarnLabel(S, asOf) {
    const P = S._p;
    if (asOf < P.n - 1) {           // historical replay: next release scheduled after that date
      const e = (S.earn || []).find((x) => { const i = P.idxOf.get(x.rx); return i !== undefined && i > asOf; });
      return e ? `${e.d} ${e.t === 'amc' ? 'after close' : e.t === 'bmo' ? 'before open' : ''}`.trim() : null;
    }
    return S.next ? `${S.next.d}${S.next.est ? ' (estimated)' : ''} ${S.next.t === 'amc' ? 'after close' : S.next.t === 'bmo' ? 'before open' : ''}`.trim() : null;
  }
  function hLabel(h) { h = h || {}; if (h.type === 'weekend') return 'over the weekend (Fri close → Mon close)'; if (h.type === 'overnight') return 'overnight (close → next open)'; if (h.type === 'earnings') return 'through the next earnings release (close before → close after)'; return `${h.n || 5} trading days`; }

  return { TAIL_K, prepare, analyze, simulate, selectAnalogs, distStats, stressTests, btcWeekendBeta, quantile, hLabel, horizonN, fmt, FEES, MMR, bizDaysBetween, targetHasEarnings };
});
