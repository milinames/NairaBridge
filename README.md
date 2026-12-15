# NairaBridge

## Price in naira. Get paid in crypto. Protect your profit margins.

NairaBridge is an intelligent invoicing and payment checkout for Nigerian freelancers, Web3 workers, remote workers, and small businesses. Merchants keep the price they set in naira while customers can pay with crypto on Solana or with a labelled demo bank-transfer option.

The product is built around two practical benefits:

- **Reach more clients** who prefer to pay with crypto.
- **Protect your profit margins** when exchange rates move between invoicing and payment.

### Public links

- **Live app:** <https://nairabridge.penipex.com>
- **GitHub repository:** <https://github.com/milinames/NairaBridge>
- **Demo hub:** <https://nairabridge.penipex.com/demo>
- **Invoice demo:** <https://nairabridge.penipex.com/demo/invoice>
- **Smart Payment Protection:** <https://nairabridge.penipex.com/demo/protection>
- **Shop demo:** <https://nairabridge.penipex.com/demo/shop>
- **Final demo video:** <https://youtu.be/vVBgNSD-wEQ>

The video is linked for review and is not committed to this repository.

## Why Smart Payment Protection matters

Suppose a merchant prices an invoice at **₦150,000** when the reference rate is **₦1,500 per $1**. That is a **$100** quote. If the rate moves to **₦1,400 per $1** before the customer pays, the original $100 would settle to **₦140,000**—a **₦10,000 shortfall**. A refreshed quote would be approximately **$107.14** at the new rate.

This is an **illustrative example, not a live CoinGecko quote**. NairaBridge keeps the source price in NGN, refreshes market evidence at checkout, and shows the customer the current crypto amount, rate, timestamp, fee disclosure, and quote countdown. The application reduces avoidable exposure; it does not promise a fixed naira outcome after settlement.

## Consumer payment journey

1. A merchant creates an invoice in naira.
2. NairaBridge stores the NGN amount and requests market evidence for the available crypto methods.
3. Smart Payment Protection evaluates market conditions and can keep, pause, or prefer a payment method. Normal conditions use live data; unstable-market examples are explicitly labelled simulations.
4. The customer opens the shared checkout from the invoice email, reviews the naira total and crypto equivalent, and selects a payment method.
5. The customer receives a quote with a method-specific validity window. The server owns the arithmetic and expiry checks.
6. Genuine Solana payments use a unique reference and are verified against the configured merchant address, token mint, amount, finality, and invoice. Demo payments use a separate local simulation and cannot mark a genuine invoice paid.
7. The merchant sees the resulting status and receipt in the persisted invoice view.

## Smart Payment Protection

Smart Payment Protection is the product differentiator. It combines live CoinGecko market context with a structured AI assessment while keeping all settlement-critical logic deterministic:

- The server calculates crypto amounts from the NGN amount and the selected NGN rate.
- The AI agent assesses structured market conditions and returns supported availability, a preferred method, a short explanation, and a quote-validity window.
- The server validates the AI response, bounds the validity window, and enforces the selected method's expiry again when the customer creates a payment intent.
- If market data or the configured AI assessment is unavailable, the application fails closed for market-driven crypto quotes instead of fabricating a live rate.
- The UI exposes the activity trail in plain language: market checked, payment choices reviewed, and any paused method.

The demo hub includes three paths:

- **Normal market** — live market data with the normal payment choices.
- **Unstable market** — an explicitly synthetic condition that pauses SOL and continues with a stablecoin.
- **Stablecoin instability** — an explicitly synthetic condition that pauses USDT and continues with USDC.

## Evidence: real Solana Devnet payment

The repository includes a genuine Solana Devnet SOL payment record for invoice `NB-20261214-6E9411F1`:

