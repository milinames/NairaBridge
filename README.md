# NairaBridge

> **Price in naira. Get paid in crypto. Protect your profit margins.**

NairaBridge is an intelligent invoicing solution for Nigerian freelancers, Web3 workers, remote workers, and small business owners. It helps them accept payments from more clients who prefer crypto without giving up the naira value they priced. CoinGecko market intelligence informs which payment options stay open and how long each quote remains valid, helping reduce exposure to unfavorable exchange-rate movements during checkout. A customer can choose a naira bank transfer, USDT on Solana, USDC on Solana, or SOL.

## Why it exists

Freelancers often price work in naira but receive crypto at a changing market rate. A client who prefers cryptocurrency should be an opportunity to grow the business, not a reason to turn away work or accept unnecessary margin pressure. Even a stablecoin payment can lose naira value when exchange rates move between invoicing and payment. NairaBridge keeps the source price in NGN, refreshes CoinGecko market evidence, and lets an AI risk agent adapt payment availability and quote windows. Deterministic server code owns the arithmetic and verification rules, so Smart Payment Protection helps reduce checkout exposure without promising a fixed outcome after payment.

The product includes a genuine Solana Devnet SOL payment verified against the merchant address, automatically confirmed, and persisted as a paid receipt. See the [redacted Devnet receipt](docs/evidence/2026-12-14-devnet/paid-invoice-receipt-devnet.png), [Explorer reference](docs/evidence/2026-12-14-devnet/solana-devnet-explorer-reference.png), and [exact payment evidence](docs/evidence/2026-12-14-devnet/payment-evidence.json).

## Run locally

1. Use Node.js 20 or later.
2. Ensure the host has the `sqlite3` command-line binary and a writable persistent directory. The MVP uses SQLite directly and creates `data/nairabridge.sqlite` on first start.
3. Keep the supplied `ai-models.local.yaml` in the project root for local model selection. It is ignored by Git because it may contain local model configuration and credentials.
4. Populate `.env` locally. Start from `.env.example` and set the CoinGecko key, tier, payment environment, public Solana merchant receiving address, Gemini credential, and a private `NAIRABRIDGE_ADMIN_PASSWORD` for merchant-only screens. Never commit `.env`.
5. Start the server:

```bash
npm install
npm start
```

Open <http://localhost:4173>. For a safe judge walkthrough, use `PAYMENT_ENV=demo`; it never submits a transaction.

`SOLANA_RPC_URL` defaults to the public Solana mainnet-beta RPC. Use a production RPC provider with documented limits and monitoring before deployment; the public endpoint is suitable for this hackathon MVP only.

## Judge demo

- Select **Try the Demo** from the homepage or navigation. The central demo hub has three compact tabs: **Invoice payment** opens the prepared invoice, simulated inbox, shared checkout and receipt; **Online shop** opens Kora Market and its order confirmation; **Smart Payment Protection** opens the three interactive market scenarios.
- Direct demo routes remain available: **Shop demo** still opens the storefront, and shared invoice links still open the customer checkout directly.
- In the shared checkout, compare the live CoinGecko-derived crypto amounts and the AI-selected availability/quote windows. The demo badge and disclosure make the simulation explicit.
- The customer checkout shows the exact quote used for settlement: naira order total, selected crypto amount, CoinGecko NGN rate, market timestamp, fee disclosure, and a `MM:SS` rate lock. Switching USDT, USDC, or SOL updates this panel from the same quote; sample fallback data is labelled and never presented as live.
- Choose a crypto method to see the same payment details and verification path used by a live invoice, then choose **Simulate customer payment**. The public demo uses a non-actionable placeholder recipient; the receipt, paid invoice status, and persistent merchant record update without a blockchain transaction.
- For a genuine environment, **Check for payment** performs read-only finalized RPC checks. It looks for the unique reference first, then safely evaluates ordinary transfers received by the merchant address. A signature alone is never treated as proof of ownership; recipient, mint, amount, finality, and invoice matching are checked.
- No test step sends money. The demo checkout only marks a demo invoice paid through its explicitly labelled simulation endpoint.
- The normal agent demo uses live CoinGecko data. **Unstable market** and **Stablecoin instability** are synthetic conditions and are labelled as simulations.
- Smart Payment Protection now has three interactive paths: **Normal market** opens a live CoinGecko quote with SOL preselected; **Unstable market** pauses SOL and continues with a stablecoin; **Stablecoin instability** pauses USDT and continues with USDC. Each path enters the shared demo checkout, quote breakdown, countdown, simulated payment, and receipt.
- The checkout uses plain customer language: `Complete your payment`, `Payment safety`, and `Powered by Solana`. Detailed payment-safety activity remains visible beside the payment choices without making the customer operate an AI agent.

