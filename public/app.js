const state = {
  view: "home",
  demoScenario: "normal",
  demoHubTab: "invoice",
  demoData: null,
  demoLoading: false,
  demoError: "",
  status: null,
  invoice: null,
  quote: null,
  quoteError: "",
  invoiceLoading: false,
  selectedMethod: "usdt",
  paymentResult: null,
  paymentIntent: null,
  paymentError: "",
  copyNotice: "",
  paymentStatusLoading: false,
  paymentLoading: false,
  walletPaymentLoading: false,
  walletPaymentPending: false,
  walletNetworkConfirmed: false,
  walletError: "",
  walletNotice: "",
  invoiceMeta: null,
  invoices: [],
  inbox: null,
  listLoading: false,
  sendLoading: false,
  sendNotice: "",
  sendNoticeTone: "",
  sendResendConfirm: false,
  customerMode: false,
  authConfigured: false,
  authenticated: false,
  authLoading: true,
  authError: "",
  pendingMerchantAction: "",
  shareToken: "",
  quoteExpired: false,
  quoteTimerId: null,
  quoteTimerExpiresAt: "",
  paymentPollId: null,
  paymentPollInFlight: false,
  lastPaymentPollAt: 0,
  inboxOpenId: null,
  inboxRead: new Set(),
  shopMode: false,
  shopSelection: "woven-tote",
  shopOrder: null,
  shopCheckoutAttemptId: "",
  demoCheckoutAttemptId: "",
  invoiceAttemptId: "",
  paymentAttemptId: "",
};

const app = document.querySelector("#app");
const $ = (selector) => document.querySelector(selector);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#039;", '"': "&quot;" }[character]));
}

