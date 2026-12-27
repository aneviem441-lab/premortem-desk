/* PreMortem — LLM layer (optional) + deterministic memo writer + number-grounding check.
 * The LLM only (1) turns free text into a trade spec and (2) narrates the memo from engine FACTS.
 * Every number it writes is checked against FACTS; anything untraceable is flagged in the UI.
 */
(function (root) {
  'use strict';
  const PRESETS = {
    'bitget-qwen': { label: 'Bitget Hackathon Qwen (OpenAI-compatible)', kind: 'openai', base: 'https://hackathon.bitgetops.com/v1', model: 'qwen3.8-max' },
    openai: { label: 'OpenAI', kind: 'openai', base: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
    anthropic: { label: 'Anthropic Claude', kind: 'anthropic', base: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' },
    custom: { label: 'Custom OpenAI-compatible endpoint', kind: 'openai', base: '', model: '' }
  };
  const store = {
    get() { try { return JSON.parse(localStorage.getItem('pm.llm') || 'null'); } catch (e) { return null; } },
    set(v) { try { localStorage.setItem('pm.llm', JSON.stringify(v)); } catch (e) { /* storage blocked */ } },
    clear() { try { localStorage.removeItem('pm.llm'); } catch (e) { /* ignore */ } }
  };
  const enabled = () => { const s = store.get(); return !!(s && s.key && s.base && s.model); };

  async function chat(system, user, maxTokens) {
    const s = store.get(); if (!s) throw new Error('No LLM configured');
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 45000);
    try {
      if (s.kind === 'anthropic') {
        const r = await fetch(s.base.replace(/\/$/, '') + '/v1/messages', {
          method: 'POST', signal: ctl.signal,
          headers: { 'content-type': 'application/json', 'x-api-key': s.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify({ model: s.model, max_tokens: maxTokens || 900, system, messages: [{ role: 'user', content: user }], temperature: 0.2 })
        });
        if (!r.ok) throw new Error('LLM HTTP ' + r.status);
        const j = await r.json(); return (j.content || []).map((c) => c.text || '').join('');
      }
      const r = await fetch(s.base.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.key },
        body: JSON.stringify({ model: s.model, temperature: 0.2, max_tokens: maxTokens || 900, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
      });
      if (!r.ok) throw new Error('LLM HTTP ' + r.status);
      const j = await r.json(); return j.choices[0].message.content;
    } finally { clearTimeout(to); }
  }

  async function parseIdea(text, fallback) {
    const sys = 'You convert a trader\'s message into a JSON trade spec for a risk engine. Output ONLY a JSON object, no prose. Keys and meaning: ' +
      JSON.stringify(root.PMParse.SCHEMA) + '. If something is not stated, omit the key. Interpret "$X" as margin unless the user says notional/position size. "rNVDA" means the tokenized NVDA spot token (instrument "rtoken", leverage 1).';
    const out = await chat(sys, text, 400);
    const m = out.match(/\{[\s\S]*\}/); if (!m) throw new Error('LLM returned no JSON');
    const obj = JSON.parse(m[0]);
    return root.PMParse.sanitize(obj, fallback);
  }

  async function writeMemo(facts, idea) {
    const sys = [
      'You are a sell-side risk analyst writing a PRE-MORTEM for a trader who is about to open a position in a tokenized US stock or its perpetual.',
      'Rules: use ONLY numbers that appear in FACTS (you may round them). Never invent prices, dates, probabilities or dollar amounts. If you lack a number, speak qualitatively.',
      'Do not tell the user to buy or sell. You assess risk; the human decides.',
      'Format (markdown, max 230 words):',
      '**Verdict: <FACTS.verdict>** — one sentence on why.',
      '**How this trade dies** — exactly 3 numbered failure modes, most damaging first, each with its number from FACTS.',
      '**If you still take it** — sizing/stop guidance from FACTS (suggested_* fields, winners_p80_adverse_excursion_pct).',
      '**Kill criteria** — 2 bullet conditions that would invalidate the idea.'
    ].join('\n');
    const user = 'TRADER IDEA: ' + idea + '\n\nFACTS (computed by the engine from historical analogs and live Bitget data):\n' + JSON.stringify(facts, null, 1);
    return chat(sys, user, 900);
  }

  // ---- grounding check: every number in the memo must trace to FACTS ----
  function grounding(text, facts) {
    const allowed = new Set();
    const add = (x) => {
      if (typeof x !== 'number' || !isFinite(x)) return;
      const a = Math.abs(x);
      [a, Math.round(a), +a.toFixed(1), +a.toFixed(2), Math.round(a / 10) * 10, Math.round(a / 100) * 100, Math.round(a / 1000) * 1000, +(a / 1000).toFixed(1)].forEach((v) => allowed.add(+v.toFixed(2)));
    };
    for (const v of Object.values(facts)) {
      if (typeof v === 'number') add(v);
      else if (typeof v === 'string') (v.match(/\d+(?:\.\d+)?/g) || []).forEach((n) => add(parseFloat(n)));
    }
    for (let i = 0; i <= 10; i++) allowed.add(i);           // list numbering, "3 failure modes"
    [20, 95, 5, 52, 100, 24, 7].forEach((v) => allowed.add(v)); // "1-in-20", "95%", "52-week", "24/7" etc.
    const nums = (text.match(/-?\$?\d[\d,]*(?:\.\d+)?\s*(?:%|k\b|x\b)?/g) || []).map((s) => s.trim());
    const bad = [];
    for (const raw of nums) {
      let t = raw.replace(/[$,\s]/g, '');
      const isK = /k$/i.test(t); t = t.replace(/[%kx]$/i, '');
      let v = Math.abs(parseFloat(t)); if (!isFinite(v)) continue;
      if (isK) v *= 1000;
      if (/^(19|20)\d\d$/.test(t)) continue; // years appear in dates present in facts
      const ok = allowed.has(+v.toFixed(2)) || [...allowed].some((a) => a > 0 && Math.abs(a - v) / a < 0.02);
      if (!ok) bad.push(raw);
    }
    return { total: nums.length, ungrounded: bad };
  }

  // ---- deterministic memo (no LLM) ----
  function templateMemo(f, res) {
    const $ = (x) => (x < 0 ? '−$' : '$') + Math.abs(Math.round(x)).toLocaleString('en-US');
    const p = (x, d = 1) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%';
    const side = f.side === 'long' ? 'Long' : 'Short';
    const lines = [];
    const why = res.verdict.reasons[0] || '';
    lines.push(`**Verdict: ${f.verdict}** — ${why}`);
    lines.push('');
    lines.push(`**The trade.** ${side} ${f.ticker} ${f.leverage > 1 ? f.leverage + 'x ' : ''}via ${f.instrument}, ${$(f.margin_usd)} margin (${$(f.notional_usd)} notional), held ${f.horizon}. Entry modeled at the last NYSE close, $${f.last_close} on ${f.as_of_close}.`);
    lines.push('');
    lines.push(`**What history says.** ${f.analogs} closest setups out of ${f.analog_pool.toLocaleString('en-US')} comparable ones since 2016${f.earnings_in_window ? ', all of them with an earnings release inside the window' : ''}. Win rate ${f.win_rate_pct}%, median ${p(f.median_return_on_margin_pct)} on margin. A 1-in-20 outcome loses ${$(f.var95_usd)}; the average of the worst 5% loses ${$(f.cvar95_usd)} (your budget: ${$(f.risk_budget_usd)}).`);
    lines.push('');
    // failure modes, ranked
    const modes = [];
    const st = Object.fromEntries((res.stress || []).map((t) => [t.key, t]));
    if (f.earnings_in_window && st.earn) modes.push({ w: 100, t: `**Earnings gap.** An earnings release lands inside your window. The worst ${f.ticker} earnings reaction against this side was ${p(f.stress_earn_move_pct)} (${f.stress_earn_date}), which would cost ${$(f.stress_earn_pnl_usd)} at your size. ${st.earn.note}` });
    if (f.loss_share_from_opening_gap_pct >= 20 && st.gap) modes.push({ w: 60 + f.loss_share_from_opening_gap_pct / 2, t: `**Opening gap.** ${f.loss_share_from_opening_gap_pct}% of the analogs' losses happened at the open, where a stop cannot fill. The worst ${f.ticker} gap against you since 2016 was ${p(f.stress_gap_move_pct)} (${f.stress_gap_date}) — ${$(f.stress_gap_pnl_usd)} at your size.` });
    if (f.leverage > 1 && st.liq) {
      const pl = f.prob_liquidation_pct, bl = res.base ? +(res.base.pLiq * 100).toFixed(1) : 0;
      modes.push({ w: pl > 0 || bl > 0 ? 95 : 30 + f.leverage * 4, t: `**Liquidation.** At ${f.leverage}x a ${p(f.stress_liq_move_pct)} move against you wipes out the margin. It happened in ${pl}% of the closest analogs${bl > 0 ? ` and ${bl}% of all comparable windows` : ''}.` });
    }
    if (f.stop_pct && f.prob_stop_pct >= 25) modes.push({ w: 55 + f.prob_stop_pct / 3, t: `**Stopped out early.** Your ${f.stop_pct}% stop was hit in ${f.prob_stop_pct}% of analogs. Eventual winners typically dipped up to ${f.winners_p80_adverse_excursion_pct}% first (80th percentile).` });
    if (st.btc && st.btc.beta && Math.abs(st.btc.beta.beta) >= 0.12 && ['weekend', 'overnight'].includes((res.spec.horizon || {}).type)) modes.push({ w: 50 + Math.abs(st.btc.beta.beta) * 60, t: `**Crypto weekend contagion.** ${f.ticker}'s Monday gap moves about ${st.btc.beta.beta.toFixed(2)}× BTC's weekend move. BTC −10% over the weekend implies ${p(f.stress_btc_move_pct)} (${$(f.stress_btc_pnl_usd)}).` });
    if (f.vol_percentile_pct >= 75) modes.push({ w: 45 + (f.vol_percentile_pct - 75), t: `**High-volatility regime.** 20-day realized volatility is ${f.realized_vol_20d_pct}% (${f.vol_percentile_pct}th percentile of its history), so analog outcomes are wide.` });
    if ((f.side === 'long' && f.trailing_20d_return_pct <= -10) || (f.side === 'short' && f.trailing_20d_return_pct >= 10)) modes.push({ w: 40, t: `**Fighting the trend.** ${f.ticker} has moved ${p(f.trailing_20d_return_pct)} over 20 days, against your position.` });
    if (st.covid && f.stress_covid_pnl_usd != null) modes.push({ w: f.stress_covid_pnl_usd <= -0.5 * f.margin_usd ? 42 : 20, t: `**Crash replay.** The worst ${res.spec.horizon && res.spec.horizon.type === 'days' ? res.spec.horizon.n + '-day' : '1-day'} window of the Feb–Mar 2020 crash (${p(f.stress_covid_move_pct)}) would cost ${$(f.stress_covid_pnl_usd)}.` });
    if (st.window) modes.push({ w: 25, t: `**Worst-case path.** The worst adverse excursion in any comparable window since 2016 was ${p(f.stress_window_move_pct)} (${f.stress_window_date}), or ${$(f.stress_window_pnl_usd)} at your size.` });
    modes.sort((a, b) => b.w - a.w);
    lines.push('**How this trade dies**');
    modes.slice(0, 3).forEach((m, i) => lines.push(`${i + 1}. ${m.t}`));
    lines.push('');
    const ifTake = [];
    if (f.suggested_leverage_same_margin) ifTake.push(`cut leverage to ${f.suggested_leverage_same_margin}x with the same margin`);
    if (f.suggested_margin_same_leverage_usd != null && f.cvar95_usd > f.risk_budget_usd) ifTake.push(`keep ${f.leverage}x but use at most ${$(f.suggested_margin_same_leverage_usd)} margin`);
    let take = ifTake.length ? `To fit your ${$(f.risk_budget_usd)} risk budget: ${ifTake.join(', or ')}.` : `Size already fits your ${$(f.risk_budget_usd)} risk budget.`;
    if (isFinite(f.winners_p80_adverse_excursion_pct)) take += ` In the analogs, 80% of eventual winners never dipped more than ${f.winners_p80_adverse_excursion_pct}% — a tighter stop mostly cuts winners.`;
    if (f.next_earnings) take += ` Next ${f.ticker} earnings: ${f.next_earnings}.`;
    lines.push(`**If you still take it.** ${take}`);
    lines.push('');
    lines.push('**Kill criteria**');
    const kc = [];
    const stopLvl = f.stop_pct ? f.stop_pct : f.p90_adverse_excursion_pct;
    if (isFinite(stopLvl)) kc.push(`- Price moves ${p(-stopLvl)} against you (${f.stop_pct ? 'your stop' : 'deeper than 90% of analog drawdowns'}) before the thesis plays out.`);
    if (['weekend', 'overnight'].includes((res.spec.horizon || {}).type)) kc.push(`- The 24/7 market (r${f.ticker} / ${f.ticker}USDT) or BTC moves sharply against you before the NYSE open. That is the gap arriving early.`);
    else kc.push(`- A new catalyst appears inside your window (earnings date, macro event) that your analogs did not include.`);
    lines.push(kc.join('\n'));
    return lines.join('\n');
  }

  // minimal markdown -> HTML (bold, numbered/bulleted lists, paragraphs)
  function md(text) {
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const out = []; let list = null;
    for (const raw of text.split('\n')) {
      const line = raw.trimEnd();
      const ol = line.match(/^\s*(\d+)\.\s+(.*)$/), ul = line.match(/^\s*[-*]\s+(.*)$/);
      const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
      if (ol || ul) {
        const tag = ol ? 'ol' : 'ul';
        if (list !== tag) { if (list) out.push(`</${list}>`); out.push(`<${tag}>`); list = tag; }
        out.push(`<li>${inline(ol ? ol[2] : ul[1])}</li>`);
      } else {
        if (list) { out.push(`</${list}>`); list = null; }
        if (line.trim()) out.push(`<p>${inline(line)}</p>`);
      }
    }
    if (list) out.push(`</${list}>`);
    return out.join('');
  }

  root.PMLLM = { PRESETS, store, enabled, chat, parseIdea, writeMemo, grounding, templateMemo, md };
})(typeof self !== 'undefined' ? self : this);