- [Official Solana Explorer transaction](https://explorer.solana.com/tx/4Grygh4FhJQnrbZMe5wPw2QNVFGYuD5NF2eDMAMAMe7JyVuft8feAEosnTvHRPnLmckSGmfgHoFM5yiqv9egBPru?cluster=devnet)
- [Redacted paid-invoice receipt](docs/evidence/2026-12-14-devnet/paid-invoice-receipt-devnet.png)
- [Payment evidence JSON](docs/evidence/2026-12-14-devnet/payment-evidence.json)
- [Evidence notes and Explorer reference](docs/evidence/2026-12-14-devnet/README.md)

The receipt and evidence JSON are the public repository artifacts. Customer information is redacted. The Explorer link is the authoritative public chain record; the local Explorer-reference image is retained as a supporting visual artifact.

## Evidence screenshots

These are four public-safe screenshots covering the product journey. The email image is a crop of a genuine received NairaBridge invoice email with personal headers and names omitted.

![NairaBridge homepage](docs/screenshots/homepage.png)

![Genuine invoice email body with private header information omitted](docs/screenshots/email-invoice-public.png)

![Checkout and Smart Payment Protection demo](docs/screenshots/invoice-demo-desktop.png)

![Genuine paid Solana Devnet receipt](docs/evidence/2026-12-14-devnet/paid-invoice-receipt-devnet.png)

## How CoinGecko API Is Used

CoinGecko is core market infrastructure for Smart Payment Protection. NairaBridge uses the CoinGecko API for live market evidence and attributes that data in the product UI. It does not claim a commercial CoinGecko partnership.

The server requests these exact endpoints:

| Endpoint | Parameters | Data used |
| --- | --- | --- |
| `/simple/price` | `ids=solana,tether,usd-coin`, `vs_currencies=usd,ngn`, `include_24hr_change=true` | Current USD and NGN prices for SOL, USDT, and USDC, plus 24-hour movement. |
| `/coins/markets` | `vs_currency=usd`, `ids=solana,tether,usd-coin`, `price_change_percentage=24h` | Market metadata including market cap, total volume, last-updated time, and 24-hour change. |
| `/coins/solana/market_chart` | `vs_currency=usd`, `days=1`, `interval=hourly` | Hourly SOL history used to calculate a compact 24-hour volatility signal. |

The compact market snapshot also derives stablecoin deviation from the USD reference and records freshness timestamps. CoinGecko volume is displayed as market-activity context, not as guaranteed executable liquidity.

The deterministic quote calculation is `amountNgn / asset.ngn`, rounded to the asset's display precision. The AI agent does **not** calculate token amounts, validate payment amounts, or verify transactions. It only assesses the structured market snapshot and recommends availability, preference, explanation, and a bounded validity window.

The sponsor-removal behavior is intentionally fail-closed: disabling the CoinGecko credential or making the market request unavailable does not substitute another market-data provider or present a fabricated current quote. The app reports the unavailable market-driven path and preserves the data attribution boundary.

## How Solana Is Used

Solana is the settlement rail for genuine crypto payment intents, not a decorative wallet connection:

- `PAYMENT_ENV=demo` uses an explicit local simulation; `devnet` and `mainnet` use real Solana RPC verification paths.
- Each genuine crypto intent creates a unique base58 reference and a Solana Pay transfer URL. The QR is generated locally from that URL.
- Native SOL transfers are matched through parsed system-transfer instructions.
- SPL payments are checked against the allowlisted token mint, merchant token account, recipient ownership, and positive token balance delta.
- Verification requires a finalized transaction with no RPC-reported error, the expected recipient, the expected asset, and the expected amount.
- Reference matching is preferred. Ordinary-transfer fallback is accepted only when recipient, token, amount, finality, and invoice uniqueness agree; ambiguous transfers remain pending for review.
- A backend monitor checks persisted outstanding genuine intents every 15 seconds and resumes after restart. Duplicate signatures are protected by a durable unique index.
- NairaBridge never stores private keys or takes custody. Wallet handoff, QR, Solana Pay, address, and manual-transfer paths are supported; any conversion after receiving SOL is outside this MVP.

The Solana sponsor-removal test is also explicit: without a configured merchant receiving address, genuine payment requests are unavailable and no actionable recipient is invented. The demo still works only through its clearly labelled local simulation.

## Run locally

Requirements: Node.js 20 or later, the `sqlite3` command-line binary, and a writable persistent directory.

```bash
npm install
cp .env.example .env
npm start
```

Open <http://localhost:4173>. For a safe judge walkthrough use `PAYMENT_ENV=demo`; the demo never submits a blockchain transaction.

The tracked [.env.example](.env.example) contains placeholders only. Set local values for the CoinGecko credential/tier, `PAYMENT_ENV`, a private `NAIRABRIDGE_ADMIN_PASSWORD`, `PUBLIC_BASE_URL`, Gemini configuration, and—only for genuine Solana testing—the network, RPC URL, merchant address, and allowlisted mints. Optional Resend delivery uses `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM`. Never commit `.env`, local model configuration, API keys, wallet keys, or customer records.

The local `ai-models.local.yaml` file is ignored by Git and is used for local model selection. The server prefers the configured Gemini Flash-Lite model and can fall back to the configured Gemini fallback; OpenAI entries are not called by this application.

## Tech stack

- Node.js 20+ with an ESM HTTP server.
- Vanilla browser JavaScript and CSS with self-hosted Geist fonts.
- SQLite persistence with a CLI-backed storage layer.
- CoinGecko market data, Gemini structured assessment, optional Resend email delivery, and Solana JSON-RPC/Solana Pay payment flows.
- Local QR generation through the `qrcode` package.

## Technical boundaries

### Invoice, email, and storage

Creating an invoice persists the merchant, customer, description, NGN amount, unique invoice number, share token, quote snapshot, AI decision, payment-method expiry, email state, and event history in SQLite. Invoice sends are idempotent and concurrent sends are guarded. Resend requires an explicit action. A provider acceptance timestamp is not represented as confirmed inbox delivery.

The merchant invoice view is authenticated with the lightweight HttpOnly session enabled by `NAIRABRIDGE_ADMIN_PASSWORD`. Public demo endpoints create clearly marked demo records and do not expose the private merchant list or genuine customer records. The SQLite file must live on persistent writable storage in deployment; set `NAIRABRIDGE_DB_PATH` when the host does not preserve `data/`.

### Payment environments

| Environment | Behavior |
| --- | --- |
| Demo | Local inbox, checkout, receipt, and paid status; no chain or bank transaction. |
| Devnet | Real finalized RPC verification against a devnet merchant address and test assets. |
| Mainnet | Real Solana Pay requests and finalized monitoring using production RPC, merchant address, and allowlisted mints. No mainnet payment is initiated by this repository's demo. |

NairaBridge does not store signing keys or submit transfers. A funded devnet payer wallet and test assets are required for a new manual Devnet transfer.

## Verification

The repository's current verification includes:

- `npm run check` for the server, storage module, and browser module.
- Demo invoice, shared checkout, simulated payment, receipt, and merchant `Paid` status journeys.
- Public shop and Smart Payment Protection scenario journeys.
- Authenticated merchant boundaries and demo-row separation.
- Idempotent invoice and payment-intent requests under concurrency.
- SQLite persistence across restart, bounded busy-timeout/retry behavior, and consumer-safe error messages.
- CoinGecko quote arithmetic, attribution, freshness display, and AI assessment fallback behavior.
- Solana Pay request construction, read-only status checks, finalized-transfer verification rules, duplicate-signature protection, and Devnet evidence capture.
- Playwright inspection at desktop and mobile viewports with no horizontal overflow in the verified flows.

## Hackathon submission notes

NairaBridge is presented as a Consumer Apps payment checkout. CoinGecko market data is a core input to Smart Payment Protection, Solana is the meaningful crypto settlement rail, and the AI agent is the product differentiator that adapts payment choices and quote conditions. The repository includes the required setup template, CoinGecko and Solana implementation documentation, public-safe screenshots, genuine Devnet evidence, and the public demo/video links above.

No API keys, wallet private keys, `.env` files, customer email screenshots with private headers, or video files are committed.

## License

This repository is a hackathon submission and does not currently declare an open-source license.