function requestId(prefix) {
  const suffix = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${suffix}`;
}

let solanaWeb3Promise;

function solanaWalletProvider() {
  const phantom = globalThis.window?.phantom?.solana;
  if (phantom?.isPhantom) return phantom;
  const legacy = globalThis.window?.solana;
  return legacy?.isPhantom ? legacy : null;
}

function solanaNetworkLabel(network) {
  return network === "devnet" ? "Solana devnet" : network === "mainnet-beta" ? "Solana mainnet" : network;
}

function solanaRpcEndpoint(network) {
  if (network === "devnet") return "https://api.devnet.solana.com";
  if (network === "mainnet-beta") return "https://api.mainnet-beta.solana.com";
  throw new Error("This wallet request has an unsupported Solana network.");
}

function normalizeWalletNetwork(value) {
  const network = String(value || "").toLowerCase().replace(/^solana:/, "");
  if (network.includes("devnet")) return "devnet";
  if (network.includes("mainnet")) return "mainnet-beta";
  return "";
}

function walletReportedNetwork(provider) {
  return normalizeWalletNetwork(provider?.network || provider?.cluster || provider?.chain);
}

function resetWalletPaymentState() {
  state.walletPaymentLoading = false;
  state.walletPaymentPending = false;
  state.walletNetworkConfirmed = false;
  state.walletError = "";
  state.walletNotice = "";
}

function decimalToAtomic(value, decimals) {
  const [whole = "0", fraction = ""] = String(value).trim().split(".");
  const normalizedFraction = `${fraction}${"0".repeat(decimals)}`.slice(0, decimals);
  const digits = `${whole.replace(/^0+(?=\d)/, "")}${normalizedFraction}`.replace(/^0+(?=\d)/, "") || "0";
  return Number(BigInt(digits));
}

function loadSolanaWeb3() {
  solanaWeb3Promise ||= import("https://esm.sh/@solana/web3.js@1.98.4?bundle");
  return solanaWeb3Promise;
}

function friendlyError(error, fallback = "We couldn't complete that request. Please try again.") {
  if (error?.code === "AUTH_REQUIRED") return "Your merchant session expired. Sign in again.";
  if (error?.code === "AUTH_INVALID") return "That merchant password is not correct.";
  if (error?.code === "MERCHANT_AUTH_NOT_CONFIGURED") return "Merchant access is not configured on this deployment.";
  if (error?.code === "INVALID_INVOICE") return error.safeMessage || "Check the invoice details and try again.";
  if (error?.code === "MARKET_DATA_UNAVAILABLE") return "Live market data is unavailable. Please try again shortly.";
  if (error?.retryable || error?.code === "TEMPORARY_UNAVAILABLE" || error?.code === "CHECKOUT_UNAVAILABLE") return fallback;
  return error?.safeMessage || fallback;
}

function formatNaira(value) {
  return `₦${Math.round(Number(value) || 0).toLocaleString("en-NG")}`;
}

function formatExchangeRate(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return `₦${amount.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

function formatMarketUpdated(timestamp, simulated = false) {
  if (simulated) return "Sample scenario time";
  const date = new Date(timestamp || "");
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return date.toLocaleString("en-NG", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function formatDateTime(timestamp) {
  if (!timestamp) return "—";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" });
}

function formatRateLock(expiresAt) {
  if (!expiresAt) return "—";
  const seconds = remainingSeconds(expiresAt);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

const demoScenarioCopy = {
  normal: {
    label: "Normal market",
    decision: "All three payment choices are ready.",
    detail: "Choose SOL to see the full customer checkout with a live CoinGecko rate.",
    action: "Try SOL checkout",
  },
  "sol-volatility": {
    label: "Unstable market",
    decision: "SOL is paused for this quote.",
    detail: "The market is moving quickly, so NairaBridge pauses SOL to help reduce exposure during checkout. Continue with USDT or USDC.",
    action: "Try stablecoin checkout",
  },
  "stablecoin-instability": {
    label: "Stablecoin instability",
    decision: "USDT is paused for this quote.",
    detail: "USDT moved away from its $1 target. Continue with USDC, the steadier available choice.",
    action: "Try USDC checkout",
  },
};

function demoScenarioInfo(scenario) {
  return demoScenarioCopy[scenario] || demoScenarioCopy.normal;
}

function formatCrypto(value, asset) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const digits = asset === "SOL" ? 4 : 2;
  return `${Number(value).toLocaleString("en-US", { maximumFractionDigits: digits })} ${asset}`;
}

function formatUsd(value) {
  if (value === null || value === undefined) return "—";
  return `$${Number(value).toLocaleString("en-US", { maximumFractionDigits: value < 2 ? 4 : 2 })}`;
}

function formatPct(value) {
  if (value === null || value === undefined) return "—";
  return `${Number(value) > 0 ? "+" : ""}${Number(value).toFixed(2)}%`;
}

function icon(name, className = "") {
  const paths = {
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    back: '<path d="M19 12H5m6 6-6-6 6-6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    pulse: '<path d="M3 12h4l2-7 4 14 2-7h6"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    inbox: '<path d="M4 5h16v14H4z"/><path d="M4 14h4l1.5 2h5L16 14h4"/>',
    external: '<path d="M14 5h5v5M19 5l-8 8"/><path d="M18 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  };
  return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.pulse}</svg>`;
}

function tokenIcon(asset) {
  const normalized = String(asset || "").toUpperCase();
  if (normalized === "USDT") {
    return `<span class="token-icon token-usdt" role="img" aria-label="USDT"><svg class="token-glyph" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7.3 8.4h9.4M12 8.4v7.2M8.7 11.3c1.9.7 4.7.7 6.6 0" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></span>`;
  }
  if (normalized === "USDC") {
    return `<span class="token-icon token-usdc" role="img" aria-label="USDC"><svg class="token-glyph" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M14.7 9.4c-.5-.7-1.3-1-2.5-1-1.4 0-2.3.6-2.3 1.5 0 2.4 5.3 1.1 5.3 3.6 0 .9-.9 1.6-2.5 1.6-1.2 0-2.1-.3-2.8-1M12 7.2v9.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></span>`;
  }
  if (normalized === "SOL") {
    return `<span class="token-icon token-sol" role="img" aria-label="SOL"><svg class="token-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 6.2h11.7l-2.3 2.3H4.1zM6.4 10.9h11.7l-2.3 2.3H4.1zM6.4 15.6h11.7l-2.3 2.3H4.1z" fill="currentColor"/></svg></span>`;
  }
  return `<span class="token-icon token-bank" aria-hidden="true">₦</span>`;
}

function badge(text, tone = "neutral") {
  return `<span class="status-badge ${tone}"><span class="status-dot"></span>${escapeHtml(text)}</span>`;
}

function shell(content, { compact = false } = {}) {
  const isTool = state.view !== "home";
  const privateExperience = state.authenticated && (state.customerMode || ["invoice", "invoice-created", "invoices"].includes(state.view));
  return `<div class="site-shell ${compact ? "compact-shell" : ""}">
    <a class="skip-link" href="#main-content">Skip to content</a>
    <header class="topbar">
      <a class="brand" href="#top" data-action="home" aria-label="NairaBridge home">
        <span class="brand-mark">N</span>
        <span class="brand-name">Naira<span>Bridge</span></span>
      </a>
      <nav class="nav-links" aria-label="Primary navigation">
        ${isTool ? '<button class="nav-link" data-action="home">Home</button>' : '<button class="nav-link" data-action="how">How it works</button>'}
        ${privateExperience ? "" : '<button class="nav-link" data-action="demo-hub">Try the Demo</button>'}
        <button class="nav-link" data-action="invoices">Invoices</button>
        ${state.authenticated ? '<button class="nav-link" data-action="logout">Sign out</button>' : '<button class="nav-link" data-action="merchant-login">Merchant sign in</button>'}
        <button class="nav-cta" data-action="create-invoice">Create an Invoice ${icon("arrow")}</button>
      </nav>
      <button class="mobile-create" data-action="create-invoice" aria-label="Create an invoice">${icon("arrow")}</button>
      <div class="mobile-quick-actions" aria-label="Workspace navigation">${privateExperience ? "" : '<button data-action="demo-hub">Demo</button>'}<button data-action="invoices">Invoices</button></div>
    </header>
    <main id="main-content">${content}</main>
    <footer class="footer"><span>NairaBridge</span><span>Pricing in naira · settlement on Solana · payment options informed by market data</span></footer>
  </div>`;
}

function renderHome() {
  const demo = state.demoData;
  const demoContent = state.demoLoading
    ? `<div class="demo-loading"><span class="spinner"></span><span>Checking market conditions…</span></div>`
    : state.demoError
      ? `<div class="empty-state"><p>${escapeHtml(state.demoError)}</p><button class="text-button" data-action="retry-demo">Try again ${icon("arrow")}</button></div>`
      : demo
        ? renderDemoData(demo)
        : `<div class="empty-state"><p>Load one real market read and two clearly labelled scenarios.</p><button class="secondary-button" data-action="load-demo">Load the agent demo ${icon("arrow")}</button></div>`;

  return shell(`
    <section class="hero page-width" id="top">
      <div class="hero-copy">
        <div class="eyebrow">Intelligent invoicing for the work you already price</div>
        <h1>Price in naira.<br /><span>Get paid in crypto.</span><br />Protect your profit margins.</h1>
        <p class="hero-lede">Accept crypto from more clients while protecting the naira value you priced. NairaBridge uses CoinGecko market intelligence to adapt payment options and quote conditions, helping reduce exposure to unfavorable exchange-rate movements during checkout.</p>
        <div class="hero-actions">
          <button class="primary-button" data-action="create-invoice">Create an Invoice ${icon("arrow")}</button>
          <button class="secondary-button" data-action="demo-hub">Try the Demo ${icon("arrow")}</button>
          <button class="quiet-button" data-action="how">See How It Works</button>
        </div>
        <div class="hero-note"><span class="note-check">${icon("check")}</span> Reach more crypto-paying clients while Smart Payment Protection adapts the checkout to the market.</div>
      </div>
      <div class="hero-visual" aria-label="Illustration of a NairaBridge checkout">
        <div class="receipt-stub"><span>NAIRABRIDGE / CHECKOUT</span><span>01</span></div>
        <div class="checkout-preview">
          <div class="preview-top"><div><span class="mini-label">Invoice from</span><strong>Ayo Studio</strong></div>${badge("Quote protected", "good")}</div>
          <div class="preview-line"><span>Brand identity sprint</span><strong>${formatNaira(185000)}</strong></div>
          <div class="preview-divider"></div>
          <div class="preview-label">Customer pays with</div>
          <div class="preview-methods">
            <div class="preview-method active">${tokenIcon("USDT")}<span><strong>USDT</strong><small>on Solana</small></span><b>93.35</b></div>
            <div class="preview-method">${tokenIcon("USDC")}<span><strong>USDC</strong><small>on Solana</small></span><b>93.36</b></div>
            <div class="preview-method">${tokenIcon("SOL")}<span><strong>SOL</strong><small>quote updates faster</small></span><b>0.66</b></div>
          </div>
          <div class="preview-footer"><span>Locked for 90 seconds</span><span class="live-pulse"><i></i> Market checked</span></div>
        </div>
      </div>
    </section>

    <section class="merchant-strip page-width" aria-label="Example Nigerian storefront">
      <div class="strip-intro"><span class="eyebrow">Try the customer view</span><h2>See NairaBridge inside a small Nigerian shop.</h2></div>
      <div class="merchant-product"><div class="product-mark">KM</div><div><strong>Kora Market</strong><span>Lagos-made essentials · choose an item, then checkout</span></div><div class="product-price"><strong>From ${formatNaira(28000)}</strong><button class="small-button" data-action="demo-hub" data-tab="shop">See it in Try the Demo ${icon("arrow")}</button></div></div>
    </section>

    <section class="demo-section page-width" id="demo">
      <div class="section-heading"><div><div class="eyebrow">Smart Payment Protection</div><h2>Payment choices that respond to the market.</h2></div><p>CoinGecko market intelligence informs which payment options stay open and how long each quote remains valid. Normal conditions use live data; the stress cases are labelled simulations.</p></div>
      <div class="demo-tabs" role="tablist" aria-label="Market scenarios">
        ${demoTab("normal", "Normal market", state.demoScenario === "normal")}
        ${demoTab("sol-volatility", "Unstable market", state.demoScenario === "sol-volatility")}
        ${demoTab("stablecoin-instability", "Stablecoin instability", state.demoScenario === "stablecoin-instability")}
      </div>
      <div class="demo-board">${demoContent}</div>
    </section>

    <section class="how-section page-width" id="how">
      <div class="section-heading"><div><div class="eyebrow">For the person getting paid</div><h2>Protect your profit margin at checkout.</h2></div><p>Set the price in naira, then give customers a payment choice that reflects the market without relying on a fixed crypto amount.</p></div>
      <div class="how-grid">
        <article class="how-step"><span class="step-mark">01</span><h3>Set the price in naira</h3><p>Describe the work, name the customer if you need to, and choose the amount you want to receive.</p></article>
        <article class="how-step"><span class="step-mark">02</span><h3>Share one checkout link</h3><p>Your customer sees bank transfer, USDT, USDC and SOL in one familiar payment view.</p></article>
        <article class="how-step"><span class="step-mark">03</span><h3>Protect the quote</h3><p>CoinGecko market data informs the agent's quote window and which rails stay open.</p></article>
      </div>
      <div class="integration-note"><div class="integration-logo">CG</div><div><strong>Built with CoinGecko market data and Solana payment rails.</strong><span>CoinGecko supplies the price, change and market context. Solana Pay requests and read-only RPC verification handle USDT, USDC and SOL. Naira bank transfer and any SOL conversion remain simulated; NairaBridge never holds keys.</span></div><span class="integration-lock">${icon("lock")} server-side</span></div>
    </section>
  `);
}

function demoTab(id, label, selected) {
  return `<button class="demo-tab ${selected ? "selected" : ""}" role="tab" aria-selected="${selected}" data-action="demo-tab" data-scenario="${id}">${escapeHtml(label)}</button>`;
}

const demoHubCopy = {
  invoice: {
    label: "Invoice payment",
    eyebrow: "Complete simulated invoice journey",
    title: "See the invoice from both sides.",
    description: "A sample invoice is prepared for you, delivered to a simulated inbox, and opened through View & Pay Invoice. Finish the shared checkout, simulated payment and receipt without a real email address.",
    note: "No merchant sign-in, customer email or wallet is needed.",
    action: "Open sample invoice inbox",
    actionName: "inbox",
    steps: ["Sample invoice", "Simulated inbox", "Checkout + receipt"],
  },
  shop: {
    label: "Online shop",
    eyebrow: "Kora Market storefront",
    title: "Try a customer-facing crypto purchase.",
    description: "Browse Lagos-made essentials, choose a naira-priced product, inspect the real quote breakdown, and finish a simulated payment and order confirmation.",
    note: "The shop uses the same quote, protection and checkout components.",
    action: "Open Kora Market",
    actionName: "shop",
    steps: ["Choose a product", "Review crypto quote", "Order confirmation"],
  },
  protection: {
    label: "Smart Payment Protection",
    eyebrow: "Three interactive market conditions",
    title: "Watch payment choices adapt.",
    description: "Compare normal live CoinGecko pricing with two clearly labelled sample conditions. Each scenario opens the shared checkout with the available payment choices, countdown, simulated payment and receipt.",
    note: "Normal market uses live data; sample conditions are never presented as live pricing.",
    action: "Explore market scenarios",
    actionName: "demo-scenarios",
    steps: ["Normal market", "Unstable market", "Stablecoin instability"],
  },
};

function demoHubTab(id, label, selected) {
  return `<button class="demo-hub-tab ${selected ? "selected" : ""}" role="tab" aria-selected="${selected}" aria-controls="demo-hub-panel" data-action="demo-hub-tab" data-tab="${id}">${escapeHtml(label)}</button>`;
}

function renderDemoHub() {
  const tab = demoHubCopy[state.demoHubTab] ? state.demoHubTab : "invoice";
  const copy = demoHubCopy[tab];
  return shell(`<section class="tool-page page-width demo-hub-page">
    <div class="tool-intro demo-hub-intro"><div><div class="eyebrow">Public demo</div><h1>Try the Demo.</h1></div><p>Choose a complete experience below. No registration, merchant password, wallet or real funds are required.</p></div>
    <div class="demo-hub-tabs" role="tablist" aria-label="Demo experiences">
      ${demoHubTab("invoice", "Invoice payment", tab === "invoice")}
      ${demoHubTab("shop", "Online shop", tab === "shop")}
      ${demoHubTab("protection", "Smart Payment Protection", tab === "protection")}
    </div>
    <section class="demo-hub-panel" id="demo-hub-panel" role="tabpanel">
      <div class="demo-hub-copy"><span class="eyebrow">${escapeHtml(copy.eyebrow)}</span><h2>${escapeHtml(copy.title)}</h2><p>${escapeHtml(copy.description)}</p><div class="demo-hub-note">${icon("check")} ${escapeHtml(copy.note)}</div><button class="primary-button" data-action="${copy.actionName}">${escapeHtml(copy.action)} ${icon("arrow")}</button></div>
      <div class="demo-hub-preview" aria-label="${escapeHtml(copy.label)} journey steps">${copy.steps.map((step, index) => `<div class="demo-hub-step"><span>${String(index + 1).padStart(2, "0")}</span><strong>${escapeHtml(step)}</strong></div>`).join("")}</div>
    </section>
  </section>`, { compact: true });
}

function renderDemoData(data) {
  const { snapshot, assessment, methods, activity } = data;
  const scenario = demoScenarioInfo(data.scenario);
  const usdt = snapshot.assets.USDT;
  const usdc = snapshot.assets.USDC;
  const sol = snapshot.assets.SOL;
  const sourceTone = snapshot.simulated ? "simulated" : "good";
  const decision = assessment.available ? `<div class="decision-summary"><div class="decision-icon">${icon("pulse")}</div><div><span class="mini-label">Payment protection</span><strong>${escapeHtml(scenario.decision)}</strong><small>${escapeHtml(scenario.detail)} AI preference: ${escapeHtml(assessment.settlementPreference)}.</small></div></div>` : `<div class="decision-summary warning"><div class="decision-icon">!</div><div><span class="mini-label">Payment protection paused</span><strong>Crypto choices stay paused until a fresh market check is available.</strong><small>Try this scenario again in a moment.</small></div></div>`;
  return `<div class="demo-result">
    <div class="demo-meta"><span>${badge(scenario.label, sourceTone)}</span><span class="freshness">${snapshot.simulated ? "Sample market condition — not live pricing" : `Fetched ${timeAgo(snapshot.fetchedAt)}`}</span></div>
    <div class="demo-columns">
      <div class="evidence-column"><div class="column-title"><span>Market evidence</span><span class="column-rule"></span></div>
        <div class="evidence-list">
          ${evidenceRow("USDT", formatUsd(usdt.usd), `NGN ${Number(usdt.ngn).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`, formatPct(usdt.change24h), Math.abs(Number(usdt.change24h || 0)) < 1 ? "good" : "watch")}
          ${evidenceRow("USDC", formatUsd(usdc.usd), `NGN ${Number(usdc.ngn).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`, formatPct(usdc.change24h), Math.abs(Number(usdc.change24h || 0)) < 1 ? "good" : "watch")}
          ${evidenceRow("SOL", formatUsd(sol.usd), `NGN ${Number(sol.ngn).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`, formatPct(sol.change24h), Number(snapshot.solVolatility24h) > 8 ? "watch" : "good")}
        </div>
        <div class="evidence-foot"><span>SOL price movement</span><strong>${snapshot.solVolatility24h === null ? "—" : `${snapshot.solVolatility24h}% / 24h`}</strong><span>Distance from $1</span><strong>USDT ${snapshot.stablecoinDeviation.USDT}% · USDC ${snapshot.stablecoinDeviation.USDC}%</strong></div>
        <p class="data-note">${escapeHtml(snapshot.liquidity.note)}</p>
      </div>
      <div class="decision-column"><div class="column-title"><span>What changes for the customer</span><span class="column-rule"></span></div>${decision}<div class="option-row">${methods.filter((method) => method.type === "crypto").map((method) => `<div class="decision-option">${tokenIcon(method.asset)}<span><strong>${method.asset}</strong><small>${method.available ? `${method.quoteValiditySeconds}s quote` : "Paused for this quote"}</small></span><b class="${method.available ? "available" : "restricted"}">${method.available ? "Available" : "Paused"}</b></div>`).join("")}</div><div class="activity-mini">${activity.slice(-2).map((item) => `<div><span class="activity-dot"></span><span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.detail)}</small></span></div>`).join("")}</div><button class="primary-button demo-checkout-button" data-action="scenario-checkout" data-scenario="${escapeHtml(data.scenario)}" ${!assessment.available || state.paymentLoading ? "disabled" : ""}>${state.paymentLoading ? '<span class="spinner"></span> Preparing checkout…' : `${escapeHtml(scenario.action)} ${icon("arrow")}`}</button></div>
    </div>
  </div>`;
}

function evidenceRow(label, price, naira, change, tone) {
  return `<div class="evidence-row"><span class="asset-code">${label}</span><span><strong>${price}</strong><small>${naira}</small></span><b class="change ${tone}">${change}</b></div>`;
}

function timeAgo(date) {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(date)) / 1000));
  if (!Number.isFinite(seconds)) return "just now";
  if (seconds < 60) return "just now";
  return `${Math.round(seconds / 60)}m ago`;
}

function renderInvoice() {
  const values = state.invoice || { businessName: "Your business", customerName: "Customer name", customerEmail: "customer@example.com", description: "Product or service", amountNgn: "185000" };
  return shell(`<section class="tool-page page-width">
    <button class="back-link" data-action="home">${icon("back")} Back to NairaBridge</button>
    <div class="tool-intro"><div><div class="eyebrow">Create an invoice</div><h1>Start with the price<br />you want to keep.</h1></div><p>Create the invoice, send it, then hand the customer a familiar shared checkout. Email delivery is optional; the link always works.</p></div>
    <div class="tool-grid">
      <form class="form-card" id="invoice-form">
        <div class="form-card-head"><div><span class="mini-label">Invoice details</span><h2>What are you getting paid for?</h2></div><span class="form-step">1 / 2</span></div>
        <div class="field-grid">
          <label>Business name<input id="businessName" name="businessName" value="${escapeHtml(values.businessName)}" required autocomplete="organization" /></label>
          <label>Customer name<input id="customerName" name="customerName" value="${escapeHtml(values.customerName || values.customer)}" placeholder="Customer name" required autocomplete="name" /></label>
        </div>
        <label>Customer email<input id="customerEmail" name="customerEmail" type="email" value="${escapeHtml(values.customerEmail)}" placeholder="customer@example.com" required autocomplete="email" inputmode="email" /></label>
        <label>Product or service description<input id="description" name="description" value="${escapeHtml(values.description)}" required /></label>
        <label>Amount in naira<div class="amount-input"><span>₦</span><input id="amountNgn" name="amountNgn" value="${escapeHtml(values.amountNgn)}" inputmode="decimal" required min="1" /></div></label>
        ${state.quoteError ? `<div class="form-error" role="alert">${escapeHtml(state.quoteError)}</div>` : ""}
        <button class="primary-button full-width" type="submit" ${state.invoiceLoading ? "disabled" : ""}>${state.invoiceLoading ? '<span class="spinner"></span> Checking the market…' : `Create invoice & quote ${icon("arrow")}`}</button>
        <p class="form-help">Your customer receives a unique invoice number and a shareable checkout link. Names and emails stay out of the market assessment.</p>
      </form>
      <aside class="side-card"><div class="side-card-top"><span class="mini-label">The same payment engine</span>${badge("Server-side", "neutral")}</div><h3>One link, one clear payment journey.</h3><div class="side-method">${tokenIcon("NGN")}<span><strong>Invoice email</strong><small>Optional live delivery</small></span></div><div class="side-method">${tokenIcon("USDT")}<span><strong>USDT on Solana</strong><small>Reference-matched verification</small></span></div><div class="side-method">${tokenIcon("USDC")}<span><strong>USDC on Solana</strong><small>Recipient and mint checked</small></span></div><div class="side-method">${tokenIcon("SOL")}<span><strong>SOL</strong><small>Finalized RPC verification</small></span></div><div class="side-note">${icon("lock")} Live email is optional; the secure payment link works independently.</div></aside>
    </div>
  </section>`, { compact: true });
}

function invoiceStatusLabel(status) {
  return ({ pending: "Draft", sent: "Sent", awaiting_payment: "Awaiting payment", paid: "Paid", underpaid: "Underpaid", late_payment: "Late payment", ambiguous: "Needs review", duplicate: "Duplicate" })[status] || status || "Unknown";
}

function invoiceStatusTone(status) {
  return status === "paid" ? "good" : ["underpaid", "late_payment", "ambiguous", "duplicate"].includes(status) ? "warning" : "neutral";
}

function renderInvoiceCreated() {
  const invoice = state.invoiceMeta;
  if (!invoice) return renderInvoice();
  const emailAccepted = invoice.emailStatus === "accepted";
  const emailFailed = invoice.emailStatus === "failed";
  const emailConfigured = invoice.emailConfigured === true && invoice.emailStatus !== "not_configured";
  const emailFeedback = state.sendNotice
    ? `<div class="inline-note ${state.sendNoticeTone || ""}" role="status" aria-live="polite">${escapeHtml(state.sendNotice)}</div>`
    : invoice.emailLastError
      ? `<div class="inline-note warning" role="status" aria-live="polite">Last email attempt was not accepted: ${escapeHtml(invoice.emailLastError)} You can resend safely.</div>`
      : emailAccepted
      ? `<div class="inline-note good" role="status" aria-live="polite">Resend accepted the invoice email for ${escapeHtml(invoice.customerEmail)}. Inbox delivery is not confirmed.</div>`
      : emailFailed
        ? `<div class="inline-note warning" role="status" aria-live="polite">${escapeHtml(invoice.emailLastError || "Resend did not accept the email. You can safely try again.")}</div>`
        : !emailConfigured
          ? `<div class="inline-note warning" role="status" aria-live="polite">Live email delivery is not configured. Share the payment link instead.</div>`
          : `<div class="inline-note">Live email is configured and ready. The payment link is also available to share.</div>`;
  const resendControls = emailAccepted
    ? state.sendResendConfirm
      ? `<div class="resend-confirm" role="group" aria-label="Confirm invoice resend"><span>Send this invoice to ${escapeHtml(invoice.customerEmail)} again?</span><button class="secondary-button" data-action="cancel-resend">Cancel</button><button class="primary-button" data-action="confirm-resend" ${state.sendLoading ? "disabled" : ""}>Confirm resend</button></div>`
      : `<button class="secondary-button" data-action="resend-invoice" ${state.sendLoading ? "disabled" : ""}>Resend invoice</button>`
    : `<button class="primary-button" data-action="send-invoice" ${state.sendLoading ? "disabled" : ""}>${state.sendLoading ? '<span class="spinner"></span> Sending invoice…' : `Send invoice ${icon("arrow")}`}</button>`;
  const acceptedMeta = emailAccepted ? `<p class="email-status-meta"><strong>Accepted by ${escapeHtml(invoice.emailProvider || "email provider")}</strong> · ${escapeHtml(formatDateTime(invoice.emailAcceptedAt || invoice.sentAt))}. Inbox delivery is not confirmed.</p>` : "";
  return shell(`<section class="tool-page page-width">
    <button class="back-link" data-action="create-invoice">${icon("back")} Create another invoice</button>
    <div class="tool-intro"><div><div class="eyebrow">Invoice ready</div><h1>Send it, then let the customer pay.</h1></div><p>Your invoice has a unique reference and a shareable link. Email acceptance is recorded separately from confirmed inbox delivery.</p></div>
    <div class="invoice-created-grid">
      <section class="form-card invoice-summary"><div class="form-card-head"><div><span class="mini-label">${escapeHtml(invoice.invoiceNumber)}</span><h2>${escapeHtml(invoice.description)}</h2></div>${badge(invoiceStatusLabel(invoice.status), invoiceStatusTone(invoice.status))}</div><div class="summary-total"><span>Amount due</span><strong>${formatNaira(invoice.amountNgn)}</strong></div><div class="summary-details"><span>From <strong>${escapeHtml(invoice.merchantName)}</strong></span><span>To <strong>${escapeHtml(invoice.customerName)}</strong> · ${escapeHtml(invoice.customerEmail)}</span></div><label class="share-label">Shareable payment link<input readonly value="${escapeHtml(invoice.shareLink)}" /></label><div class="button-row invoice-actions"><button class="secondary-button" data-action="copy" data-copy="${escapeHtml(invoice.shareLink)}">${state.copyNotice || "Copy link"}</button>${resendControls}</div>${acceptedMeta}${emailFeedback}</section>
      <aside class="side-card journey-card"><div class="side-card-top"><span class="mini-label">Customer payment</span>${badge("Live checkout", "good")}</div><h3>Open the customer payment.</h3><button class="primary-button full-width" data-action="open-shared" data-token="${escapeHtml(invoice.shareToken)}">Open customer checkout ${icon("arrow")}</button><button class="secondary-button full-width" data-action="copy" data-copy="${escapeHtml(invoice.shareLink)}">${state.copyNotice || "Copy link"}</button><button class="quiet-button full-width light-link" data-action="invoices">View all invoices</button><p class="form-help">Customers pay through the shared link. Payment status updates after verified checkout activity.</p></aside>
    </div>
  </section>`, { compact: true });
}

function renderInvoices() {
  const rows = state.invoices || [];
  return shell(`<section class="tool-page page-width invoices-page"><div class="tool-intro"><div><div class="eyebrow">Merchant workspace</div><h1>Your invoices.</h1></div><p>Persistent records survive a restart. Paid status is only set by a verified checkout.</p></div><div class="list-toolbar"><span class="mini-label">${rows.length} invoice${rows.length === 1 ? "" : "s"}</span><button class="primary-button" data-action="create-invoice">Create an Invoice ${icon("arrow")}</button></div>${state.listLoading ? `<div class="empty-state"><span class="spinner"></span><p>Loading invoices…</p></div>` : rows.length ? `<div class="invoice-list">${rows.map((invoice) => `<article class="invoice-row"><div><span class="mini-label">${escapeHtml(invoice.invoiceNumber)}</span><h2>${escapeHtml(invoice.description)}</h2><p>${escapeHtml(invoice.customerName)} · ${escapeHtml(invoice.customerEmail)}</p></div><div class="invoice-row-amount"><strong>${formatNaira(invoice.amountNgn)}</strong>${badge(invoiceStatusLabel(invoice.status), invoiceStatusTone(invoice.status))}</div><div class="invoice-row-actions"><button class="small-button" data-action="open-shared" data-token="${escapeHtml(invoice.shareToken)}">Open checkout</button><button class="small-button" data-action="copy" data-copy="${escapeHtml(invoice.shareLink)}">Copy link</button></div></article>`).join("")}</div>` : `<div class="empty-state"><p>No invoices yet.</p><button class="primary-button" data-action="create-invoice">Create your first invoice ${icon("arrow")}</button></div>`}</section>`, { compact: true });
}

function renderInbox() {
  const inbox = state.inbox;
  const invoices = inbox?.invoices || [];
  const opened = invoices.find((invoice) => invoice.id === state.inboxOpenId) || invoices[0];
  return shell(`<section class="tool-page page-width inbox-page"><button class="back-link" data-action="demo-hub">${icon("back")} Back to demo selection</button><div class="tool-intro"><div><div class="eyebrow">Customer view</div><h1>Your inbox, kept inside the demo.</h1></div><p>Experience the complete invoice journey without entering a real email address. This mailbox is simulated and isolated from live delivery.</p></div><div class="demo-disclosure">${icon("inbox")} Simulated inbox · ${inbox?.emailConfigured ? "live delivery is also configured" : "live email delivery is not configured"}</div>${state.listLoading ? `<div class="empty-state"><span class="spinner"></span><p>Loading the simulated inbox…</p></div>` : invoices.length ? `<div class="inbox-layout"><aside class="mail-list" aria-label="Inbox messages">${invoices.map((invoice) => { const read = state.inboxRead.has(invoice.id); return `<button class="mail-row ${opened?.id === invoice.id ? "selected" : ""} ${read ? "read" : "unread"}" data-action="open-email" data-id="${escapeHtml(invoice.id)}"><span class="mail-row-icon">${icon(read ? "mail" : "inbox")}</span><span><strong>${escapeHtml(invoice.merchantName)}</strong><small>Invoice ${escapeHtml(invoice.invoiceNumber)}</small><em>${escapeHtml(invoice.description)}</em></span><time>${timeAgo(invoice.sentAt || invoice.createdAt)}</time></button>`; }).join("")}<button class="secondary-button full-width" data-action="refresh-inbox">Refresh inbox</button></aside><article class="email-card email-opened">${opened ? `<div class="email-meta"><span class="mail-avatar">${escapeHtml((opened.merchantName || "N").slice(0, 1))}</span><span><strong>${escapeHtml(opened.merchantName)}</strong><small>to ${escapeHtml(opened.customerName)} · ${escapeHtml(opened.customerEmail)}</small></span><span class="email-time">${timeAgo(opened.sentAt || opened.createdAt)}</span></div><div class="email-subject">Invoice ${escapeHtml(opened.invoiceNumber)} · ${escapeHtml(opened.description)}</div><p>Hi ${escapeHtml(opened.customerName)}, your invoice is ready. Review the details below and choose how you would like to pay.</p><div class="email-invoice-details"><div><span>From</span><strong>${escapeHtml(opened.merchantName)}</strong></div><div><span>Description</span><strong>${escapeHtml(opened.description)}</strong></div><div><span>Amount in naira</span><strong>${formatNaira(opened.amountNgn)}</strong></div><div><span>Invoice reference</span><strong>${escapeHtml(opened.invoiceNumber)}</strong></div></div><button class="primary-button" data-action="open-shared" data-token="${escapeHtml(opened.shareToken)}">View &amp; Pay Invoice ${icon("arrow")}</button>` : `<div class="empty-state"><p>Select an email to read it.</p></div>`}</article></div>` : `<div class="empty-state"><p>The simulated inbox is empty.</p><button class="primary-button" data-action="refresh-inbox">Load demo email</button></div>`}</section>`, { compact: true });
}

function renderAuth() {
  return shell(`<section class="tool-page page-width auth-page"><div class="auth-card"><div class="eyebrow">Merchant workspace</div><h1>Keep your invoices private.</h1><p>Sign in to create invoices, send them, and view merchant records. Public customer experiences remain separate from this workspace.</p>${!state.authConfigured ? `<div class="form-error" role="alert">Merchant access is not configured on this deployment yet.</div>` : state.authError ? `<div class="form-error" role="alert">${escapeHtml(state.authError)}</div>` : ""}<form id="auth-form"><label for="adminPassword">Merchant password<div class="password-field"><input id="adminPassword" name="password" type="password" required autocomplete="current-password" /><button class="password-toggle" type="button" data-action="toggle-password" aria-label="Show password" aria-pressed="false">Show</button></div></label><button class="primary-button full-width" type="submit" ${state.authLoading || !state.authConfigured ? "disabled" : ""}>${state.authLoading ? '<span class="spinner"></span> Checking…' : `Sign in ${icon("arrow")}`}</button></form><p class="form-help">This lightweight access check is for the merchant workspace only; it is not a registration system.</p></div></section>`, { compact: true });
}

const shopProducts = [
  { id: "woven-tote", name: "Woven market tote", detail: "Hand-finished in Lagos", price: 28000 },
  { id: "ceramic-cup", name: "Hand-thrown ceramic cup", detail: "Small-batch studio piece", price: 18500 },
  { id: "linen-set", name: "Linen table set", detail: "Made for everyday hosting", price: 42000 },
];

function selectedShopProduct() {
  return shopProducts.find((product) => product.id === state.shopSelection) || shopProducts[0];
}

function renderShop() {
  const selected = selectedShopProduct();
  const buttonLabel = state.paymentLoading
    ? '<span class="spinner"></span> Preparing your checkout…'
    : `<span class="shop-pay-label">Pay with crypto ${icon("arrow")}</span><span class="shop-pay-brand"><span class="brand-mark brand-mark-small">N</span>Powered by NairaBridge</span>`;
  return shell(`<section class="tool-page page-width shop-page"><button class="back-link" data-action="demo-hub">${icon("back")} Back to demo selection</button><div class="shop-brand-line"><span class="shop-logo">KM</span><div><div class="eyebrow">Sample Nigerian storefront</div><h1>Kora Market</h1><p>Lagos-made essentials, priced in naira.</p></div><span class="shop-demo-tag">Demo shop</span></div><div class="shop-layout"><section class="shop-products"><div class="section-heading compact-heading"><div><span class="mini-label">Shop the collection</span><h2>Choose one item</h2></div><p>Bank transfer is shown as a simulated option. Crypto checkout uses the same NairaBridge quote and payment engine.</p></div>${shopProducts.map((product) => `<button class="shop-product ${product.id === selected.id ? "selected" : ""}" data-action="select-product" data-product="${product.id}"><span class="shop-product-image">${product.id === "woven-tote" ? "WT" : product.id === "ceramic-cup" ? "CC" : "LS"}</span><span><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.detail)}</small></span><b>${formatNaira(product.price)}</b></button>`).join("")}</section><aside class="shop-cart"><div class="shop-cart-head"><span class="shop-cart-icon">${icon("inbox")}</span><span><strong>Your order</strong><small>Demo cart · 1 item</small></span></div><div class="cart-line"><span>${escapeHtml(selected.name)}</span><strong>${formatNaira(selected.price)}</strong></div><div class="cart-line muted"><span>Delivery</span><span>Included</span></div><div class="shop-total"><span>Order total</span><strong>${formatNaira(selected.price)}</strong></div><div class="shop-pay-choice">${tokenIcon("NGN")}<span><strong>Bank transfer</strong><small>Simulated option</small></span></div><div class="shop-pay-choice chosen">${tokenIcon("SOL")}<span><strong>Pay with crypto</strong><small>Powered by NairaBridge</small></span></div><button class="primary-button shop-pay-button full-width" data-action="shop-pay" ${state.paymentLoading ? "disabled" : ""}>${buttonLabel}</button>${state.paymentError ? `<div class="form-error" role="alert">${escapeHtml(state.paymentError)}</div>` : ""}<div class="demo-disclosure">${icon("pulse")} Demo order only. No funds move.</div></aside></div></section>`, { compact: true });
}

