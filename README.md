# PreMortem Pro — Pre-Trade Stress Test for 24/7 Tokenized US Stocks

Live production URLs:
- **Vercel:** https://premortem-desk.vercel.app
- **Cloudflare Workers:** https://premortem-desk.nm-jozefherak1.workers.dev

Describe a trade in plain English ("Long NVDA 3x over the weekend with $2k margin, account $10k"). PreMortem retrieves historically similar setups, replays your exact position through gap-through stops, isolated-margin liquidation, live Bitget order-book slippage, taker fees, and funding, runs 6 look-ahead-free stress tests, and writes a grounded pre-mortem memo. It never places orders.

## Production TON Mainnet Monetization

- **Network:** TON Mainnet
- **Treasury / Fee Recipient / Admin Wallet:** `UQA_TtrfVDBciAkZFFEeflzRKDnKJIWpWV6Xwf_MoizIhcfq`
- **Free Tier:** Full demo with Risk Verdict, KPIs, Analog Cone, Return Histogram, Live Bitget execution costs, 1 free custom run, and preview of stress tests & memo.
- **Pro Desk Passes (Non-Custodial TON Mainnet):**
  - **24-Hour Pro Desk Pass:** `2 TON` — Unlocks all 6 stress tests, complete pre-mortem memo, Markdown report export, and unlimited custom runs for 24 hours.
  - **30-Day Pro Desk Pass:** `10 TON` — 30 days of unlimited Pro Desk access across all 16 tokenized US stocks & perps.
- **Checkout & Verification:**
  - TON Connect wallet integration (`/tonconnect-manifest.json`)
  - Direct Tonkeeper & `ton://transfer/...` deep links + self-contained SVG QR code
  - Live on-chain Mainnet verification via `POST /api/pay/verify` (Toncenter v3 with TonAPI v2 fallback)

## Production Environment Variables

Set in Vercel / Cloudflare (never commit secrets):
- `FEE_RECIPIENT=UQA_TtrfVDBciAkZFFEeflzRKDnKJIWpWV6Xwf_MoizIhcfq`
- `TREASURY_WALLET=UQA_TtrfVDBciAkZFFEeflzRKDnKJIWpWV6Xwf_MoizIhcfq`
- `ADMIN_WALLET=UQA_TtrfVDBciAkZFFEeflzRKDnKJIWpWV6Xwf_MoizIhcfq`
- `TON_NETWORK=mainnet`