## Screenshots

![Desktop invoice and demo checkout](docs/screenshots/invoice-demo-desktop.png)

![Mobile merchant invoice list](docs/screenshots/invoices-mobile.png)

![Desktop crypto checkout](docs/screenshots/checkout-desktop.png)

![Mobile crypto checkout](docs/screenshots/checkout-mobile.png)

## AI provider selection and fallback

The server prefers the configured Gemini Flash-Lite model (`gemini-3.1-flash-lite-preview`) and falls back to `gemini-3.5-flash-lite`. A model is used only for structured payment-risk assessment; it does not calculate token amounts, validate quotes, or verify transactions. The server caches assessments by market fingerprint and logs provider/model success or failure without logging credentials.

If every configured model fails, the app returns an explicit unavailable assessment and pauses market-driven crypto quotes. OpenAI entries from the supplied local configuration are not called, so no paid OpenAI API is introduced.

## How Solana is used

- Mainnet USDC and USDT mint addresses are allowlisted in server configuration.
- `PAYMENT_ENV` separates `demo`, `devnet`, and `mainnet`: demo uses an explicit local simulation, devnet verifies test assets, and mainnet creates production payment requests and monitors finalized transactions.
- Each crypto intent creates a unique base58 reference and a Solana Pay transfer URL. The QR is generated locally from that URL.
- Native SOL transfers are matched by system transfer instructions. SPL token payments are matched by the allowlisted mint and positive token-account balance delta owned by the merchant.
- Verification requires a finalized transaction with no RPC-reported error.
- A single backend monitor checks persisted outstanding genuine intents every 15 seconds, one intent per cycle, and resumes them after restart. Browser checkout polling remains a prompt status update, not the only detection path.
- Reference matching is preferred; ordinary transfers can be fallback-matched only when recipient, token, amount, finality, and invoice uniqueness agree. Ambiguous transfers are held for review instead of being assigned automatically.
- Underpayments, late payments, duplicate signatures, and ambiguous transfers are surfaced as non-confirmed states. Duplicate signatures remain protected after restart by a durable unique index.
- NairaBridge never handles private keys or custody. Genuine crypto checkout offers a direct browser-wallet handoff for native SOL when a compatible provider such as Phantom is available, using the persisted intent's amount, recipient, network, and reference; QR, Solana Pay request, address, and manual transfer remain available as the fallback. Bank transfer remains a labelled demonstration option. Any actual conversion after receiving SOL is outside this MVP.

## Invoice lifecycle and storage

Creating an invoice stores the merchant, customer, description, NGN amount, unique invoice number, share token, quote snapshot, AI decision, per-payment-method expiry, email acceptance state, and timestamped history in SQLite. **Send invoice** is guarded against duplicate and concurrent requests. Resend is called only when `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM` are configured, and a successful response must include a provider message ID. The UI reports provider acceptance separately from confirmed inbox delivery, records the acceptance timestamp, and offers a deliberate **Resend invoice** action with confirmation. Failed attempts leave the shareable link available and can be retried safely. The customer can refresh an expired shared quote; the selected payment method's expiry is enforced again on the server.

The customer opens the same shared checkout, creates a persisted payment intent, and receives a receipt only after the appropriate verification path. Demo payment can update only demo invoices. Devnet/mainnet invoices cannot be marked paid by the simulation endpoint. The merchant **Invoices** view reads from SQLite, so status survives application restarts. Checkout and payment-intent requests carry durable idempotency keys, so rapid clicks and retried network requests reuse the same invoice or intent.

The deployment host must keep the SQLite file on persistent writable disk. Set `NAIRABRIDGE_DB_PATH` when the platform does not preserve the project `data/` directory. SQLite runs in WAL mode with a per-connection busy timeout, short queued writes, and bounded lock retries. This is intentionally a small single-process store, not an accounting system or separate payment gateway.

For demo quotes, the displayed method validity and enforced expiry are both at least five minutes so the judge journey has time to complete. Live quote validity remains the AI-selected method window. The overall quote and the selected method expiry are checked independently; an expired method cannot create a payment intent.

### Merchant access and demo boundaries