function renderRateBreakdown(quote, method, expiresAt) {
  if (!method || method.type !== "crypto" || !Number.isFinite(Number(method.exchangeRateNgn))) return "";
  const simulated = Boolean(method.rateIsSimulated || quote.snapshot?.simulated);
  const sourceLabel = simulated ? "Sample market data" : "CoinGecko market data";
  const sourceDetail = simulated ? "Not a live CoinGecko rate" : "Market reference rate";
  const updatedAt = method.marketUpdatedAt || quote.snapshot?.marketUpdatedAt || quote.snapshot?.fetchedAt;
  const fee = Number(method.feeNgn) || 0;
  return `<section class="rate-breakdown" aria-label="Crypto exchange rate breakdown"><div class="rate-breakdown-head"><div><span class="mini-label">Transparent crypto price</span><strong>${escapeHtml(method.asset)} rate for this quote</strong></div><span class="rate-attribution"><span class="coingecko-mark">CG</span>${sourceLabel}</span></div><div class="rate-breakdown-grid"><div><span>Order total</span><strong>${formatNaira(quote.amountNgn)}</strong></div><div><span>Exchange rate</span><strong>1 ${escapeHtml(method.asset)} = ${formatExchangeRate(method.exchangeRateNgn)}</strong></div><div><span>You pay</span><strong>${escapeHtml(method.displayAmount || formatCrypto(method.amount, method.asset))}</strong></div></div><div class="rate-breakdown-meta"><span>Last updated ${escapeHtml(formatMarketUpdated(updatedAt, simulated))}</span><span>Rate locked for <strong id="rate-lock-clock">${formatRateLock(expiresAt)}</strong></span></div><p class="rate-breakdown-note">${escapeHtml(method.feeDisclosure || (fee ? `NairaBridge fee: ${formatNaira(fee)}` : "No additional NairaBridge fee."))} ${sourceDetail}. Wallet or network fees, if any, are shown by your wallet.</p></section>`;
}

