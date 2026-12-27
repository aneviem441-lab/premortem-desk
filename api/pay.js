// PreMortem — Production TON Mainnet Payment & On-Chain Verification API
// All fees, commissions, and pass payments route exclusively to Jozef Herak's main Tonkeeper W5 wallet.
export const config = { runtime: 'edge' };

const MAIN_WALLET = 'UQA_TtrfVDBciAkZFFEeflzRKDnKJIWpWV6Xwf_MoizIhcfq';
const MAIN_WALLET_BOUNCEABLE = 'EQA_TtrfVDBciAkZFFEeflzRKDnKJIWpWV6Xwf_MoizIhZov';
const MAIN_WALLET_RAW = '0:3f4edadf54305c88091914511e7e5cd12839ca2485a9595e97c1ffcca22cc885';

const FEE_RECIPIENT = (typeof process !== 'undefined' && process.env && (process.env.FEE_RECIPIENT || process.env.TREASURY_WALLET || process.env.ADMIN_WALLET)) || MAIN_WALLET;
const TON_NETWORK = (typeof process !== 'undefined' && process.env && process.env.TON_NETWORK) || 'mainnet';

const MERCHANT_WALLET_ALIASES = new Set([
  MAIN_WALLET,
  MAIN_WALLET.replace(/_/g, '/').replace(/-/g, '+'),
  MAIN_WALLET_BOUNCEABLE,
  MAIN_WALLET_BOUNCEABLE.replace(/_/g, '/').replace(/-/g, '+'),
  MAIN_WALLET_RAW,
  MAIN_WALLET_RAW.toUpperCase(),
  FEE_RECIPIENT
]);

const ORDER_TTL_SEC = 1800;
const TX_CLOCK_SKEW_SEC = 180;

const PRODUCTS = {
  pass_24h: {
    id: 'pass_24h',
    amountTon: '2',
    amountNano: '2000000000',
    durationSec: 86400,
    title: '24-Hour Pro Desk Pass',
    description: 'Unlock full stress tests, complete pre-mortem memos, Markdown export, and unlimited custom runs for 24 hours.'
  },
  pass_30d: {
    id: 'pass_30d',
    amountTon: '10',
    amountNano: '10000000000',
    durationSec: 86400 * 30,
    title: '30-Day Pro Desk Pass',
    description: '30 days of unlimited Pro pre-trade stress tests, full memos, and Markdown exports across all 16 tokenized US stocks & perps.'
  }
};

