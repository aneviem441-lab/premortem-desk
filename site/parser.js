/* PreMortem — offline natural-language trade-idea parser (no LLM needed).
 * Turns "long NVDA 3x over the weekend with $2k margin, stop 6%" into a structured spec.
 * When an LLM is connected, the LLM produces the same JSON schema instead; this parser is the fallback.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PMParse = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const TICKERS = ['NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'AMD', 'AVGO', 'MU', 'PLTR', 'COIN', 'MSTR', 'HOOD', 'SPY', 'QQQ'];
  const ALIASES = {
    nvidia: 'NVDA', tesla: 'TSLA', apple: 'AAPL', microsoft: 'MSFT', amazon: 'AMZN', meta: 'META', facebook: 'META', google: 'GOOGL', alphabet: 'GOOGL', goog: 'GOOGL',
    broadcom: 'AVGO', micron: 'MU', palantir: 'PLTR', coinbase: 'COIN', microstrategy: 'MSTR', strategy: 'MSTR', robinhood: 'HOOD',
    's&p': 'SPY', 'sp500': 'SPY', 's&p500': 'SPY', 'spx': 'SPY', nasdaq: 'QQQ', 'nasdaq-100': 'QQQ', ndx: 'QQQ', 'advanced micro devices': 'AMD'
  };
  const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, an: 1 };

  function money(numStr, suffix) {
    let v = parseFloat(String(numStr).replace(/,/g, ''));
    const s = (suffix || '').toLowerCase();
    if (s === 'k') v *= 1e3; else if (s === 'm' || s === 'mm') v *= 1e6;
    return v;
  }

  function parse(text, defaults) {
    const d = Object.assign({ side: 1, leverage: 1, margin: 1000, horizon: { type: 'days', n: 5 }, account: 10000, riskPct: 2, instrument: 'rtoken' }, defaults || {});
    const t = ' ' + String(text || '').replace(/[’']/g, "'") + ' ';
    const low = t.toLowerCase();
    const spec = JSON.parse(JSON.stringify(d));
    const notes = [], found = {};

    // ticker (rNVDA / $NVDA / NVDAUSDT / names)
    let tk = null;
    const m1 = t.match(/\b[rR]?\$?([A-Z]{2,5})(?:USDT)?\b/g);
    if (m1) for (const raw of m1) {
      let s = raw.replace(/^\$/, '').replace(/USDT$/, '');
      if (/^r[A-Z]{2,5}$/.test(s)) s = s.slice(1);
      s = s.replace(/^R(?=[A-Z]{3,5}$)/, (x) => TICKERS.includes(s.slice(1)) ? '' : x);
      if (TICKERS.includes(s)) { tk = s; break; }
    }
    if (!tk) {
      const lowNames = Object.keys(ALIASES).sort((a, b) => b.length - a.length);
      for (const nm of lowNames) { const re = new RegExp('(^|[^a-z])' + nm.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&') + '([^a-z]|$)'); if (re.test(low)) { tk = ALIASES[nm]; break; } }
    }
    if (!tk) { const m2 = low.match(/\b(nvda|tsla|aapl|msft|amzn|meta|googl|amd|avgo|mu|pltr|coin|mstr|hood|spy|qqq)\b/); if (m2) tk = m2[1].toUpperCase(); }
    if (tk) { spec.ticker = tk; found.ticker = true; } else { spec.ticker = d.ticker || 'NVDA'; notes.push(`No supported ticker found — using ${spec.ticker}.`); }
    if (/\br[A-Z]{2,5}\b/.test(t) || /\brtoken|tokeni[sz]ed|\bspot\b/.test(low)) spec.instrument = 'rtoken';

    // side
    if (/\b(short|shorting|sell(ing)? short|bearish|puts|fade|go short)\b/.test(low)) { spec.side = -1; found.side = true; }
    else if (/\b(long|buy|buying|bullish|calls?|go long|add|accumulate)\b/.test(low)) { spec.side = 1; found.side = true; }

    // leverage
    const lev = low.match(/(\d+(?:\.\d+)?)\s*x\b/) || low.match(/leverage(?: of)?\s*(\d+(?:\.\d+)?)/) || low.match(/(\d+(?:\.\d+)?)\s*(?:times|×)\s*(?:leverage|lev)?/);
    if (lev) { spec.leverage = Math.max(1, Math.min(50, parseFloat(lev[1]))); found.leverage = true; }
    if (spec.leverage > 1 || /\b(perp|perpetual|futures?|contract)\b/.test(low)) spec.instrument = 'perp';
    if (spec.instrument === 'rtoken' && spec.leverage > 1) spec.instrument = 'perp';

    // account size
    const acc = low.match(/(?:account|portfolio|capital|bankroll)(?: size)?(?: of| is|:)?\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m)?/) || low.match(/\$\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\s*(?:account|portfolio)/);
    if (acc) { spec.account = money(acc[1], acc[2]); found.account = true; }
    const risk = low.match(/risk(?:ing)?\s*(?:budget|max|of)?\s*(\d+(?:\.\d+)?)\s*%/) || low.match(/(\d+(?:\.\d+)?)\s*%\s*(?:of (?:my )?(?:account|portfolio))?\s*risk/);
    if (risk) { spec.riskPct = parseFloat(risk[1]); found.risk = true; }

    // size: margin vs notional
    const cleaned = acc ? low.replace(acc[0], ' ') : low;
    const NUM = '(\\d[\\d,]*(?:\\.\\d+)?)(?![\\d,.])\\s*(k|m)?(?!\\s*x\\b)';
    const notional = cleaned.match(new RegExp('\\$\\s*' + NUM + '\\s*(?:usdt?\\s*)?(?:notional|position|exposure|worth)')) || cleaned.match(new RegExp('(?:notional|position(?: size)?|exposure)(?: of)?\\s*\\$?\\s*' + NUM));
    const marg = cleaned.match(new RegExp('\\$\\s*' + NUM + '\\s*(?:usdt?\\s*)?(?:margin|collateral)')) || cleaned.match(new RegExp('(?:margin|collateral)(?: of)?\\s*\\$?\\s*' + NUM)) || cleaned.match(new RegExp('\\b' + NUM + '\\s*(?:usdt?|usd|dollars)\\s*(?:of\\s*)?(?:margin|collateral)'));
    const anyMoney = cleaned.match(/\$\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b/) || cleaned.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\s*(?:usdt|usd|dollars)\b/);
    if (notional) { spec.margin = money(notional[1], notional[2]) / spec.leverage; found.size = 'notional'; }
    else if (marg) { spec.margin = money(marg[1], marg[2]); found.size = 'margin'; }
    else if (anyMoney) { spec.margin = money(anyMoney[1], anyMoney[2]); found.size = 'margin'; notes.push('Amount read as margin (capital at risk). Say “notional $X” if you meant position size.'); }

    // horizon
    if (/\b(weekend|over the weekend|through the weekend|sat(urday)?|sun(day)?)\b/.test(low)) { spec.horizon = { type: 'weekend' }; found.horizon = true; }
    else if (/\b(overnight|over night|after[- ]hours|into the open|until the open|till the open)\b/.test(low)) { spec.horizon = { type: 'overnight' }; found.horizon = true; }
    else if (/\b(into|through|over|before|ahead of|across)\s+(the\s+)?(next\s+)?(earnings|er\b|report|results|print)/.test(low) || /\bearnings (play|trade|gamble)/.test(low)) { spec.horizon = { type: 'earnings' }; found.horizon = true; }
    else {
      const hd = low.match(/\b(\d+)\s*[- ]?(?:trading\s+)?(?:days?|d|sessions?)\b/) || low.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|a|an)\s*[- ]?(?:trading\s+)?(?:days?|sessions?)\b/);
      const hw = low.match(/\b(\d+)\s*[- ]?(?:weeks?|wks?|w)\b/) || low.match(/\b(one|two|three|four|a|an)\s*[- ]?(?:weeks?)\b/);
      const hm = low.match(/\b(\d+)\s*[- ]?(?:months?|mo)\b/) || low.match(/\b(one|two|three|a|an)\s*[- ]?(?:months?)\b/);
      const num = (x) => NUMW[x] || parseFloat(x);
      if (hd) { spec.horizon = { type: 'days', n: Math.max(1, Math.min(60, Math.round(num(hd[1])))) }; found.horizon = true; }
      else if (hw) { spec.horizon = { type: 'days', n: Math.min(60, Math.round(num(hw[1]) * 5)) }; found.horizon = true; }
      else if (hm) { spec.horizon = { type: 'days', n: Math.min(60, Math.round(num(hm[1]) * 21)) }; found.horizon = true; }
      else if (/\b(intraday|tomorrow|next day)\b/.test(low)) { spec.horizon = { type: 'days', n: 1 }; found.horizon = true; }
      else if (/\b(swing)\b/.test(low)) { spec.horizon = { type: 'days', n: 10 }; found.horizon = true; }
    }

    // stop / take-profit
    const sl = low.match(/(?:stop(?:[- ]loss)?|sl)\s*(?:at|of|@)?\s*-?\s*(\d+(?:\.\d+)?)\s*%/) || low.match(/-?(\d+(?:\.\d+)?)\s*%\s*stop/);
    if (sl) { spec.stopPct = parseFloat(sl[1]) / 100; found.stop = true; }
    const tp = low.match(/(?:take[- ]profit|tp|target|profit target)\s*(?:at|of|@)?\s*\+?\s*(\d+(?:\.\d+)?)\s*%/) || low.match(/\+(\d+(?:\.\d+)?)\s*%\s*(?:target|tp)/);
    if (tp) { spec.tpPct = parseFloat(tp[1]) / 100; found.tp = true; }

    // context filters
    spec.context = {};
    const drop = low.match(/after\s+(?:a|the|an)?\s*(\d+(?:\.\d+)?)\s*%\s*(?:drop|dip|selloff|sell-off|fall|decline|crash|pullback)/);
    const rally = low.match(/after\s+(?:a|the|an)?\s*(\d+(?:\.\d+)?)\s*%\s*(?:rally|pump|run|rise|gain|move up|squeeze)/);
    if (drop) spec.context.afterDrop = parseFloat(drop[1]) / 100;
    else if (/\b(buy(ing)? the dip|after (a|the) (dip|drop|selloff|sell-off))\b/.test(low)) spec.context.afterDrop = 0.05;
    if (rally) spec.context.afterRally = parseFloat(rally[1]) / 100;
    if (/\b(all[- ]time high|ath|new highs?|at highs|52[- ]week high)\b/.test(low)) spec.context.nearHigh = true;

    const confidence = Object.keys(found).length;
    return { spec, notes, found, confidence };
  }

  // JSON schema the LLM must follow (also used to validate LLM output)
  const SCHEMA = {
    ticker: 'one of ' + TICKERS.join(', '), side: '1 for long, -1 for short', leverage: 'number >= 1 (1 = spot rToken)', margin: 'USD capital at risk',
    instrument: '"rtoken" (spot tokenized stock, 1x) or "perp" (USDT perpetual)', horizon: '{"type":"days","n":5} | {"type":"weekend"} | {"type":"overnight"} | {"type":"earnings"}',
    stopPct: 'fraction, e.g. 0.06 for 6% (optional)', tpPct: 'fraction (optional)', account: 'USD account size (optional)', riskPct: 'max acceptable tail loss as % of account (optional, default 2)',
    context: '{"afterDrop":0.1} | {"afterRally":0.1} | {"nearHigh":true} | {} (optional)'
  };
  function sanitize(obj, fallback) {
    const s = Object.assign({}, fallback || {}, obj || {});
    s.ticker = TICKERS.includes(String(s.ticker || '').toUpperCase().replace(/^R(?=[A-Z]{3,5}$)/, '')) ? String(s.ticker).toUpperCase().replace(/^R(?=[A-Z]{3,5}$)/, '') : (fallback && fallback.ticker) || 'NVDA';
    s.side = Number(s.side) < 0 ? -1 : 1;
    s.leverage = Math.max(1, Math.min(50, Number(s.leverage) || 1));
    s.margin = Math.max(1, Number(s.margin) || 1000);
    s.instrument = s.leverage > 1 ? 'perp' : (s.instrument === 'perp' ? 'perp' : 'rtoken');
    const h = s.horizon || {};
    s.horizon = ['weekend', 'overnight', 'earnings'].includes(h.type) ? { type: h.type } : { type: 'days', n: Math.max(1, Math.min(60, Math.round(Number(h.n) || 5))) };
    for (const k of ['stopPct', 'tpPct']) { const v = Number(s[k]); s[k] = v > 0 && v < 1 ? v : (v >= 1 && v < 100 ? v / 100 : undefined); }
    s.account = Math.max(100, Number(s.account) || 10000);
    s.riskPct = Math.max(0.1, Math.min(50, Number(s.riskPct) || 2));
    s.context = s.context && typeof s.context === 'object' ? s.context : {};
    return s;
  }
  return { parse, SCHEMA, sanitize, TICKERS };
});