function renderCheckout() {
  const quote = state.quote;
  const available = quote.methods.filter((method) => method.available);
  const selected = quote.methods.find((method) => method.id === state.selectedMethod) || available[0];
  const scenario = quote.scenario ? demoScenarioInfo(quote.scenario) : null;
  const activeExpiresAt = state.paymentIntent?.expiresAt || selected?.expiresAt || quote.expiresAt;
  const expired = state.quoteExpired || (activeExpiresAt && Date.parse(activeExpiresAt) <= Date.now());
  const intentActive = state.paymentIntent && (state.paymentIntent.asset === selected?.asset || (selected?.type === "bank" && state.paymentIntent.asset === "NGN"));
  return shell(`<section class="checkout-page page-width">
    <button class="back-link" data-action="back-invoice">${icon("back")} ${state.shopMode ? "Back to shop" : scenario ? "Back to demo selection" : state.customerMode ? "Back to invoice" : "Edit invoice"}</button>
    <div class="checkout-header"><div><div class="eyebrow">Complete your payment ${quote.environment === "demo" ? `· Demo${scenario ? ` · ${escapeHtml(scenario.label)}` : ""}` : ""}</div><h1>${escapeHtml(quote.merchant.description)}</h1><p>Paying <strong>${formatNaira(quote.amountNgn)}</strong> to ${escapeHtml(quote.merchant.name)}${quote.merchant.customer ? ` for ${escapeHtml(quote.merchant.customer)}` : ""}.</p></div><div class="checkout-badges">${badge(quote.environment === "demo" ? "Demo checkout" : quote.assessment.available ? "Payment protected" : "Payment safety paused", quote.environment === "demo" ? "simulated" : quote.assessment.available ? "good" : "warning")}</div></div>
    <div class="checkout-grid">
      <section class="payment-card"><div class="payment-card-head"><div><span class="mini-label">Choose how to pay</span><h2>Complete your payment</h2></div><span class="quote-clock" id="quote-clock">${expired ? "Quote expired" : activeExpiresAt ? `Valid for ${remainingSeconds(activeExpiresAt)}s` : "Payment safety checking"}</span></div>
        <div class="payment-options" role="radiogroup" aria-label="Payment methods">${quote.methods.map((method) => renderPaymentMethod(method, selected?.id)).join("")}</div>
        ${renderRateBreakdown(quote, selected, activeExpiresAt)}
        ${expired ? `<div class="form-error" role="alert">This payment quote has expired. ${state.shareToken || state.shopMode ? '<button class="text-button" data-action="refresh-quote">Refresh the quote</button>' : "Return to the invoice to create a fresh quote."}</div>` : selected && !selected.available ? '<div class="inline-note warning">This option is paused for this quote.</div>' : ""}
        ${intentActive ? renderPaymentRequest(state.paymentIntent) : `<button class="primary-button full-width" data-action="pay" ${!selected || !selected.available || expired || state.paymentLoading ? "disabled" : ""}>${state.paymentLoading ? '<span class="spinner"></span> Preparing…' : `Continue with ${selected ? escapeHtml(selected.label) : "payment"} ${icon("arrow")}`}</button>`}
        ${state.paymentError ? `<div class="form-error" role="alert">${escapeHtml(state.paymentError)}</div>` : ""}
        ${state.paymentResult ? `<div class="payment-result" role="status"><span class="result-icon">${icon("check")}</span><div><strong>${escapeHtml(state.paymentResult.message)}</strong><small>${escapeHtml(state.paymentResult.settlement)}</small></div></div>` : ""}
        <p class="payment-disclaimer">${quote.environment === "demo" ? "Demo checkout — no real funds are transferred." : "Your wallet sends the payment. NairaBridge checks the recipient, token, amount and finalized Solana transaction."}</p>
      </section>
      <aside class="checkout-side"><div class="receipt-card"><div class="receipt-head"><span>${escapeHtml(quote.merchant.name)}</span><span>${new Date(quote.createdAt).toLocaleDateString("en-NG", { day: "2-digit", month: "short" })}</span></div><div class="receipt-description"><span>${escapeHtml(quote.merchant.description)}</span><strong>${formatNaira(quote.amountNgn)}</strong></div><div class="receipt-rule"></div><div class="receipt-total"><span>Invoice price</span><strong>${formatNaira(quote.amountNgn)}</strong></div><div class="receipt-source">${icon("pulse")} Price checked ${timeAgo(quote.snapshot.fetchedAt)}</div></div><div class="activity-card"><div class="mini-label">Payment safety</div>${quote.activity.map((item) => `<div class="activity-item"><span class="activity-dot"></span><span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.detail)}</small></span></div>`).join("")}</div><div class="settlement-note">${tokenIcon("SOL")}<div><strong>Powered by Solana</strong><small>Your invoice is priced in naira; the customer pays in crypto. Solana checks the payment details.</small></div></div></aside>
    </div>
  </section>`, { compact: true });
}