// Pure-JS CRC32C + single-cell TON text-comment BOC encoder
const CRC32C_POLY = 0x82f63b78;
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (CRC32C_POLY ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}
function crc32c(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function encodeTextCommentBoc(comment) {
  const textBytes = new TextEncoder().encode(String(comment || ''));
  if (textBytes.length > 123) throw new Error('Comment exceeds single-cell TON BOC limit');
  const dataLen = 4 + textBytes.length;
  const totCellsSize = 2 + dataLen;
  const payload = new Uint8Array(11 + totCellsSize);
  payload[0] = 0xb5; payload[1] = 0xee; payload[2] = 0x9c; payload[3] = 0x72;
  payload[4] = 0x41; payload[5] = 0x01; payload[6] = 0x01; payload[7] = 0x01;
  payload[8] = 0x00; payload[9] = totCellsSize; payload[10] = 0x00;
  payload[11] = 0x00; payload[12] = dataLen * 2;
  payload.set(textBytes, 17);
  const crc = crc32c(payload);
  const full = new Uint8Array(payload.length + 4);
  full.set(payload, 0);
  full[payload.length] = crc & 0xff;
  full[payload.length + 1] = (crc >>> 8) & 0xff;
  full[payload.length + 2] = (crc >>> 16) & 0xff;
  full[payload.length + 3] = (crc >>> 24) & 0xff;
  return bytesToBase64(full);
}

function randomHex(bytesLen = 4) {
  const arr = new Uint8Array(bytesLen);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function formatNanoToTon(nanoInput, maxDecimals = 4) {
  const nano = BigInt(String(nanoInput || '0'));
  const neg = nano < 0n;
  const abs = neg ? -nano : nano;
  const whole = abs / 1000000000n;
  const frac = (abs % 1000000000n).toString().padStart(9, '0').slice(0, maxDecimals).replace(/0+$/, '');
  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
}

function normalizeTxHashToHex(hash) {
  const h = String(hash || '').trim();
  if (!h) return '';
  if (/^[0-9a-fA-F]{64}$/.test(h)) return h.toLowerCase();
  try {
    const bin = atob(h.replace(/-/g, '+').replace(/_/g, '/'));
    if (bin.length === 32) {
      return Array.from(bin, ch => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  return h;
}

function matchesMerchant(addr) {
  if (typeof addr !== 'string' || !addr.trim()) return false;
  const clean = addr.trim();
  return MERCHANT_WALLET_ALIASES.has(clean) || MERCHANT_WALLET_ALIASES.has(clean.toLowerCase());
}

function extractComment(tx, provider) {
  const inMsg = tx && tx.in_msg;
  if (!inMsg) return '';
  if (provider === 'toncenter_v3') {
    const dec = inMsg.message_content && inMsg.message_content.decoded;
    if (dec && typeof dec.comment === 'string') return dec.comment;
    if (dec && typeof dec.text === 'string') return dec.text;
    if (typeof inMsg.message === 'string') return inMsg.message;
    return '';
  }
  if (provider === 'tonapi') {
    if (inMsg.decoded_body && typeof inMsg.decoded_body.text === 'string') return inMsg.decoded_body.text;
    if (inMsg.decoded_body && typeof inMsg.decoded_body.comment === 'string') return inMsg.decoded_body.comment;
    if (typeof inMsg.message === 'string') return inMsg.message;
    return '';
  }
  return '';
}

function findMatchingPayment(order, transactions, provider) {
  const requiredNano = BigInt(String(order.amountNano));
  const expectedMemo = String(order.memo || '').trim().toUpperCase();
  const minTime = Number(order.createdAtSec) - TX_CLOCK_SKEW_SEC;
  const maxTime = Number(order.expiresAtSec) + 300;
  let underpayment = null;

  for (const tx of transactions || []) {
    if (provider === 'toncenter_v3' && tx.description && tx.description.aborted === true) continue;
    if (provider === 'tonapi' && (tx.success === false || tx.aborted === true)) continue;
    const inMsg = tx && tx.in_msg;
    if (!inMsg) continue;
    const destAddr = provider === 'tonapi' ? (inMsg.destination && inMsg.destination.address) || '' : (inMsg.destination || '');
    if (!matchesMerchant(destAddr)) continue;
    const utime = Number(provider === 'toncenter_v3' ? (tx.now || inMsg.created_at || 0) : (tx.utime || 0));
    if (!utime || utime < minTime || utime > maxTime) continue;
    const comment = extractComment(tx, provider).trim().toUpperCase();
    if (!comment || (comment !== expectedMemo && !comment.includes(expectedMemo))) continue;

    let valueNano = 0n;
    try { valueNano = BigInt(String(inMsg.value ?? '0')); } catch { continue; }
    const txHash = normalizeTxHashToHex(tx.hash || '');
    const sender = provider === 'tonapi' ? (inMsg.source && inMsg.source.address) || '' : (inMsg.source || '');

    if (valueNano < requiredNano) {
      underpayment = {
        txHash,
        sender,
        receivedTon: formatNanoToTon(valueNano, 4),
        requiredTon: formatNanoToTon(requiredNano, 4),
        utime
      };
      continue;
    }

    return {
      matched: true,
      tx: {
        txHash,
        sender,
        paidNano: valueNano.toString(),
        paidTon: formatNanoToTon(valueNano, 4),
        utime,
        tonviewerUrl: txHash ? 'https://tonviewer.com/transaction/' + encodeURIComponent(txHash) : null
      },
      underpayment: null
    };
  }
  return { matched: false, tx: null, underpayment };
}

async function fetchTonUsdPrice() {
  try {
    const r = await fetch('https://tonapi.io/v2/rates?tokens=ton&currencies=usd', {
      headers: { accept: 'application/json' }
    });
    if (!r.ok) return null;
    const j = await r.json();
    const p = j && j.rates && j.rates.TON && j.rates.TON.prices && j.rates.TON.prices.USD;
    return typeof p === 'number' && isFinite(p) ? Number(p.toFixed(4)) : null;
  } catch {
    return null;
  }
}

async function fetchMainnetTransactions() {
  try {
    const r = await fetch(
      'https://toncenter.com/api/v3/transactions?account=' + encodeURIComponent(FEE_RECIPIENT) + '&limit=35',
      { headers: { accept: 'application/json' } }
    );
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j.transactions)) {
        return { provider: 'toncenter_v3', transactions: j.transactions };
      }
    }
  } catch {}

  const r2 = await fetch(
    'https://tonapi.io/v2/blockchain/accounts/' + encodeURIComponent(FEE_RECIPIENT) + '/transactions?limit=35',
    { headers: { accept: 'application/json' } }
  );
  if (r2.ok) {
    const j2 = await r2.json();
    if (Array.isArray(j2.transactions)) {
      return { provider: 'tonapi', transactions: j2.transactions };
    }
  }
  throw new Error('TON Mainnet RPC providers temporarily unavailable');
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type',
      ...extraHeaders
    }
  });
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return jsonResponse({ ok: true }, 204);

  const url = new URL(req.url);
  const action = (url.searchParams.get('action') || url.pathname.split('/').pop() || 'config').toLowerCase();

  if (action === 'manifest' || url.pathname.endsWith('tonconnect-manifest.json')) {
    const proto = req.headers.get('x-forwarded-proto') || url.protocol.replace(':', '') || 'https';
    const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host;
    const origin = proto + '://' + host;
    return jsonResponse({
      url: origin,
      name: 'PreMortem — Pre-Trade Stress Test',
      iconUrl: origin + '/icon.svg',
      termsOfUseUrl: origin + '/#method',
      privacyPolicyUrl: origin + '/#method'
    }, 200, { 'cache-control': 'public, max-age=300' });
  }

  if (action === 'config') {
    const tonUsdPrice = await fetchTonUsdPrice();
    return jsonResponse({
      ok: true,
      network: TON_NETWORK,
      feeRecipient: FEE_RECIPIENT,
      treasuryWallet: FEE_RECIPIENT,
      adminWallet: FEE_RECIPIENT,
      tonviewerWalletUrl: 'https://tonviewer.com/' + FEE_RECIPIENT,
      tonUsdPrice,
      products: Object.values(PRODUCTS).map(p => ({
        ...p,
        usdEstimate: tonUsdPrice ? Number((Number(p.amountTon) * tonUsdPrice).toFixed(2)) : null
      }))
    });
  }

  if (action === 'order' && req.method === 'POST') {
    let body = {};
    try { body = await req.json(); } catch {}
    const product = PRODUCTS[body.productId] || PRODUCTS.pass_24h;
    const memo = 'PM-' + randomHex(4);
    const createdAtSec = Math.floor(Date.now() / 1000);
    const expiresAtSec = createdAtSec + ORDER_TTL_SEC;
    const encodedMemo = encodeURIComponent(memo);
    const tonLink = 'ton://transfer/' + FEE_RECIPIENT + '?amount=' + product.amountNano + '&text=' + encodedMemo;
    const tonkeeperLink = 'https://app.tonkeeper.com/transfer/' + FEE_RECIPIENT + '?amount=' + product.amountNano + '&text=' + encodedMemo;
    const payloadBoc = encodeTextCommentBoc(memo);
    const tonUsdPrice = await fetchTonUsdPrice();
    const usdEstimate = tonUsdPrice ? Number((Number(product.amountTon) * tonUsdPrice).toFixed(2)) : null;

    return jsonResponse({
      ok: true,
      orderId: 'pm_' + randomHex(6).toLowerCase(),
      network: TON_NETWORK,
      productId: product.id,
      productTitle: product.title,
      description: product.description,
      durationSec: product.durationSec,
      wallet: FEE_RECIPIENT,
      tonviewerWalletUrl: 'https://tonviewer.com/' + FEE_RECIPIENT,
      amountTon: product.amountTon,
      amountNano: product.amountNano,
      usdEstimate,
      tonUsdPrice,
      memo,
      createdAtSec,
      expiresAtSec,
      tonLink,
      tonkeeperLink,
      payloadBoc
    });
  }

  if (action === 'verify' && req.method === 'POST') {
    let body = {};
    try { body = await req.json(); } catch {}
    const product = PRODUCTS[body.productId] || PRODUCTS.pass_24h;
    const memo = String(body.memo || '').trim().toUpperCase();
    const createdAtSec = Number(body.createdAtSec || 0);
    const expiresAtSec = Number(body.expiresAtSec || (createdAtSec + ORDER_TTL_SEC));

    if (!/^PM-[0-9A-F]{8}$/.test(memo) || !createdAtSec) {
      return jsonResponse({ ok: false, paid: false, error: 'Invalid order memo or timestamp' }, 400);
    }

    try {
      const { provider, transactions } = await fetchMainnetTransactions();
      const result = findMatchingPayment(
        { memo, amountNano: product.amountNano, createdAtSec, expiresAtSec },
        transactions,
        provider
      );

      if (result.matched && result.tx) {
        const nowSec = Math.floor(Date.now() / 1000);
        return jsonResponse({
          ok: true,
          paid: true,
          status: 'confirmed',
          network: TON_NETWORK,
          provider,
          wallet: FEE_RECIPIENT,
          productId: product.id,
          memo,
          txHash: result.tx.txHash,
          paidTon: result.tx.paidTon,
          sender: result.tx.sender,
          tonviewerUrl: result.tx.tonviewerUrl,
          confirmedAtSec: nowSec,
          passExpiresAtSec: nowSec + product.durationSec
        });
      }

      return jsonResponse({
        ok: true,
        paid: false,
        status: result.underpayment ? 'underpaid' : 'pending',
        network: TON_NETWORK,
        provider,
        wallet: FEE_RECIPIENT,
        memo,
        checkedTransactions: transactions.length,
        underpayment: result.underpayment || null
      });
    } catch (e) {
      return jsonResponse({ ok: false, paid: false, error: String(e && e.message ? e.message : e) }, 502);
    }
  }

  return jsonResponse({ ok: false, error: 'Unknown payment action' }, 404);
}
