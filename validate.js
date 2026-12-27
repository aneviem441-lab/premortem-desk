// Walk-forward validation of PreMortem risk estimates.
// For each random historical trade idea, predict the outcome distribution using ONLY analogs whose
// forward windows closed before the entry date, then compare with what actually happened.
const fs = require('fs');
const PM = require('./site/engine.js');
const D = './site/data/';
const mk = JSON.parse(fs.readFileSync(D + 'market.json'));
const load = (t) => JSON.parse(fs.readFileSync(D + t + '.json'));
const TICK = ['NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'AMD', 'AVGO', 'MU', 'PLTR', 'COIN', 'MSTR', 'HOOD', 'SPY', 'QQQ'];
const SPY = load('SPY'); PM.prepare(SPY, { VIX: mk.VIX, BTC: mk.BTC });
const M = { SPY, VIX: mk.VIX, BTC: mk.BTC };
const SER = {};
for (const t of TICK) { SER[t] = t === 'SPY' ? SPY : load(t); if (t !== 'SPY') PM.prepare(SER[t], M); }

let seed = 20261010;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (arr, w) => { if (!w) return arr[Math.floor(rnd() * arr.length)]; const s = w.reduce((a, b) => a + b, 0); let x = rnd() * s; for (let i = 0; i < arr.length; i++) { x -= w[i]; if (x <= 0) return arr[i]; } return arr[arr.length - 1]; };

const N = +(process.argv[2] || 3000);
const MIN_HIST = 520; // need ~2y of history before the first evaluated entry
const rows = [];
const t0 = Date.now();
for (let s = 0; s < N; s++) {
  const t = pick(TICK);
  const S = SER[t], P = S._p;
  const htype = pick(['days', 'weekend', 'overnight', 'earnings'], [60, 15, 10, 15]);
  let horizon, asOf;
  if (htype === 'earnings') {
    const rxs = P.rxList.filter((rx) => rx - 1 >= MIN_HIST + 260 && rx < P.n);
    if (!rxs.length) { s--; continue; }
    const rx = pick(rxs); asOf = rx - 1; horizon = { type: 'earnings' };
  } else if (htype === 'weekend') {
    const fr = []; for (let j = MIN_HIST + 260; j < P.n - 2; j++) if (P.gapDays[j] >= 3) fr.push(j);
    asOf = pick(fr); horizon = { type: 'weekend' };
  } else if (htype === 'overnight') {
    asOf = MIN_HIST + 260 + Math.floor(rnd() * (P.n - 2 - MIN_HIST - 260)); horizon = { type: 'overnight' };
  } else {
    const n = pick([1, 3, 5, 10, 20]);
    asOf = MIN_HIST + 260 + Math.floor(rnd() * (P.n - 1 - n - MIN_HIST - 260)); horizon = { type: 'days', n };
  }
  if (asOf < MIN_HIST + 260) { s--; continue; }
  const lev = pick([1, 2, 3, 5, 10], [30, 20, 25, 15, 10]);
  const spec = {
    ticker: t, side: rnd() < 0.5 ? 1 : -1, leverage: lev, instrument: lev > 1 ? 'perp' : 'rtoken', margin: pick([500, 1000, 2000, 3000]),
    horizon, stopPct: rnd() < 0.6 ? undefined : pick([0.03, 0.05, 0.08, 0.10]), account: 10000, riskPct: 2
  };
  const A = PM.analyze(S, M, spec, { asOf, light: true });
  const C = PM.analyze(S, M, spec, { asOf, light: true, skipBaseline: true, eventAware: false });
  const real = PM.simulate(S, asOf, Object.assign({}, A.spec), {});
  if (!real || !A.stats.n) continue;
  rows.push({
    t, date: S.dates[asOf], oos: S.dates[asOf] >= '2023-01-01', htype, n: PM.horizonN(spec), lev, side: spec.side, margin: spec.margin, stop: !!spec.stopPct,
    ev: A.eventInWindow, verdict: A.verdict.level, nA: A.stats.n,
    real: real.rom, realLiq: real.how === 'liq',
    A: { med: A.stats.median, p5: A.stats.p5, p95: A.stats.p95, ploss: 1 - A.stats.win, cvar: A.stats.cvar95, pliq: A.pLiq },
    B: { med: A.base.median, p5: A.base.p5, p95: A.base.p95, ploss: 1 - A.base.win, cvar: A.base.cvar95, pliq: A.base.pLiq },
    C: { med: C.stats.median, p5: C.stats.p5, p95: C.stats.p95, ploss: 1 - C.stats.win, cvar: C.stats.cvar95, pliq: C.pLiq }
  });
  if (s % 250 === 0) process.stderr.write(`${s}/${N} ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
}

function metrics(rs, k) {
  const n = rs.length; if (!n) return null;
  let br = 0, cov = 0, pin = 0, bri = 0, tailHit = 0;
  for (const r of rs) {
    const m = r[k], y = r.real;
    if (y < m.p5) br++;
    if (y >= m.p5 && y <= m.p95) cov++;
    const q = 0.05; pin += y >= m.p5 ? q * (y - m.p5) : (1 - q) * (m.p5 - y);
    const L = y < 0 ? 1 : 0; bri += (m.ploss - L) ** 2;
  }
  return { n, breach95: br / n, cover90: cov / n, pinball05: pin / n, brier: bri / n };
}
function byVerdict(rs) {
  const out = {};
  for (const lv of ['PASS', 'HEDGE', 'RESIZE', 'RETHINK']) {
    const g = rs.filter((r) => r.verdict === lv); if (!g.length) continue;
    const loss$ = g.map((r) => -r.real * r.margin);
    out[lv] = {
      n: g.length, meanROM: g.reduce((a, r) => a + r.real, 0) / g.length,
      liqRate: g.filter((r) => r.realLiq).length / g.length,
      budgetBreach: loss$.filter((x) => x > 200).length / g.length,
      bigLoss50: g.filter((r) => r.real <= -0.5).length / g.length
    };
  }
  return out;
}
const sets = { all: rows, oos: rows.filter((r) => r.oos), dev: rows.filter((r) => !r.oos) };
const res = { generated: new Date().toISOString(), N: rows.length, seed: 20261010, split: 'OOS = entries on/after 2023-01-01; analogs always strictly before the entry date', methods: { A: 'PreMortem (event-aware nearest-neighbour analogs)', B: 'All comparable history (event-aware, no similarity)', C: 'Nearest-neighbour analogs, event-blind' }, sets: {} };
for (const [name, rs] of Object.entries(sets)) {
  res.sets[name] = {
    n: rs.length,
    A: metrics(rs, 'A'), B: metrics(rs, 'B'), C: metrics(rs, 'C'),
    earningsWindow: { n: rs.filter((r) => r.ev).length, A: metrics(rs.filter((r) => r.ev), 'A'), C: metrics(rs.filter((r) => r.ev), 'C'), B: metrics(rs.filter((r) => r.ev), 'B') },
    byHorizon: Object.fromEntries(['days', 'weekend', 'overnight', 'earnings'].map((h) => [h, { A: metrics(rs.filter((r) => r.htype === h), 'A'), B: metrics(rs.filter((r) => r.htype === h), 'B') }])),
    byVerdict: byVerdict(rs)
  };
}
fs.writeFileSync('./site/data/validation.json', JSON.stringify(res));
fs.writeFileSync('./validation_rows.json', JSON.stringify(rows));
console.log(JSON.stringify(res.sets.oos, null, 1));
console.log('time', ((Date.now() - t0) / 1000).toFixed(0), 's');