function paymentStatusLabel(status) {
  return ({
    awaiting_payment: "Awaiting payment",
    confirmed: "Payment verified",
    underpaid: "Amount received is short",
    late: "Payment received after quote expiry",
    duplicate: "Transaction already matched",
    ambiguous: "Needs manual review",
  })[status] || "Verification unavailable";
}

function paymentStatusTone(status) {
  return status === "confirmed" ? "good" : status === "awaiting_payment" ? "neutral" : "warning";
}

function renderPaymentRequest(intent) {
  const statusTone = paymentStatusTone(intent.status);
  const signature = intent.transactionSignature ? `<a class="signature-link" href="https://explorer.solana.com/tx/${encodeURIComponent(intent.transactionSignature)}?cluster=${intent.network === "devnet" ? "devnet" : "mainnet-beta"}" target="_blank" rel="noreferrer">View transaction ${icon("external")}</a>` : "";
  const isDemo = intent.simulated;
  const isBank = intent.asset === "NGN";
  const networkLabel = solanaNetworkLabel(intent.network);
  const details = isBank ? `<div class="demo-payment-box"><strong>Demo bank transfer</strong><p>This option is simulated for the demo. Use the button below to complete it.</p><div class="payment-detail"><span>Reference</span><code>${escapeHtml(intent.invoiceNumber)}</code></div></div>` : `<div class="payment-details"><div class="payment-detail"><span>Amount</span><strong>${escapeHtml(intent.displayAmount)}</strong></div><div class="payment-detail"><span>Network</span><strong>${escapeHtml(networkLabel)}</strong></div><div class="payment-detail"><span>Receiving address</span><code>${escapeHtml(intent.recipient)}</code><button class="small-button" data-action="copy" data-copy="${escapeHtml(intent.recipient)}">Copy</button></div><div class="payment-detail"><span>Payment reference</span><code>${escapeHtml(intent.reference)}</code><button class="small-button" data-action="copy" data-copy="${escapeHtml(intent.reference)}">Copy</button></div>${intent.solanaPayUrl ? `<button class="secondary-button full-width" data-action="copy" data-copy="${escapeHtml(intent.solanaPayUrl)}">${state.copyNotice || "Copy Solana payment request"}</button>` : ""}</div>`;
  const qr = !isBank && intent.qrDataUrl ? `<div class="payment-qr"><img src="${escapeHtml(intent.qrDataUrl)}" width="160" height="160" alt="Solana Pay QR code for ${escapeHtml(intent.displayAmount)}" /><small>Open with a Solana wallet</small></div>` : "";
  const simulationAction = isDemo && intent.status !== "confirmed" ? `<button class="primary-button full-width" data-action="simulate-payment" ${state.paymentStatusLoading ? "disabled" : ""}>${state.paymentStatusLoading ? '<span class="spinner"></span> Confirming demo payment…' : "Simulate customer payment"}</button>` : "";
  const walletAction = !isDemo && !isBank && intent.status !== "confirmed" ? `<section class="wallet-payment" aria-label="Pay with wallet"><div class="wallet-payment-head"><div><span class="mini-label">Option 1</span><strong>Pay with Wallet</strong><small>Connect Phantom or open a compatible wallet. The request uses this exact amount, recipient, reference and ${escapeHtml(networkLabel)} network.</small></div><span class="wallet-mark">W</span></div><div class="wallet-network-note"><span class="network-dot"></span><span>Wallet network: <strong>${escapeHtml(networkLabel)}</strong>. NairaBridge will not switch networks for you.</span></div><label class="wallet-network-check"><input type="checkbox" data-action="wallet-network-confirm" ${state.walletNetworkConfirmed ? "checked" : ""} ${state.walletPaymentLoading || state.walletPaymentPending ? "disabled" : ""} /><span>I confirm my wallet is set to ${escapeHtml(networkLabel)}.</span></label><button class="primary-button full-width" data-action="wallet-pay" ${!state.walletNetworkConfirmed || state.walletPaymentLoading || state.walletPaymentPending ? "disabled" : ""}>${state.walletPaymentLoading ? (state.walletNotice.startsWith("Transaction submitted") ? '<span class="spinner"></span> Confirming payment…' : state.walletNotice.startsWith("Waiting for wallet") ? '<span class="spinner"></span> Waiting for approval…' : '<span class="spinner"></span> Preparing wallet…') : "Pay with Wallet"}</button>${state.walletError ? `<div class="form-error" role="alert">${escapeHtml(state.walletError)}</div>` : ""}${state.walletNotice ? `<div class="inline-note ${state.walletNotice === "Payment cancelled." ? "warning" : "good"}" role="status">${escapeHtml(state.walletNotice)}</div>` : ""}</section>` : "";
  const transferHeading = !isDemo && !isBank ? `<div class="transfer-payment-heading"><span class="mini-label">Option 2</span><strong>Pay by Crypto Transfer</strong><small>Use the QR code, copy the Solana Pay request, or send the exact amount to the receiving address.</small></div>` : "";
  return `<div class="payment-request" aria-live="polite">
    <div class="payment-request-head"><div><span class="mini-label">${isBank ? "Demo payment request" : "Solana payment request"}</span><h3>${isDemo ? "Complete the customer payment." : "Scan or copy the payment details."}</h3></div>${badge(paymentStatusLabel(intent.status), statusTone)}</div>
    ${isDemo ? `<div class="demo-disclosure">${icon("pulse")} Simulated payment · no blockchain transaction will be submitted.</div>` : ""}
    ${walletAction}
    <section class="transfer-payment">${transferHeading}<div class="payment-request-grid">${qr}${details}</div></section>
    <div class="payment-verification ${statusTone}"><span class="result-icon">${intent.status === "confirmed" ? icon("check") : icon("pulse")}</span><div><strong>${escapeHtml(intent.message || "Waiting for payment.")}</strong><small>${intent.receivedAmount ? `Detected ${escapeHtml(intent.receivedAmount)}.` : isDemo ? "Use the demo button to complete this payment." : "Payment safety checks continue in the background, even if you close this checkout."} ${signature}</small></div></div>
    ${intent.status === "confirmed" ? renderReceipt(intent) : isDemo ? simulationAction : `<div class="signature-fallback"><span class="mini-label">Manual check</span><form id="signature-form"><label for="transactionSignature">If your wallet did not include the reference, paste the transaction signature<input id="transactionSignature" name="signature" placeholder="Solana transaction signature" autocomplete="off" /><button class="secondary-button" type="submit">Verify signature</button></label></form></div><button class="primary-button full-width" data-action="check-payment" ${state.paymentStatusLoading ? "disabled" : ""}>${state.paymentStatusLoading ? '<span class="spinner"></span> Checking…' : "Check for payment"}</button>`}
    ${intent.status === "confirmed" ? "" : `<p class="payment-request-note">${isDemo ? "Demo payment — no real funds are transferred." : `Automatic read-only checks continue after you close this page. ${intent.expiresAt ? `Quote expires in ${remainingSeconds(intent.expiresAt)} seconds.` : ""}`}</p>`}
  </div>`;
}

