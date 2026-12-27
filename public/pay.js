/* PreMortem — Production TON Mainnet Checkout, TON Connect & Pro Desk Unlock */
(function () {
  'use strict';

  const FEE_RECIPIENT = 'UQA_TtrfVDBciAkZFFEeflzRKDnKJIWpWV6Xwf_MoizIhcfq';
  const PASS_KEY = 'pm.proPass.v1';
  const RUNS_KEY = 'pm.freeRuns.v1';
  const FREE_CUSTOM_RUNS = 1;

  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const state = {
    config: null,
    selectedProduct: 'pass_24h',
    order: null,
    pollTimer: null,
    tonConnectUI: null,
    walletAddress: null,
    listeners: []
  };

  function getPass() {
    try {
      const p = JSON.parse(localStorage.getItem(PASS_KEY) || 'null');
      if (!p || !p.txHash || !p.expiresAtSec) return null;
      if (Math.floor(Date.now() / 1000) >= Number(p.expiresAtSec)) {
        localStorage.removeItem(PASS_KEY);
        return null;
      }
      return p;
    } catch {
      return null;
    }
  }

  function isPro() {
    return !!getPass();
  }

  function getFreeRunsUsed() {
    try { return Number(localStorage.getItem(RUNS_KEY) || '0') || 0; } catch { return 0; }
  }

  function recordCustomRun() {
    if (isPro()) return true;
    const used = getFreeRunsUsed();
    if (used >= FREE_CUSTOM_RUNS) return false;
    try { localStorage.setItem(RUNS_KEY, String(used + 1)); } catch {}
    return true;
  }

  function canRunCustom() {
    return isPro() || getFreeRunsUsed() < FREE_CUSTOM_RUNS;
  }

  function notify() {
    updateHeaderUI();
    for (const fn of state.listeners) {
      try { fn(isPro(), getPass()); } catch {}
    }
  }

  function shortAddr(addr) {
    if (!addr || addr.length < 14) return addr || '';
    return addr.slice(0, 6) + '…' + addr.slice(-4);
  }

  function updateHeaderUI() {
    const proBtn = $('#pill-pro');
    const walletBtn = $('#pill-wallet');
    const pass = getPass();

    if (proBtn) {
      if (pass) {
        const exp = new Date(pass.expiresAtSec * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        proBtn.innerHTML = '<span class="dot on"></span>Pro Active · until ' + esc(exp);
        proBtn.classList.add('pro-on');
      } else {
        proBtn.innerHTML = '<span class="dot" style="background:var(--accent)"></span>Unlock Pro · 2 TON';
        proBtn.classList.remove('pro-on');
      }
    }

    if (walletBtn) {
      if (state.walletAddress) {
        walletBtn.innerHTML = '<span class="dot on"></span>TON: ' + esc(shortAddr(state.walletAddress));
      } else {
        walletBtn.innerHTML = '<span class="dot"></span>Connect TON Wallet';
      }
    }
  }

  function initTonConnect() {
    if (state.tonConnectUI) return state.tonConnectUI;
    if (typeof window.TON_CONNECT_UI === 'undefined') return null;
    try {
      const ui = new window.TON_CONNECT_UI.TonConnectUI({
        manifestUrl: window.location.origin + '/tonconnect-manifest.json'
      });
      ui.onStatusChange(function (wallet) {
        state.walletAddress = wallet && wallet.account ? wallet.account.address : null;
        updateHeaderUI();
        renderWalletAction();
      });
      if (ui.wallet && ui.wallet.account) {
        state.walletAddress = ui.wallet.account.address;
      }
      state.tonConnectUI = ui;
      updateHeaderUI();
      return ui;
    } catch (e) {
      console.warn('TON Connect init warning:', e);
      return null;
    }
  }

  async function connectWallet() {
    const ui = initTonConnect();
    if (!ui) {
      openCheckout();
      return;
    }
    if (state.walletAddress) {
      openCheckout();
      return;
    }
    try {
      await ui.openModal();
    } catch (e) {
      console.warn('TON Connect modal error:', e);
      openCheckout();
    }
  }

  async function loadConfig() {
    if (state.config) return state.config;
    try {
      const r = await fetch('/api/pay/config', { cache: 'no-store' });
      if (r.ok) state.config = await r.json();
    } catch {}
    if (!state.config) {
      state.config = {
        network: 'mainnet',
        feeRecipient: FEE_RECIPIENT,
        tonUsdPrice: null,
        products: [
          { id: 'pass_24h', amountTon: '2', amountNano: '2000000000', title: '24-Hour Pro Desk Pass', description: 'Full stress tests, complete pre-mortem memo, Markdown export & unlimited runs for 24h.' },
          { id: 'pass_30d', amountTon: '10', amountNano: '10000000000', title: '30-Day Pro Desk Pass', description: '30 days unlimited Pro access across all 16 tokenized US stocks & perps.' }
        ]
      };
    }
    return state.config;
  }

  async function createOrder(productId) {
    state.selectedProduct = productId || state.selectedProduct || 'pass_24h';
    setStatus('Creating TON Mainnet order…', 'info');
    try {
      const r = await fetch('/api/pay/order', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId: state.selectedProduct })
      });
      if (!r.ok) throw new Error('Order API returned ' + r.status);
      const order = await r.json();
      if (!order || !order.ok) throw new Error(order && order.error ? order.error : 'Could not create order');
      state.order = order;
      renderOrder(order);
      setStatus('Waiting for TON Mainnet transfer to ' + FEE_RECIPIENT + ' with memo ' + order.memo + '.', 'info');
      startPolling();
    } catch (e) {
      setStatus('Order error: ' + e.message, 'err');
    }
  }

  function renderPlanButtons() {
    const box = $('#pay-plans');
    if (!box || !state.config) return;
    box.innerHTML = state.config.products.map(function (p) {
      const active = p.id === state.selectedProduct ? ' active' : '';
      const usd = p.usdEstimate ? ' (~$' + p.usdEstimate.toFixed(2) + ')' : '';
      return '<button type="button" class="pay-plan' + active + '" data-plan="' + esc(p.id) + '">' +
        '<div class="pay-plan-t">' + esc(p.title) + '</div>' +
        '<div class="pay-plan-p">' + esc(p.amountTon) + ' TON<span class="mut">' + esc(usd) + '</span></div>' +
        '<div class="pay-plan-d">' + esc(p.description) + '</div>' +
      '</button>';
    }).join('');
    box.querySelectorAll('.pay-plan').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.dataset.plan !== state.selectedProduct) {
          state.selectedProduct = btn.dataset.plan;
          renderPlanButtons();
          createOrder(state.selectedProduct);
        }
      });
    });
  }

  function renderWalletAction() {
    const btn = $('#pay-tc-btn');
    if (!btn) return;
    if (state.walletAddress) {
      btn.textContent = 'Pay ' + (state.order ? state.order.amountTon + ' TON' : '') + ' with Connected Wallet (' + shortAddr(state.walletAddress) + ')';
    } else {
      btn.textContent = 'Connect TON Wallet & Pay' + (state.order ? ' (' + state.order.amountTon + ' TON)' : '');
    }
  }

  function renderOrder(order) {
    const details = $('#pay-order-box');
    if (!details) return;
    const qrHtml = (window.PMQR && window.PMQR.svg) ? window.PMQR.svg(order.tonLink, 4, 3) : '';
    const usdStr = order.usdEstimate ? ' (~$' + order.usdEstimate.toFixed(2) + ' USD)' : '';

    details.innerHTML =
      '<div class="pay-grid">' +
        '<div class="pay-qr">' + qrHtml + '<div class="pay-qr-cap">Scan with Tonkeeper or any TON wallet</div></div>' +
        '<div class="pay-fields">' +
          '<div class="pay-row"><span class="k">Network</span><span class="v"><span class="tagx" style="color:var(--good);border-color:rgba(47,209,139,.4)">TON Mainnet</span></span></div>' +
          '<div class="pay-row"><span class="k">Amount</span><span class="v"><b>' + esc(order.amountTon) + ' TON</b><span class="mut">' + esc(usdStr) + '</span></span></div>' +
          '<div class="pay-field"><label>Destination Wallet (Treasury / Fee Recipient)</label>' +
            '<div class="pay-copy"><code id="pay-wallet-addr">' + esc(order.wallet) + '</code><button type="button" class="btn-ghost btn-sm" data-copy="' + esc(order.wallet) + '">Copy</button></div>' +
          '</div>' +
          '<div class="pay-field"><label>Required Comment / Memo (exact match)</label>' +
            '<div class="pay-copy"><code id="pay-memo-val">' + esc(order.memo) + '</code><button type="button" class="btn-ghost btn-sm" data-copy="' + esc(order.memo) + '">Copy</button></div>' +
          '</div>' +
          '<div class="pay-actions">' +
            '<button type="button" class="primary" id="pay-tc-btn">Connect TON Wallet &amp; Pay (' + esc(order.amountTon) + ' TON)</button>' +
            '<div class="pay-links">' +
              '<a class="btn-link" href="' + esc(order.tonkeeperLink) + '" target="_blank" rel="noopener">Open in Tonkeeper</a>' +
              '<a class="btn-link" href="' + esc(order.tonLink) + '">Open TON App</a>' +
              '<a class="btn-link" href="' + esc(order.tonviewerWalletUrl) + '" target="_blank" rel="noopener">Tonviewer</a>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    details.querySelectorAll('[data-copy]').forEach(function (b) {
      b.addEventListener('click', function () {
        const val = b.getAttribute('data-copy');
        if (navigator.clipboard) navigator.clipboard.writeText(val).catch(function () {});
        const orig = b.textContent;
        b.textContent = 'Copied';
        setTimeout(function () { b.textContent = orig; }, 1400);
      });
    });

    const tcBtn = $('#pay-tc-btn');
    if (tcBtn) tcBtn.addEventListener('click', payWithTonConnect);
    renderWalletAction();
  }

  async function payWithTonConnect() {
    if (!state.order) return;
    const ui = initTonConnect();
    if (!ui) {
      window.open(state.order.tonkeeperLink, '_blank', 'noopener');
      return;
    }
    try {
      if (!state.walletAddress) {
        await ui.openModal();
        return;
      }
      setStatus('Confirm the ' + state.order.amountTon + ' TON transfer in your wallet…', 'info');
      await ui.sendTransaction({
        validUntil: Math.floor(Date.now() / 1000) + 600,
        messages: [{
          address: state.order.wallet,
          amount: state.order.amountNano,
          payload: state.order.payloadBoc
        }]
      });
      setStatus('Transaction submitted! Verifying on TON Mainnet…', 'info');
      setTimeout(function () { verifyOrder(false); }, 4000);
    } catch (e) {
      setStatus('Wallet prompt cancelled or failed: ' + (e && e.message ? e.message : 'try Tonkeeper link below'), 'err');
    }
  }

  function setStatus(msg, kind) {
    const el = $('#pay-status');
    if (!el) return;
    el.className = 'pay-status ' + (kind || 'info');
    el.innerHTML = msg;
  }

  async function verifyOrder(silent) {
    if (!state.order) return;
    if (!silent) setStatus('Checking TON Mainnet transactions for memo ' + esc(state.order.memo) + '…', 'info');
    try {
      const r = await fetch('/api/pay/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          productId: state.order.productId,
          memo: state.order.memo,
          createdAtSec: state.order.createdAtSec,
          expiresAtSec: state.order.expiresAtSec
        })
      });
      const res = await r.json();
      if (res && res.paid) {
        stopPolling();
        const pass = {
          productId: res.productId,
          memo: res.memo,
          txHash: res.txHash,
          paidTon: res.paidTon,
          tonviewerUrl: res.tonviewerUrl,
          confirmedAtSec: res.confirmedAtSec,
          expiresAtSec: res.passExpiresAtSec
        };
        try { localStorage.setItem(PASS_KEY, JSON.stringify(pass)); } catch {}
        setStatus(
          'Payment confirmed on TON Mainnet (' + esc(res.paidTon) + ' TON)! ' +
          (res.tonviewerUrl ? '<a href="' + esc(res.tonviewerUrl) + '" target="_blank" rel="noopener">View tx on Tonviewer</a> · ' : '') +
          'Pro Desk is now unlocked.',
          'ok'
        );
        notify();
        return true;
      }
      if (res && res.status === 'underpaid' && res.underpayment) {
        setStatus(
          'Partial transfer detected (' + esc(res.underpayment.receivedTon) + ' TON received, ' + esc(res.underpayment.requiredTon) + ' TON required). Please send the full amount with memo ' + esc(state.order.memo) + '.',
          'err'
        );
      } else if (!silent) {
        setStatus(
          'No matching payment found yet on TON Mainnet (' + esc(res.checkedTransactions || 0) + ' recent txs checked via ' + esc(res.provider || 'RPC') + '). Transfers typically confirm in 5–15 seconds.',
          'info'
        );
      }
    } catch (e) {
      if (!silent) setStatus('Verification error: ' + esc(e.message), 'err');
    }
    return false;
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(function () {
      const dlg = $('#pay-dlg');
      if (!dlg || !dlg.open) { stopPolling(); return; }
      verifyOrder(true);
    }, 6000);
  }

  function stopPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  async function openCheckout(preferredPlan) {
    const dlg = $('#pay-dlg');
    if (!dlg) return;
    if (preferredPlan) state.selectedProduct = preferredPlan;
    await loadConfig();
    renderPlanButtons();
    if (!dlg.open) dlg.showModal();
    initTonConnect();
    if (!state.order || state.order.productId !== state.selectedProduct) {
      await createOrder(state.selectedProduct);
    } else {
      renderOrder(state.order);
      startPolling();
    }
  }

  function renderLockCard(title, detail) {
    return '<div class="pay-lock">' +
      '<div class="pay-lock-h">Pro Desk Unlock Required</div>' +
      '<p class="pay-lock-p"><b>' + esc(title) + '</b> — ' + esc(detail) + '</p>' +
      '<div class="pay-lock-meta">Non-custodial TON Mainnet payment · Direct to <code>' + esc(FEE_RECIPIENT) + '</code></div>' +
      '<div class="pay-lock-btns">' +
        '<button type="button" class="primary" data-open-pay="pass_24h">Unlock 24h Pro Pass (2 TON)</button>' +
        '<button type="button" class="btn-ghost" data-open-pay="pass_30d">30-Day Pro Desk (10 TON)</button>' +
      '</div>' +
    '</div>';
  }

  function wire() {
    const proBtn = $('#pill-pro');
    const walletBtn = $('#pill-wallet');
    if (proBtn) proBtn.addEventListener('click', function () { openCheckout(); });
    if (walletBtn) walletBtn.addEventListener('click', connectWallet);

    const closeBtn = $('#pay-close');
    const verifyBtn = $('#pay-verify-btn');
    const dlg = $('#pay-dlg');
    if (closeBtn && dlg) closeBtn.addEventListener('click', function () { stopPolling(); dlg.close(); });
    if (dlg) dlg.addEventListener('close', stopPolling);
    if (verifyBtn) verifyBtn.addEventListener('click', function () { verifyOrder(false); });

    document.addEventListener('click', function (e) {
      const btn = e.target && e.target.closest ? e.target.closest('[data-open-pay]') : null;
      if (btn) {
        openCheckout(btn.getAttribute('data-open-pay') || 'pass_24h');
      }
    });

    updateHeaderUI();
    setTimeout(initTonConnect, 300);
  }

  window.PMPay = {
    FEE_RECIPIENT: FEE_RECIPIENT,
    isPro: isPro,
    getPass: getPass,
    canRunCustom: canRunCustom,
    recordCustomRun: recordCustomRun,
    openCheckout: openCheckout,
    connectWallet: connectWallet,
    renderLockCard: renderLockCard,
    onChange: function (fn) { state.listeners.push(fn); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