`NAIRABRIDGE_ADMIN_PASSWORD` enables the lightweight HttpOnly merchant session used for invoice creation, sending, and the private invoice list. It is required in deployment and must never be committed. Homepage content, the simulated inbox, the sample shop, shared invoice links, payment intent creation, and demo simulation remain public. Public demo endpoints only create clearly marked demo records; they do not expose the private merchant list or genuine customer records. Authenticated merchant invoice APIs exclude demo rows, and the simulation endpoint rejects genuine intents on the server.

The demo shop is always demo-only, even when the server is configured for devnet or mainnet. Demo payment intents use a non-actionable placeholder recipient and do not generate a mainnet Solana Pay request or QR code. Devnet and mainnet intents use the configured receiving address, unique references, and the existing deterministic verification engine.

### Payment environments

| Environment | Configuration | Behavior |
| --- | --- | --- |
| Demo | `PAYMENT_ENV=demo` | Fully interactive local inbox, checkout, receipt, and paid status; no chain or bank transaction. |
| Devnet | `PAYMENT_ENV=devnet`, `SOLANA_NETWORK=devnet`, a devnet merchant address, and test assets | Real finalized RPC verification. The default devnet USDC mint is configured; set `SOLANA_USDT_MINT` to enable a chosen devnet USDT mint. |
| Mainnet | `PAYMENT_ENV=mainnet`, `SOLANA_NETWORK=mainnet-beta`, production RPC, merchant address and allowlisted mints | Real Solana Pay requests and finalized monitoring. No mainnet payment was initiated during verification. |

Devnet success testing additionally needs a funded devnet payer wallet and test SOL/SPL tokens. NairaBridge does not store signing keys or submit transfers; those assets must be supplied by an operator or wallet during a manual test.

## How CoinGecko is used

CoinGecko is core to Smart Payment Protection: the server requests live USD/NGN prices for SOL, USDT, and USDC, 24-hour changes, market metadata, and hourly SOL history. Those signals inform which payment options remain available and how long their quotes stay valid, helping businesses reduce exposure to unfavorable market movements during checkout. The AI agent receives only the compact market snapshot, not customer names, emails, wallet credentials, or payment references. CoinGecko volume is displayed as market activity context, never as guaranteed executable liquidity. CoinGecko attribution is shown in the product UI.

## Consumer Apps track fit

NairaBridge is submitted as a consumer payment checkout. The Consumer Apps track describes everyday-use payment flows and asks for a simple interface that lets users act without crypto jargon; this web checkout fits that lens. The product uses CoinGecko data as a core input, uses Solana for actual payment requests and read-only verification, and retains the AI agent as the product differentiator. The new invoice-to-Solana-Pay flow and finalized-payment verification are the clearly separate features added for the hackathon period; the project remains one entry in one track.

The official listing currently confirms: worldwide individual/team participation subject to regional terms; an existing project must add a clearly separate feature built from 1 Dec; one project/one track; CoinGecko data must be core; Solana use must be meaningful; and API keys must never be committed. Submission requires a working app/demo, public GitHub repository, public demo video up to three minutes, README with `.env.example`, CoinGecko and Solana sections, and two to four screenshots/GIFs. Before submission, add the live app/demo URL, public repository URL, video URL, and final screenshots to the submission form. See the [official Consumer Apps listing](https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data) for the authoritative wording and current dates.

The listing permits individual and team entries, but it does not explicitly say whether the same person may submit both a solo entry and a team entry in this track. Confirm that edge case with the organizers; do not treat a separate GitHub account as proof of team eligibility.

## Verification completed