function renderReceipt(intent) {
  const invoice = state.invoiceMeta || {};
  return `<div class="receipt-panel receipt-panel-detailed" role="status"><div class="receipt-panel-mark">${icon("check")}</div><div><span class="mini-label">Payment receipt</span><h3>Payment successful!</h3><div class="receipt-grid"><span>Merchant</span><strong>${escapeHtml(invoice.merchantName || state.quote?.merchant?.name || "Merchant")}</strong><span>Invoice value</span><strong>${formatNaira(invoice.amountNgn || state.quote?.amountNgn)}</strong><span>Paid with</span><strong>${escapeHtml(intent.displayAmount)} · ${escapeHtml(intent.network === "devnet" ? "Solana devnet" : intent.asset === "NGN" ? "Demo bank transfer" : "Solana")}</strong><span>Invoice reference</span><strong>${escapeHtml(intent.invoiceNumber)}</strong><span>Status</span><strong class="receipt-paid">Paid</strong></div>${intent.simulated ? '<div class="demo-disclosure">Demo receipt — no real funds were transferred.</div><button class="secondary-button full-width" data-action="demo-hub">Back to demo selection</button>' : ""}${state.shopMode ? '<button class="secondary-button full-width" data-action="shop-success">View order confirmation</button>' : ""}</div></div>`;
}

function renderPaymentMethod(method, selectedId) {
  const disabled = !method.available;
  return `<button class="payment-option ${method.id === selectedId ? "selected" : ""} ${disabled ? "disabled" : ""}" data-action="choose-method" data-method="${method.id}" role="radio" aria-checked="${method.id === selectedId}" ${disabled ? "disabled" : ""}><span class="radio-mark"></span>${tokenIcon(method.asset)}<span class="payment-label"><strong>${escapeHtml(method.label)}</strong><small>${disabled ? "Unavailable for this quote" : method.type === "bank" ? "Simulated option" : `${escapeHtml(method.note || "Quote protected")} · ${method.quoteValiditySeconds}s`}</small></span><span class="payment-amount">${method.available ? escapeHtml(method.displayAmount) : "Unavailable"}</span></button>`;
}

function remainingSeconds(expiresAt) {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000));
}

function render() {
  if (state.view === "auth") app.innerHTML = renderAuth();
  else if (state.view === "demo-hub") app.innerHTML = renderDemoHub();
  else if (state.view === "shop") app.innerHTML = renderShop();
  else if (state.view === "invoice") app.innerHTML = renderInvoice();
  else if (state.view === "invoice-created") app.innerHTML = renderInvoiceCreated();
  else if (state.view === "invoices") app.innerHTML = renderInvoices();
  else if (state.view === "inbox") app.innerHTML = renderInbox();
  else if (state.view === "checkout" && state.quote) app.innerHTML = renderCheckout();
  else app.innerHTML = renderHome();
  syncCheckoutEffects();
}

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(response.status >= 500 ? "The request could not be completed." : (body.error || "Something went wrong."));
    error.code = body.code;
    error.retryable = Boolean(body.retryable) || response.status >= 500;
    error.safeMessage = response.status >= 500 ? "The request could not be completed." : String(body.error || "Something went wrong.");
    error.status = response.status;
    throw error;
  }
  return body;
}

async function loadAuthStatus() {
  try {
    const result = await api("/api/auth/status");
    state.authConfigured = Boolean(result.configured);
    state.authenticated = Boolean(result.authenticated);
  } catch {
    state.authConfigured = false;
  } finally {
    state.authLoading = false;
    const routePath = window.location.pathname.replace(/\/+$/, "") || "/";
    if (state.authenticated && state.view === "auth" && ["/invoices", "/invoices/new"].includes(routePath)) routeFromLocation();
    else if (state.view === "auth") render();
  }
}

function requestMerchant(action) {
  state.pendingMerchantAction = action;
  if (state.authenticated) {
    if (action === "invoices") loadInvoices();
    else { state.view = "invoice"; state.quoteError = ""; render(); setTimeout(() => $("#businessName")?.focus(), 50); }
    return;
  }
  state.view = "auth";
  state.authError = "";
  render();
}

async function login(form) {
  state.authLoading = true;
  state.authError = "";
  render();
  try {
    await api("/api/auth/login", { method: "POST", body: JSON.stringify({ password: new FormData(form).get("password") }) });
    state.authenticated = true;
    state.authLoading = false;
    const action = state.pendingMerchantAction;
    state.pendingMerchantAction = "";
    if (action === "invoices") await loadInvoices();
    else { state.view = "invoice"; render(); setTimeout(() => $("#businessName")?.focus(), 50); }
  } catch (error) {
    state.authError = friendlyError(error, "We couldn't sign you in. Please try again.");
    state.authLoading = false;
    render();
  }
}

async function logout() {
  await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  state.authenticated = false;
  state.view = "home";
  render();
}

async function startShopCheckout() {
  if (state.paymentLoading) return;
  const product = selectedShopProduct();
  state.shopCheckoutAttemptId ||= requestId("shop");
  state.paymentLoading = true;
  state.paymentError = "";
  state.shopMode = true;
  state.shopOrder = product;
  render();
  try {
    const result = await api("/api/demo/shop-quote", { method: "POST", headers: { "Idempotency-Key": state.shopCheckoutAttemptId }, body: JSON.stringify({ amountNgn: product.price, description: product.name, customerName: "Demo Shopper", checkoutAttemptId: state.shopCheckoutAttemptId }) });
    state.quote = result.quote;
    state.invoiceMeta = result.invoice;
    state.selectedMethod = result.quote.methods.find((method) => method.available && method.type === "crypto")?.id || "bank";
    state.paymentIntent = null;
    resetWalletPaymentState();
    state.paymentResult = null;
    state.quoteExpired = false;
    state.customerMode = true;
    state.shareToken = "";
    state.view = "checkout";
    state.shopCheckoutAttemptId = "";
  } catch (error) {
    state.paymentError = friendlyError(error, "We couldn't prepare your checkout. Please try again.");
    state.view = "shop";
  } finally {
    state.paymentLoading = false;
    render();
  }
}

async function startScenarioCheckout(scenario) {
  if (state.paymentLoading) return;
  state.demoScenario = scenario;
  state.demoCheckoutAttemptId ||= requestId("scenario");
  state.paymentLoading = true;
  state.paymentError = "";
  state.demoError = "";
  render();
  try {
    const result = await api("/api/demo/scenario-quote", { method: "POST", headers: { "Idempotency-Key": state.demoCheckoutAttemptId }, body: JSON.stringify({ scenario, checkoutAttemptId: state.demoCheckoutAttemptId }) });
    state.quote = result.quote;
    state.invoiceMeta = result.invoice;
    const preferred = scenario === "normal" ? "sol" : result.quote.assessment?.settlementPreference?.toLowerCase();
    const preferredMethod = result.quote.methods.find((method) => method.id === preferred && method.available && method.type === "crypto");
    state.selectedMethod = preferredMethod?.id || result.quote.methods.find((method) => method.available && method.type === "crypto")?.id || "bank";
    state.paymentIntent = null;
    state.paymentAttemptId = "";
    resetWalletPaymentState();
    state.paymentResult = null;
    state.quoteExpired = false;
    state.customerMode = true;
    state.shopMode = false;
    state.shareToken = "";
    state.view = "checkout";
    state.demoCheckoutAttemptId = "";
  } catch (error) {
    state.demoError = friendlyError(error, "We couldn't prepare this sample checkout. Please try again.");
    state.view = "home";
  } finally {
    state.paymentLoading = false;
    render();
  }
}

async function refreshQuote() {
  if (state.paymentLoading) return;
  if (state.shopMode) return startShopCheckout();
  if (!state.shareToken) return;
  state.paymentLoading = true;
  state.paymentError = "";
  try {
    const result = await api(`/api/invoices/share/${encodeURIComponent(state.shareToken)}/refresh`, { method: "POST" });
    state.quote = result.quote;
    state.invoiceMeta = result.invoice;
    state.paymentIntent = null;
    state.paymentAttemptId = "";
    resetWalletPaymentState();
    state.quoteExpired = false;
    state.selectedMethod = result.quote.methods.find((method) => method.available && method.type === "crypto")?.id || result.quote.methods.find((method) => method.available)?.id || "bank";
  } catch (error) {
    state.paymentError = friendlyError(error, "We couldn't refresh this quote. Please try again.");
  } finally {
    state.paymentLoading = false;
    render();
  }
}

function stopQuoteTimer() {
  if (state.quoteTimerId) clearInterval(state.quoteTimerId);
  state.quoteTimerId = null;
  state.quoteTimerExpiresAt = "";
}

function activeExpiration() {
  if (!state.quote) return "";
  const selected = state.quote.methods?.find((method) => method.id === state.selectedMethod);
  return state.paymentIntent?.expiresAt || selected?.expiresAt || state.quote.expiresAt || "";
}

function updateQuoteClock() {
  const expiration = activeExpiration();
  const clock = $("#quote-clock");
  const rateClock = $("#rate-lock-clock");
  if (!expiration || (!clock && !rateClock)) return;
  const expired = Date.parse(expiration) <= Date.now();
  if (clock) {
    clock.textContent = expired ? "Quote expired" : `Valid for ${remainingSeconds(expiration)}s`;
    clock.classList.toggle("expired", expired);
  }
  if (rateClock) rateClock.textContent = formatRateLock(expiration);
  if (expired && !state.quoteExpired && !state.paymentIntent) {
    state.quoteExpired = true;
    render();
  } else if (!expired && state.quoteExpired) {
    state.quoteExpired = false;
  }
}

function startQuoteTimer() {
  const expiration = activeExpiration();
  if (!expiration) return stopQuoteTimer();
  if (state.quoteTimerId && state.quoteTimerExpiresAt === expiration) return updateQuoteClock();
  stopQuoteTimer();
  state.quoteTimerExpiresAt = expiration;
  state.quoteTimerId = setInterval(updateQuoteClock, 1000);
  updateQuoteClock();
}

function stopPaymentPolling() {
  if (state.paymentPollId) clearInterval(state.paymentPollId);
  state.paymentPollId = null;
  state.paymentPollInFlight = false;
}

function terminalPayment(status) {
  return ["confirmed", "underpaid", "late", "duplicate", "ambiguous"].includes(status);
}

function walletPaymentStatusMessage(intent) {
  if (intent?.status === "confirmed") return "Payment confirmed successfully.";
  if (intent?.status === "underpaid") return `Payment failed: ${intent.message || "The amount received was below the quoted amount."}`;
  if (intent?.status === "late") return `Payment failed: ${intent.message || "The payment arrived after the quote expired."}`;
  if (intent?.status === "duplicate") return `Payment failed: ${intent.message || "This transaction was already used for another payment."}`;
  if (intent?.status === "ambiguous") return `Payment failed: ${intent.message || "The payment could not be matched safely to this invoice."}`;
  return "Transaction submitted. Confirming payment…";
}

