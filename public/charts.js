/* PreMortem — tiny SVG charts (no dependencies). */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
  const pct = (x, d = 1) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  function frame(container, h) {
    container.innerHTML = '';
    const w = Math.max(280, container.clientWidth || 600);
    const svg = el('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: h, role: 'img' }, container);
    return { svg, w, h };
  }

  // Cone of analog price paths with stop / take-profit / liquidation levels.
  function cone(container, res, opts) {
    opts = opts || {};
    const { svg, w, h } = frame(container, opts.height || 260);
    const pad = { l: 52, r: 86, t: 14, b: 28 };
    const C = res.cone; if (!C.length) return;
    const H = C.length;
    const sp = res.spec, s = sp.side, L = Math.max(1, sp.leverage || 1);
    const liq = (sp.instrument === 'perp' || L > 1) ? (1 / L - 0.01) : null;
    const levels = [];
    if (sp.stopPct) levels.push({ y: -s * sp.stopPct, label: 'stop', color: css('--warn') });
    if (sp.tpPct) levels.push({ y: s * sp.tpPct, label: 'target', color: css('--good') });
    if (liq) levels.push({ y: -s * liq, label: 'liquidation', color: css('--bad') });
    const paths = res.analogs.slice(0, 40).map((a) => a.cone);
    let lo = Math.min(0, ...C.map((c) => c.p5)), hi = Math.max(0, ...C.map((c) => c.p95));
    for (const p of paths) for (const v of p) { if (v < lo) lo = Math.max(v, lo - 0.05); if (v > hi) hi = Math.min(v, hi + 0.05); }
    for (const lv of levels) if (Math.abs(lv.y) < Math.max(Math.abs(lo), Math.abs(hi)) * 1.6) { lo = Math.min(lo, lv.y); hi = Math.max(hi, lv.y); }
    const span = hi - lo || 0.01; lo -= span * 0.08; hi += span * 0.08;
    const X = (k) => pad.l + (w - pad.l - pad.r) * (k / H);
    const Y = (v) => pad.t + (h - pad.t - pad.b) * (1 - (v - lo) / (hi - lo));
    // grid
    const ticks = niceTicks(lo, hi, 5);
    for (const t of ticks) {
      el('line', { x1: pad.l, x2: w - pad.r, y1: Y(t), y2: Y(t), stroke: css('--grid'), 'stroke-width': 1 }, svg);
      const tx = el('text', { x: pad.l - 8, y: Y(t) + 4, 'text-anchor': 'end', class: 'ax' }, svg); tx.textContent = pct(t, Math.abs(hi - lo) < 0.06 ? 1 : 0);
    }
    for (let k = 0; k <= H; k++) {
      if (H > 12 && k % Math.ceil(H / 8) !== 0 && k !== H) continue;
      const tx = el('text', { x: X(k), y: h - 8, 'text-anchor': 'middle', class: 'ax' }, svg);
      tx.textContent = k === 0 ? 'entry' : (H === 1 ? (sp.horizon.type === 'overnight' ? 'next open' : 'exit') : 'd' + k);
    }
    el('line', { x1: pad.l, x2: w - pad.r, y1: Y(0), y2: Y(0), stroke: css('--muted'), 'stroke-width': 1, 'stroke-dasharray': '3 3' }, svg);
    // faint analog paths
    for (const p of paths) {
      const d = 'M' + X(0) + ',' + Y(0) + p.map((v, k) => ' L' + X(k + 1) + ',' + Y(v)).join('');
      el('path', { d, fill: 'none', stroke: css('--line'), 'stroke-width': 1, opacity: 0.22 }, svg);
    }
    const band = (a, b, op) => {
      const top = [[0, 0], ...C.map((c, k) => [k + 1, c[a]])], bot = [[0, 0], ...C.map((c, k) => [k + 1, c[b]])].reverse();
      const d = 'M' + top.map(([k, v]) => X(k) + ',' + Y(v)).join(' L') + ' L' + bot.map(([k, v]) => X(k) + ',' + Y(v)).join(' L') + 'Z';
      el('path', { d, fill: css('--accent'), opacity: op }, svg);
    };
    band('p95', 'p5', 0.12); band('p75', 'p25', 0.22);
    const md = 'M' + X(0) + ',' + Y(0) + C.map((c, k) => ' L' + X(k + 1) + ',' + Y(c.p50)).join('');
    el('path', { d: md, fill: 'none', stroke: css('--accent'), 'stroke-width': 2.2 }, svg);
    // levels
    for (const lv of levels) {
      if (lv.y < lo || lv.y > hi) continue;
      el('line', { x1: pad.l, x2: w - pad.r, y1: Y(lv.y), y2: Y(lv.y), stroke: lv.color, 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }, svg);
      const t = el('text', { x: w - pad.r + 6, y: Y(lv.y) + 4, class: 'lvl', fill: lv.color }, svg); t.textContent = lv.label + ' ' + pct(lv.y, 1);
    }
    // end labels
    const last = C[C.length - 1];
    [['p95', '95th'], ['p50', 'median'], ['p5', '5th']].forEach(([k, lab]) => {
      const t = el('text', { x: w - pad.r + 6, y: Y(last[k]) + 4, class: 'endl' }, svg); t.textContent = `${lab} ${pct(last[k], 1)}`;
    });
  }

  // Histogram of return on margin with VaR / CVaR markers.
  function hist(container, res, opts) {
    opts = opts || {};
    const { svg, w, h } = frame(container, opts.height || 220);
    const pad = { l: 40, r: 16, t: 18, b: 30 };
    const tk = res.tailK || 1, med = res.statsRaw ? res.statsRaw.median : res.stats.median;
    const R = res.analogs.map((a) => a.rom < med ? Math.max(-1, med + tk * (a.rom - med)) : a.rom);
    if (!R.length) return;
    let lo = Math.min(...R), hi = Math.max(...R);
    lo = Math.min(lo, -res.stats.cvar95); const span = (hi - lo) || 0.02; lo -= span * 0.04; hi += span * 0.04;
    const nb = Math.min(28, Math.max(10, Math.round(Math.sqrt(R.length) * 2)));
    const bw = (hi - lo) / nb, bins = new Array(nb).fill(0);
    for (const r of R) bins[Math.min(nb - 1, Math.floor((r - lo) / bw))]++;
    const mx = Math.max(...bins);
    const X = (v) => pad.l + (w - pad.l - pad.r) * ((v - lo) / (hi - lo));
    const Y = (c) => pad.t + (h - pad.t - pad.b) * (1 - c / mx);
    for (let i = 0; i < nb; i++) {
      const x0 = lo + i * bw, mid = x0 + bw / 2;
      el('rect', { x: X(x0) + 1, y: Y(bins[i]), width: Math.max(1, X(x0 + bw) - X(x0) - 2), height: Y(0) - Y(bins[i]), fill: mid < 0 ? css('--bad') : css('--good'), opacity: mid < -res.stats.var95 ? 0.95 : 0.6, rx: 2 }, svg);
    }
    el('line', { x1: pad.l, x2: w - pad.r, y1: Y(0), y2: Y(0), stroke: css('--grid') }, svg);
    for (const t of niceTicks(lo, hi, 6)) { const tx = el('text', { x: X(t), y: h - 10, 'text-anchor': 'middle', class: 'ax' }, svg); tx.textContent = pct(t, 0); }
    const mark = (v, label, color, dy) => {
      el('line', { x1: X(v), x2: X(v), y1: pad.t - 4, y2: Y(0), stroke: color, 'stroke-width': 1.5, 'stroke-dasharray': '4 3' }, svg);
      const t = el('text', { x: X(v) + 4, y: pad.t + 8 + (dy || 0), class: 'lvl', fill: color }, svg); t.textContent = label;
    };
    mark(-res.stats.var95, '1-in-20: ' + pct(-res.stats.var95, 0), css('--bad'), 0);
    mark(res.stats.median, 'median ' + pct(res.stats.median, 1), css('--text'), 14);
  }

  function bars(container, rows, opts) {
    // rows: [{label, value, color, fmt}]
    opts = opts || {};
    const { svg, w } = frame(container, rows.length * 30 + 10);
    const max = opts.max || Math.max(...rows.map((r) => r.value), 1e-9);
    const lw = opts.labelWidth || 120;
    rows.forEach((r, i) => {
      const y = 6 + i * 30;
      const t = el('text', { x: 0, y: y + 15, class: 'ax' }, svg); t.textContent = r.label;
      el('rect', { x: lw, y, width: Math.max(2, (w - lw - 70) * (r.value / max)), height: 20, rx: 3, fill: r.color || css('--accent'), opacity: 0.85 }, svg);
      const v = el('text', { x: lw + Math.max(2, (w - lw - 70) * (r.value / max)) + 6, y: y + 15, class: 'endl' }, svg); v.textContent = r.fmt ? r.fmt(r.value) : r.value;
    });
    if (opts.target != null) {
      const x = lw + (w - lw - 70) * (opts.target / max);
      el('line', { x1: x, x2: x, y1: 0, y2: rows.length * 30 + 6, stroke: css('--text'), 'stroke-dasharray': '3 3' }, svg);
    }
  }

  function niceTicks(lo, hi, n) {
    const span = hi - lo, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0))), r = step0 / mag;
    const step = (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
    const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(+v.toFixed(10));
    return out;
  }

  root.PMCharts = { cone, hist, bars };
})(typeof self !== 'undefined' ? self : this);