- `npm run check` passes for the server, SQLite store, and browser module.
- Self-hosted Geist Sans and Geist Mono assets load from `/public/fonts`; the browser no longer depends on Google Fonts.
- Mocked Resend requests verified that concurrent sends produce one provider request, repeat sends require the explicit resend path, successful acceptance persists the invoice `Sent` state and timestamp, and provider failures remain retryable without marking a draft sent.
- Authenticated invoice responses exclude demo rows; demo inbox responses contain only demo rows; genuine shared checkout responses derive simulation controls from the persisted invoice quote environment.
- Authenticated CoinGecko live quote flow returned USD/NGN prices and market history.
- Preferred Gemini Flash-Lite returned a valid structured assessment; fallback configuration remains available for rate limits, timeouts, temporary errors, and invalid JSON.
- Solana mainnet-beta `getEpochInfo` connectivity returned successfully.
- A crypto payment intent was created without sending funds; its reference, Solana Pay URL, QR data URL, mint, amount, and public recipient were validated without exposing the recipient value in test output.
- Read-only payment status verification returned `awaiting_payment` when no transaction existed.
- Demo API journey created the simulated inbox invoice, opened its shared checkout, created a crypto payment intent, simulated payment, produced a receipt, and showed the merchant invoice as `paid`.
- Public demo shop journey created a persisted demo order, used the shared payment engine, produced the structured receipt, and never exposed an actionable Solana request even when a merchant address was configured.
- Merchant auth checks rejected unauthenticated invoice-list access, accepted the local test session, and allowed invoice creation/send without exposing credentials.
- Stopping and restarting the server restored the paid invoice, confirmed payment intent, quote, and event history from SQLite.
- Playwright inspection at 1440×900 and 390×844 found the inbox, opened email, shop checkout, receipt, quote countdown, and mobile invoice list usable, with no horizontal overflow, visible mobile actions, and no page or console errors.
- The first shop click now immediately renders a disabled `Preparing your checkout…` state; the same flow was exercised through a demo receipt and merchant `Paid` status.
- Ten concurrent identical shop requests produced one persisted invoice and one quote; ten concurrent identical payment-intent requests produced one persisted intent; five independent requests remained independent.
- A temporary exclusive SQLite lock was released during a request and the bounded busy-timeout/retry path completed successfully without a lock error; validation and oversized-request failures returned redacted consumer-safe messages with no SQL, filesystem path, stack, or credential data.
- Method expiry checks matched the displayed validity exactly (the demo methods returned 300 seconds and expired after the same interval); the quote assessment expiry remains separate.
- A non-funded devnet check created a `cluster=devnet` request and read-only status returned `awaiting_payment`; no signer or test transfer was used.
- Final checkout refinement verification confirmed the two-line shop CTA, deterministic CoinGecko rate arithmetic, live attribution/timestamp, method switching, countdown updates, invoice shared checkout, simulated receipt disclosure, and desktop/mobile layouts with no console errors or horizontal overflow.
- All three interactive market scenarios were exercised end-to-end: normal/SOL, unstable/USDT with SOL paused, and stablecoin-instability/USDC with USDT paused. Sample checkouts remained labelled as sample data and no automatic SOL conversion was introduced.
- Real-money settlement was not initiated. Successful devnet transfer verification, underpayment, late-payment, duplicate-signature, ordinary-transfer fallback, and ambiguous-transfer cases remain implementation-tested but not exercised against a funded on-chain transaction because no devnet signer/test assets were supplied.

## Environment

See [.env.example](.env.example) for `PAYMENT_ENV`, `PUBLIC_BASE_URL`, SQLite path, `NAIRABRIDGE_ADMIN_PASSWORD`, CoinGecko, Gemini, Solana, optional Resend, and devnet mint settings. The real `.env` and `ai-models.local.yaml` stay local and ignored by Git. The current local setup has CoinGecko, a Solana receiving address, Gemini model configuration, and Resend sender settings available. Resend acceptance is not the same as confirmed inbox delivery; the production sender test was previously accepted by Resend and manually observed in Gmail.

For deployment, set `PAYMENT_ENV=mainnet`, a persistent `NAIRABRIDGE_DB_PATH`, a public `PUBLIC_BASE_URL`, a strong `NAIRABRIDGE_ADMIN_PASSWORD`, a production Solana RPC endpoint, the merchant receiving address, the CoinGecko credential, and an independently authorized Gemini credential. For genuine email delivery, set `EMAIL_PROVIDER=resend`, preserve the Resend API key, and set `EMAIL_FROM` to the verified sender address. No billing or paid service is enabled by the application.

## Docker deployment preparation

The included `Dockerfile` installs Node.js 20 and the SQLite CLI. `compose.yml` keeps the app bound to localhost for an existing reverse proxy and stores the database in the named `nairabridge_data` volume. Keep the production `.env` beside `compose.yml`; it is never copied into the image. Before first start, set `PAYMENT_ENV=mainnet`, `PUBLIC_BASE_URL=https://nairabridge.penipex.com`, a strong `NAIRABRIDGE_ADMIN_PASSWORD`, the production Solana and CoinGecko settings, and independently authorized AI credentials.

From the deployment checkout:

```bash
docker compose up -d --build nairabridge
curl --fail http://127.0.0.1:4173/api/status
```

For later approved updates, run `deploy/update.sh /opt/nairabridge`. It fast-forwards the checkout, rebuilds only the NairaBridge image, restarts only that service, and performs a lightweight health check. If a health check fails, the script prints the previous commit for a manual rollback; the `.env` file and named SQLite volume remain outside the image.