function applyWalletPaymentStatus(intent) {
  if (!intent) return;
  if (intent.status === "confirmed") {
    state.walletPaymentPending = false;
    state.walletError = "";
    state.walletNotice = walletPaymentStatusMessage(intent);
  } else if (terminalPayment(intent.status)) {
    state.walletPaymentPending = false;
    state.walletNotice = "";
    state.walletError = walletPaymentStatusMessage(intent);
  } else if (state.walletPaymentPending || state.walletPaymentLoading) {
    state.walletNotice = walletPaymentStatusMessage(intent);
  }
}

async function pollPaymentStatus(force = false) {
  const intent = state.paymentIntent;
  if (!intent || intent.simulated || intent.asset === "NGN" || terminalPayment(intent.status) || state.paymentPollInFlight) return;
  if (!force && Date.now() - state.lastPaymentPollAt < 8000) return;
  state.paymentPollInFlight = true;
  state.lastPaymentPollAt = Date.now();
  try {
    const result = await api(`/api/payment-intent/${encodeURIComponent(intent.id)}/status`);
    state.paymentIntent = result.paymentIntent;
    if (result.invoice) state.invoiceMeta = result.invoice;
    applyWalletPaymentStatus(result.paymentIntent);
    render();
  } catch {
    // Keep the existing status visible; the manual check remains available.
  } finally {
    state.paymentPollInFlight = false;
  }
}

function syncCheckoutEffects() {
  if (state.view !== "checkout" || !state.quote) {
    stopQuoteTimer();
    stopPaymentPolling();
    return;
  }
  startQuoteTimer();
  const intent = state.paymentIntent;
  if (intent && !intent.simulated && intent.asset !== "NGN" && !terminalPayment(intent.status)) {
    if (!state.paymentPollId) state.paymentPollId = setInterval(() => pollPaymentStatus(false), 10000);
  } else {
    stopPaymentPolling();
  }
}

async function loadDemo(scenario = state.demoScenario) {
  state.demoScenario = scenario;
  state.demoLoading = true;
  state.demoError = "";
  render();
  try {
    state.demoData = await api(`/api/demo?scenario=${encodeURIComponent(scenario)}`);
  } catch (error) {
    state.demoData = null;
    state.demoError = friendlyError(error, "We couldn't load the market check. Please try again.");
  } finally {
    state.demoLoading = false;
    render();
  }
}

async function createQuote(form) {
  if (state.invoiceLoading) return;
  state.invoice = Object.fromEntries(new FormData(form).entries());
  state.invoiceAttemptId ||= requestId("invoice");
  state.invoiceLoading = true;
  state.quoteError = "";
  render();
  try {
    state.quote = await api("/api/quote", { method: "POST", headers: { "Idempotency-Key": state.invoiceAttemptId }, body: JSON.stringify({ ...state.invoice, checkoutAttemptId: state.invoiceAttemptId }) });
    const firstAvailable = state.quote.methods.find((method) => method.available && method.type === "crypto") || state.quote.methods.find((method) => method.available);
    state.selectedMethod = firstAvailable?.id || "bank";
    state.invoiceMeta = state.quote.invoice;
    state.sendNotice = "";
    state.sendNoticeTone = "";
    state.sendResendConfirm = false;
    state.customerMode = false;
    state.view = "invoice-created";
    state.invoiceAttemptId = "";
  } catch (error) {
    if (error.code === "AUTH_REQUIRED") { state.authenticated = false; state.pendingMerchantAction = "create"; state.view = "auth"; state.authError = "Your merchant session expired. Sign in again."; }
    else state.quoteError = friendlyError(error, "We couldn't prepare your invoice quote. Please try again.");
  } finally {
    state.invoiceLoading = false;
    render();
  }
}

async function loadInvoices() {
  state.view = "invoices";
  state.listLoading = true;
  render();
  try {
    const result = await api("/api/invoices");
    state.invoices = result.invoices || [];
  } catch (error) {
    if (error.code === "AUTH_REQUIRED") { state.authenticated = false; state.pendingMerchantAction = "invoices"; state.view = "auth"; state.authError = "Your merchant session expired. Sign in again."; }
    else state.quoteError = friendlyError(error, "We couldn't load your invoices. Please try again.");
  } finally {
    state.listLoading = false;
    render();
  }
}

async function loadInbox() {
  state.view = "inbox";
  state.listLoading = true;
  render();
  try {
    state.inbox = await api("/api/demo/inbox");
    if (!state.inboxOpenId && state.inbox?.invoices?.[0]) state.inboxOpenId = state.inbox.invoices[0].id;
  } catch (error) {
    state.quoteError = friendlyError(error, "We couldn't load the demo inbox. Please try again.");
  } finally {
    state.listLoading = false;
    render();
  }
}

async function openSharedInvoice(token, { syncLocation = true } = {}) {
  if (syncLocation) {
    const nextPath = `/?invoice=${encodeURIComponent(token)}`;
    const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentPath !== nextPath) window.history.pushState({}, "", nextPath);
  }
  state.paymentError = "";
  state.paymentIntent = null;
  state.paymentAttemptId = "";
  resetWalletPaymentState();
  state.customerMode = true;
  state.shopMode = false;
  state.shareToken = token;
  state.quoteExpired = false;
  try {
    const result = await api(`/api/invoices/share/${encodeURIComponent(token)}`);
    state.invoiceMeta = result.invoice;
    state.quote = result.quote;
    const firstAvailable = state.quote.methods.find((method) => method.available && method.type === "crypto") || state.quote.methods.find((method) => method.available);
    state.selectedMethod = firstAvailable?.id || "bank";
    state.view = "checkout";
  } catch (error) {
    state.quoteError = friendlyError(error, "We couldn't open this invoice. Please try again.");
    state.view = "home";
  }
  render();
}

async function sendInvoice({ resend = false } = {}) {
  if (!state.invoiceMeta || state.sendLoading) return;
  state.sendLoading = true;
  state.sendNotice = "";
  state.sendNoticeTone = "";
  state.sendResendConfirm = false;
  render();
  try {
    const result = await api(`/api/invoices/${encodeURIComponent(state.invoiceMeta.id)}/send`, { method: "POST", body: JSON.stringify(resend ? { resend: true } : {}) });
    state.invoiceMeta = result.invoice;
    if (result.email?.accepted) {
      state.sendNotice = `Resend accepted the invoice email for ${state.invoiceMeta.customerEmail}. Inbox delivery is not confirmed.`;
      state.sendNoticeTone = "good";
    } else {
      state.sendNotice = result.email?.reason || "The email was not accepted. The payment link remains available; try again when ready.";
      state.sendNoticeTone = "warning";
    }
  } catch (error) {
    if (error.code === "AUTH_REQUIRED") { state.authenticated = false; state.pendingMerchantAction = "create"; state.view = "auth"; state.authError = "Your merchant session expired. Sign in again."; }
    else {
      state.sendNotice = friendlyError(error, "We couldn't send the invoice. The shareable link is still available; try again when ready.");
      state.sendNoticeTone = "warning";
    }
  } finally {
    state.sendLoading = false;
    render();
  }
}

function requestInvoiceResend() {
  if (!state.invoiceMeta || state.sendLoading) return;
  state.sendResendConfirm = true;
  state.sendNotice = "";
  state.sendNoticeTone = "";
  render();
}

async function pay() {
  if (!state.quote || state.paymentLoading || state.paymentIntent) return;
  if (Date.parse(activeExpiration()) <= Date.now()) { state.quoteExpired = true; state.paymentError = "This payment quote has expired. Refresh the quote to continue."; render(); return; }
  state.paymentLoading = true;
  state.paymentAttemptId ||= requestId("payment");
  state.paymentResult = null;
  state.paymentError = "";
  state.paymentIntent = null;
  resetWalletPaymentState();
  render();
  try {
    const result = await api("/api/payment-intent", { method: "POST", headers: { "Idempotency-Key": state.paymentAttemptId }, body: JSON.stringify({ quoteId: state.quote.quoteId, method: state.selectedMethod, idempotencyKey: state.paymentAttemptId }) });
    if (result.paymentIntent) state.paymentIntent = result.paymentIntent;
    else state.paymentResult = result;
  } catch (error) {
    state.paymentError = friendlyError(error, "We couldn't prepare your checkout. Please try again.");
  } finally {
    state.paymentLoading = false;
    render();
  }
}

function openWalletRequest(intent) {
  if (!intent?.solanaPayUrl) throw new Error("This payment does not have a compatible wallet request.");
  const opened = window.open(intent.solanaPayUrl, "_blank", "noopener,noreferrer");
  if (!opened) window.location.href = intent.solanaPayUrl;
}

async function payWithWallet() {
  const intent = state.paymentIntent;
  if (!intent || intent.simulated || intent.asset === "NGN" || state.walletPaymentLoading || state.walletPaymentPending) return;
  if (!intent.solanaPayUrl || !["devnet", "mainnet-beta"].includes(intent.network)) {
    state.walletError = "This payment does not have a supported Solana wallet request.";
    render();
    return;
  }

  state.walletPaymentLoading = true;
  state.walletPaymentPending = true;
  state.walletError = "";
  state.walletNotice = "";
  render();
  try {
    const provider = solanaWalletProvider();
    if (!provider) {
      openWalletRequest(intent);
      state.walletNotice = `No Phantom browser provider was detected. The ${solanaNetworkLabel(intent.network)} payment request was opened for a compatible wallet.`;
      state.walletPaymentPending = false;
      return;
    }

    const reportedNetwork = walletReportedNetwork(provider);
    if (reportedNetwork && reportedNetwork !== intent.network) {
      throw new Error(`Your wallet is on ${solanaNetworkLabel(reportedNetwork)}. Switch it to ${solanaNetworkLabel(intent.network)} before approving.`);
    }
    state.walletNotice = "Waiting for wallet approval…";
    render();
    await provider.connect();
    const publicKeyValue = provider.publicKey?.toBase58?.() || String(provider.publicKey || "");
    if (!publicKeyValue) throw new Error("The wallet did not share a public address.");
    const connectedNetwork = walletReportedNetwork(provider);
    if (connectedNetwork && connectedNetwork !== intent.network) {
      throw new Error(`Your wallet is on ${solanaNetworkLabel(connectedNetwork)}. Switch it to ${solanaNetworkLabel(intent.network)} before approving.`);
    }

    if (intent.asset !== "SOL") {
      openWalletRequest(intent);
      state.walletNotice = `Wallet request opened for the exact ${intent.asset} amount. Approve it on ${solanaNetworkLabel(intent.network)}.`;
      state.walletPaymentPending = false;
      return;
    }

    const { Connection, PublicKey, SystemProgram, Transaction } = await loadSolanaWeb3();
    const connection = new Connection(solanaRpcEndpoint(intent.network), "confirmed");
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const payer = new PublicKey(publicKeyValue);
    const recipient = new PublicKey(intent.recipient);
    const reference = new PublicKey(intent.reference);
    const transfer = SystemProgram.transfer({
      fromPubkey: payer,
      toPubkey: recipient,
      lamports: decimalToAtomic(intent.amount, intent.decimals),
    });
    transfer.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
    const transaction = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(transfer);
    state.walletNotice = "Waiting for wallet approval…";
    render();
    const result = await provider.signAndSendTransaction(transaction, { preflightCommitment: "confirmed" });
    const signature = typeof result?.signature === "string" ? result.signature : result?.signature?.toString?.();
    if (!signature) throw new Error("The wallet did not return a transaction signature.");

    state.walletNotice = "Transaction submitted. Confirming payment…";
    render();
    const verification = await api(`/api/payment-intent/${encodeURIComponent(intent.id)}/verify-signature`, { method: "POST", body: JSON.stringify({ signature }) });
    state.paymentIntent = verification.paymentIntent;
    if (verification.invoice) state.invoiceMeta = verification.invoice;
    applyWalletPaymentStatus(verification.paymentIntent);
  } catch (error) {
    const message = String(error?.message || "");
    const cancelled = message.toLowerCase().includes("rejected") || message.toLowerCase().includes("cancelled") || message.toLowerCase().includes("canceled") || error?.code === 4001;
    state.walletPaymentPending = false;
    state.walletNotice = cancelled ? "Payment cancelled." : "";
    state.walletError = cancelled ? "" : `Payment failed: ${message || "We couldn't complete the wallet payment. Use the QR code or transfer details below."}`;
  } finally {
    state.walletPaymentLoading = false;
    render();
  }
}

async function checkPayment() {
  if (!state.paymentIntent || state.paymentStatusLoading) return;
  state.paymentStatusLoading = true;
  state.paymentError = "";
  render();
  try {
    const result = await api(`/api/payment-intent/${encodeURIComponent(state.paymentIntent.id)}/status`);
    state.paymentIntent = result.paymentIntent;
    if (result.invoice) state.invoiceMeta = result.invoice;
    applyWalletPaymentStatus(result.paymentIntent);
  } catch (error) {
    state.paymentError = friendlyError(error, "We couldn't check the payment yet. Please try again.");
  } finally {
    state.paymentStatusLoading = false;
    render();
  }
}

async function verifySignature(form) {
  if (!state.paymentIntent || state.paymentStatusLoading) return;
  const signature = new FormData(form).get("signature");
  state.paymentStatusLoading = true;
  state.paymentError = "";
  render();
  try {
    const result = await api(`/api/payment-intent/${encodeURIComponent(state.paymentIntent.id)}/verify-signature`, { method: "POST", body: JSON.stringify({ signature }) });
    state.paymentIntent = result.paymentIntent;
    if (result.invoice) state.invoiceMeta = result.invoice;
    applyWalletPaymentStatus(result.paymentIntent);
  } catch (error) {
    state.paymentError = friendlyError(error, "We couldn't verify that transaction. Please try again.");
  } finally {
    state.paymentStatusLoading = false;
    render();
  }
}

async function simulatePayment() {
  if (!state.paymentIntent || state.paymentStatusLoading) return;
  state.paymentStatusLoading = true;
  state.paymentError = "";
  render();
  try {
    const result = await api(`/api/payment-intent/${encodeURIComponent(state.paymentIntent.id)}/simulate`, { method: "POST" });
    state.paymentIntent = result.paymentIntent;
    state.invoiceMeta = result.invoice || state.invoiceMeta;
  } catch (error) {
    state.paymentError = friendlyError(error, "We couldn't complete the demo payment. Please try again.");
  } finally {
    state.paymentStatusLoading = false;
    render();
  }
}

async function copyValue(value) {
  try {
    await navigator.clipboard.writeText(value);
    state.copyNotice = "Copied";
  } catch {
    state.copyNotice = "Copy unavailable — select the value";
  }
  render();
  setTimeout(() => { state.copyNotice = ""; render(); }, 1600);
}

function goHome({ scroll = true } = {}) {
  state.view = "home";
  state.quote = null;
  state.paymentResult = null;
  state.paymentIntent = null;
  state.paymentError = "";
  state.invoiceMeta = null;
  state.customerMode = false;
  state.shopMode = false;
  state.shopOrder = null;
  state.shopCheckoutAttemptId = "";
  state.demoCheckoutAttemptId = "";
  state.invoiceAttemptId = "";
  state.paymentAttemptId = "";
  state.shareToken = "";
  state.quoteExpired = false;
  render();
  if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
}

function openDemoHub(tab = state.demoHubTab, { scroll = true, renderView = true } = {}) {
  state.demoHubTab = demoHubCopy[tab] ? tab : "invoice";
  state.view = "demo-hub";
  state.quote = null;
  state.paymentResult = null;
  state.paymentIntent = null;
  state.paymentError = "";
  state.invoiceMeta = null;
  state.customerMode = false;
  state.shopMode = false;
  state.shopOrder = null;
  state.shopCheckoutAttemptId = "";
  state.demoCheckoutAttemptId = "";
  state.invoiceAttemptId = "";
  state.paymentAttemptId = "";
  state.shareToken = "";
  state.quoteExpired = false;
  if (renderView) render();
  if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
}

function openShopDemo({ scroll = true } = {}) {
  openDemoHub("shop", { scroll: false, renderView: false });
  state.view = "shop";
  state.paymentError = "";
  render();
  if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
}

function navigateTo(path, { replace = false } = {}) {
  const next = new URL(path, window.location.origin);
  const nextPath = `${next.pathname}${next.search}${next.hash}`;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextPath !== currentPath) window.history[replace ? "replaceState" : "pushState"]({}, "", nextPath);
  routeFromLocation();
}

function scrollToSection(id) {
  setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 40);
}

function routeFromLocation() {
  const url = new URL(window.location.href);
  const sharedToken = url.searchParams.get("invoice");
  if (sharedToken) return openSharedInvoice(sharedToken, { syncLocation: false });

  if (url.searchParams.get("shop") === "demo") {
    openShopDemo({ scroll: false });
    if (!state.demoData && !state.demoLoading) loadDemo("normal");
    return;
  }

  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/demo" || path === "/demo/invoice") return openDemoHub("invoice");
  if (path === "/demo/shop") return openShopDemo();
  if (path === "/demo/protection") return openDemoHub("protection");
  if (path === "/invoices/new") return requestMerchant("create");
  if (path === "/merchant/login") {
    state.pendingMerchantAction = "";
    state.view = "auth";
    state.authError = "";
    render();
    return;
  }
  if (path === "/invoices") return requestMerchant("invoices");

  goHome({ scroll: false });
  if (url.hash === "#how-it-works") scrollToSection("how");
  else if (url.hash === "#demo") scrollToSection("demo");
  if (!state.demoData && !state.demoLoading) loadDemo("normal");
}

document.addEventListener("submit", (event) => {
  if (event.target.id === "invoice-form") {
    event.preventDefault();
    createQuote(event.target);
  }
  if (event.target.id === "signature-form") {
    event.preventDefault();
    verifySignature(event.target);
  }
  if (event.target.id === "auth-form") {
    event.preventDefault();
    login(event.target);
  }
});

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target || target.disabled) return;
  const action = target.dataset.action;
  if (action === "home") navigateTo("/");
  if (action === "create-invoice") navigateTo("/invoices/new");
  if (action === "merchant-login") navigateTo("/merchant/login");
  if (action === "back-invoice") {
    if (state.quote?.scenario) { navigateTo("/demo/protection"); return; }
    if (state.shopMode) { navigateTo("/demo/shop"); return; }
    if (state.customerMode) { navigateTo("/"); return; }
    state.view = state.invoiceMeta ? "invoice-created" : "invoice";
    state.invoice = state.quote?.merchant ? { businessName: state.quote.merchant.name, customerName: state.quote.merchant.customer, customerEmail: state.invoiceMeta?.customerEmail || "", description: state.quote.merchant.description, amountNgn: state.quote.amountNgn } : state.invoice;
    navigateTo("/invoices/new");
  }
  if (action === "demo-hub") {
    const tab = target.dataset.tab;
    navigateTo(tab === "shop" ? "/demo/shop" : tab === "protection" ? "/demo/protection" : "/demo");
  }
  if (action === "how") navigateTo("/#how-it-works");
  if (action === "demo" || action === "demo-scenarios") navigateTo("/#demo");
  if (action === "demo-hub-tab") {
    const tab = target.dataset.tab || "invoice";
    navigateTo(tab === "shop" ? "/demo/shop" : tab === "protection" ? "/demo/protection" : "/demo/invoice");
  }
  if (action === "invoices") navigateTo("/invoices");
  if (action === "inbox") { navigateTo("/demo/invoice"); loadInbox(); }
  if (action === "refresh-inbox") loadInbox();
  if (action === "open-email") { state.inboxOpenId = target.dataset.id; state.inboxRead.add(target.dataset.id); render(); }
  if (action === "shop") navigateTo("/demo/shop");
  if (action === "scenario-checkout") startScenarioCheckout(target.dataset.scenario);
  if (action === "select-product") { state.shopSelection = target.dataset.product; state.shopCheckoutAttemptId = ""; state.paymentError = ""; render(); }
  if (action === "shop-pay") startShopCheckout();
  if (action === "shop-success") navigateTo("/demo/shop");
  if (action === "refresh-quote") refreshQuote();
  if (action === "logout") logout();
  if (action === "send-invoice") sendInvoice();
  if (action === "resend-invoice") requestInvoiceResend();
  if (action === "confirm-resend") sendInvoice({ resend: true });
  if (action === "cancel-resend") { state.sendResendConfirm = false; render(); }
  if (action === "toggle-password") {
    const input = $("#adminPassword");
    if (input) {
      const visible = input.type === "text";
      input.type = visible ? "password" : "text";
      target.textContent = visible ? "Show" : "Hide";
      target.setAttribute("aria-label", visible ? "Show password" : "Hide password");
      target.setAttribute("aria-pressed", String(!visible));
    }
  }
  if (action === "open-shared") openSharedInvoice(target.dataset.token);
  if (action === "load-demo" || action === "retry-demo") loadDemo(state.demoScenario);
  if (action === "demo-tab") loadDemo(target.dataset.scenario);
  if (action === "sample-checkout") navigateTo("/demo/shop");
  if (action === "choose-method") { state.selectedMethod = target.dataset.method; state.paymentResult = null; state.paymentIntent = null; state.paymentAttemptId = ""; state.paymentError = ""; resetWalletPaymentState(); state.copyNotice = ""; state.quoteExpired = false; render(); }
  if (action === "wallet-network-confirm") { state.walletNetworkConfirmed = target.checked; state.walletError = ""; render(); }
  if (action === "pay") pay();
  if (action === "wallet-pay") payWithWallet();
  if (action === "check-payment") checkPayment();
  if (action === "simulate-payment") simulatePayment();
  if (action === "copy") copyValue(target.dataset.copy || "");
});

window.addEventListener("popstate", routeFromLocation);
window.addEventListener("hashchange", routeFromLocation);
routeFromLocation();
loadAuthStatus();
document.addEventListener("visibilitychange", () => { if (!document.hidden) { updateQuoteClock(); pollPaymentStatus(true); } });
