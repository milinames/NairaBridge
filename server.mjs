import http from "node:http";
import { readFile, stat, access } from "node:fs/promises";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { SQLiteStore } from "./storage.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const ENV_FILE = join(ROOT, ".env");
const MODEL_FILE = join(ROOT, "ai-models.local.yaml");
const PORT = Number(process.env.PORT || 4173);

function loadEnvFile(path) {
  const result = {};
  return readFile(path, "utf8")
    .then((content) => {
      for (const line of content.split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (!match || match[1].startsWith("#")) continue;
        let value = match[2].trim();
        if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        result[match[1]] = value;
      }
      return result;
    })
    .catch(() => result);
}

function cleanValue(value = "") {
  const trimmed = String(value).trim().replace(/,$/, "");
  if ((trimmed.startsWith("\"") && trimmed.endsWith("\"")) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseLocalModels(raw) {
  const models = [];
  let current = null;
  const fieldPattern = /^\s*(name|provider|model|baseUrl|base_url|capabilities)\s*:\s*(.*?)\s*$/i;

  for (const line of raw.split(/\r?\n/)) {
    const entry = line.match(/^\s*-\s*name\s*:\s*(.*?)\s*$/i);
    if (entry) {
      if (current) models.push(current);
      current = { name: cleanValue(entry[1]) };
      continue;
    }
    if (!current) continue;
    const field = line.match(fieldPattern);
    if (!field) continue;
    const rawKey = field[1].toLowerCase();
    const key = { apikey: "apiKey", api_key: "apiKey", baseurl: "baseUrl", base_url: "baseUrl" }[rawKey] || rawKey;
    const value = cleanValue(field[2]);
    if (key === "capabilities") current.capabilities = value;
    else current[key] = value;
  }
  if (current) models.push(current);

  if (models.length > 0) return models;

  // Small fallback for JSON-like or mixed snippets. It never prints or persists values.
  const blocks = raw.match(/\{[^{}]*\}/g) || [];
  for (const block of blocks) {
    const get = (key) => {
      const match = block.match(new RegExp(`["']?${key}["']?\\s*[:=]\\s*["']?([^,"'}\\s]+)`, "i"));
      return match ? cleanValue(match[1]) : "";
    };
    const model = get("model");
    if (model) models.push({ name: get("name") || model, provider: get("provider"), model, baseUrl: get("baseUrl") || get("base_url") });
  }
  return models;
}

const env = await loadEnvFile(ENV_FILE);
let localModels = [];
try {
  localModels = parseLocalModels(await readFile(MODEL_FILE, "utf8"));
} catch {
  localModels = [];
}

const valueOf = (name, fallback = "") => process.env[name] || env[name] || fallback;
const coinGeckoKey = valueOf("COINGECKO_API_KEY");
const coinGeckoTier = valueOf("COINGECKO_API_TIER", "demo").toLowerCase();
const geminiEnvKey = valueOf("GEMINI_API_KEY");
const geminiPreferred = valueOf("GEMINI_MODEL", "gemini-3.1-flash-lite-preview");
const configuredSolanaNetwork = valueOf("SOLANA_NETWORK", "mainnet-beta");
const configuredPaymentEnvironment = valueOf("PAYMENT_ENV", "");
const paymentEnvironment = ["demo", "devnet", "mainnet"].includes(configuredPaymentEnvironment)
  ? configuredPaymentEnvironment
  : configuredSolanaNetwork === "devnet" ? "devnet" : "mainnet";
const solanaNetwork = paymentEnvironment === "devnet" ? "devnet" : paymentEnvironment === "mainnet" ? "mainnet-beta" : configuredSolanaNetwork;
const solanaRpcUrl = valueOf("SOLANA_RPC_URL", solanaNetwork === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com");
const solanaMerchantAddress = valueOf("SOLANA_MERCHANT_ADDRESS");
const configuredPublicBaseUrl = valueOf("PUBLIC_BASE_URL");
const publicBaseUrl = (configuredPublicBaseUrl || `http://localhost:${PORT}`).replace(/\/$/, "");
const emailProvider = valueOf("EMAIL_PROVIDER", "").toLowerCase();
const emailApiKey = valueOf("RESEND_API_KEY");
const emailFrom = valueOf("EMAIL_FROM");
const storagePath = valueOf("NAIRABRIDGE_DB_PATH", join(ROOT, "data", "nairabridge.sqlite"));
const adminPassword = valueOf("NAIRABRIDGE_ADMIN_PASSWORD");
const merchantSessions = new Map();
const merchantSessionTtlMs = 8 * 60 * 60 * 1000;

const SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const defaultUsdtMint = solanaNetwork === "devnet" ? "" : "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const defaultUsdcMint = solanaNetwork === "devnet" ? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" : "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOLANA_ASSETS = {
  USDT: { mint: valueOf("SOLANA_USDT_MINT", defaultUsdtMint), decimals: 6 },
  USDC: { mint: valueOf("SOLANA_USDC_MINT", defaultUsdcMint), decimals: 6 },
  SOL: { mint: null, decimals: 9 },
};

const marketCache = { value: null, expiresAt: 0 };
const assessmentCache = new Map();
const solanaCache = { value: null, expiresAt: 0 };
const quotes = new Map();
const paymentIntents = new Map();
const consumedSignatures = new Map();
const invoices = new Map();
const invoiceTokens = new Map();
const inFlightCheckoutAttempts = new Map();
const inFlightInvoiceEmails = new Map();
const store = new SQLiteStore(storagePath);
const PAYMENT_MONITOR_INTERVAL_MS = 15_000;
const PAYMENT_MONITOR_BATCH_SIZE = 1;
const paymentMonitorState = {
  timer: null,
  running: false,
  cursor: 0,
  lastRunAt: null,
  lastError: null,
};
const verificationInFlight = new Map();

function errorClass(error) {
  const detail = String(error?.stderr || error?.message || "").toLowerCase();
  if (detail.includes("database is locked") || detail.includes("database table is locked") || detail.includes("busy")) return "sqlite_busy";
  if (detail.includes("sqlite") || detail.includes("constraint") || detail.includes("prepare")) return "sqlite_error";
  if (detail.includes("abort") || detail.includes("timeout") || detail.includes("fetch failed")) return "upstream_timeout";
  return "request_failed";
}

function logFailure(scope, error, metadata = "") {
  const suffix = metadata ? ` ${metadata}` : "";
  console.warn(`[${scope}] status=failed class=${errorClass(error)}${suffix}`);
}

function publicError(message, status, code = "REQUEST_FAILED") {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.publicMessage = message;
  return error;
}

function respondError(res, error, fallback, fallbackStatus = 500, fallbackCode = "REQUEST_FAILED") {
  const classification = errorClass(error);
  const retryable = classification === "sqlite_busy" || classification === "upstream_timeout" || Number(error?.status) === 503;
  const status = Number(error?.status) || (retryable ? 503 : fallbackStatus);
  const message = error?.publicMessage || ([400, 401, 409, 422].includes(status) ? String(error?.message || fallback) : fallback);
  return json(res, status, { code: error?.code || (retryable ? "TEMPORARY_UNAVAILABLE" : fallbackCode), error: message, retryable });
}

function normalizeRequestKey(value) {
  const key = String(value || "").trim();
  return /^[A-Za-z0-9._:-]{8,160}$/.test(key) ? key : "";
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes) {
  const digits = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let index = 0; index < digits.length; index += 1) {
      const value = (digits[index] << 8) + carry;
      digits[index] = value % 58;
      carry = Math.floor(value / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let result = "";
  for (const byte of bytes) {
    if (byte !== 0) break;
    result += "1";
  }
  if (digits.length === 0) return result || "1";
  for (let index = digits.length - 1; index >= 0; index -= 1) result += BASE58_ALPHABET[digits[index]];
  return result;
}

function base58Decode(value) {
  if (!value || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return null;
  const bytes = [0];
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    let carry = digit;
    for (let index = 0; index < bytes.length; index += 1) {
      const number = (bytes[index] * 58) + carry;
      bytes[index] = number & 0xff;
      carry = number >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const character of value) {
    if (character !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

function isPublicKey(value) {
  const decoded = base58Decode(String(value || ""));
  return Boolean(decoded && decoded.length === 32);
}

function atomicAmount(value, decimals) {
  const normalized = Number(value);
  if (!Number.isFinite(normalized) || normalized < 0) return null;
  const fixed = normalized.toFixed(decimals);
  const [whole, fraction = ""] = fixed.split(".");
  return (BigInt(whole) * (10n ** BigInt(decimals))) + BigInt(fraction.padEnd(decimals, "0"));
}

function displayAtomic(value, decimals, asset) {
  if (value === null || value === undefined) return null;
  const atomic = BigInt(value);
  const scale = 10n ** BigInt(decimals);
  const whole = atomic / scale;
  const remainder = atomic % scale;
  const fraction = remainder.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""} ${asset}`;
}

function invoicePublic(invoice, { customer = false } = {}) {
  const result = {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    shareToken: customer ? undefined : invoice.shareToken,
    shareLink: customer ? undefined : invoice.shareLink,
    merchantName: invoice.merchantName,
    customerName: invoice.customerName,
    customerEmail: customer ? undefined : invoice.customerEmail,
    description: invoice.description,
    amountNgn: invoice.amountNgn,
    status: invoice.status,
    demo: invoice.demo,
    quoteId: invoice.quoteId,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
    sentAt: invoice.sentAt,
    paidAt: invoice.paidAt,
    paidIntentId: invoice.paidIntentId,
  };
  if (!customer) {
    result.emailConfigured = emailProvider === "resend" && Boolean(emailApiKey) && Boolean(emailFrom);
    result.emailStatus = invoice.emailStatus || "not_sent";
    result.emailProvider = invoice.emailProvider || null;
    result.emailMessageId = invoice.emailMessageId || null;
    result.emailAcceptedAt = invoice.emailAcceptedAt || null;
    result.emailLastError = invoice.emailLastError || null;
  }
  return result;
}

function invoiceFromRow(row) {
  const storedQuote = row.quote_json ? JSON.parse(row.quote_json) : null;
  const storedEmailStatus = row.email_status || (row.sent_at ? "accepted" : "not_sent");
  if (storedQuote?.createdAt) {
    for (const method of storedQuote.methods || []) {
      if (!method?.expiresAt || !method.quoteValiditySeconds) continue;
      const effectiveSeconds = Math.round((Date.parse(method.expiresAt) - Date.parse(storedQuote.createdAt)) / 1000);
      if (effectiveSeconds > 0 && effectiveSeconds !== method.quoteValiditySeconds) method.quoteValiditySeconds = effectiveSeconds;
    }
  }
  const invoice = {
    id: row.id,
    invoiceNumber: row.invoice_number,
    shareToken: row.share_token,
    shareLink: `${publicBaseUrl}/?invoice=${encodeURIComponent(row.share_token)}`,
    merchantName: row.merchant_name,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    description: row.description,
    amountNgn: Number(row.amount_ngn),
    status: row.status,
    quoteId: row.quote_id,
    quote: storedQuote,
    demo: Boolean(row.demo),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
    emailStatus: storedEmailStatus === "not_sent" && row.sent_at ? "accepted" : storedEmailStatus,
    emailProvider: row.email_provider || null,
    emailMessageId: row.email_message_id || null,
    emailAcceptedAt: row.email_accepted_at || null,
    emailLastError: row.email_last_error || null,
    paidAt: row.paid_at,
    paidIntentId: row.paid_intent_id,
    checkoutAttemptId: row.checkout_attempt_id || null,
  };
  return invoice;
}

function intentFromRow(row) {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    quoteId: row.quote_id,
    environment: row.environment,
    status: row.status,
    asset: row.asset,
    label: row.label,
    amount: Number(row.amount),
    decimals: Number(row.decimals),
    mint: row.mint,
    network: row.network,
    recipient: row.recipient,
    reference: row.reference,
    expectedAtomic: row.expected_atomic,
    description: row.description,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    message: row.message,
    transactionSignature: row.transaction_signature,
    receivedAmount: row.received_atomic,
    matchedBy: row.matched_by,
    checkedSignatures: new Set(row.checked_signatures_json ? JSON.parse(row.checked_signatures_json) : []),
    qrDataUrl: row.qr_data_url,
    solanaPayUrl: row.solana_pay_url,
    idempotencyKey: row.idempotency_key || null,
  };
}

function hydrateInvoice(rowOrInvoice) {
  if (!rowOrInvoice) return null;
  const invoice = rowOrInvoice.id && rowOrInvoice.invoice_number ? invoiceFromRow(rowOrInvoice) : rowOrInvoice;
  invoices.set(invoice.id, invoice);
  invoiceTokens.set(invoice.shareToken, invoice.id);
  if (invoice.quote) quotes.set(invoice.quote.quoteId, invoice.quote);
  return invoice;
}

function hydrateIntent(rowOrIntent) {
  if (!rowOrIntent) return null;
  const intent = rowOrIntent.id && rowOrIntent.invoice_id ? intentFromRow(rowOrIntent) : rowOrIntent;
  paymentIntents.set(intent.id, intent);
  if (intent.status === "confirmed" && intent.transactionSignature) consumedSignatures.set(intent.transactionSignature, intent.id);
  return intent;
}

async function persistInvoice(invoice) {
  invoice.updatedAt = new Date().toISOString();
  await store.saveInvoice(invoice);
}

async function persistIntent(intent) {
  await store.saveIntent(intent);
}

async function updateInvoiceFromIntent(intent, eventType = "payment_status") {
  const invoice = invoices.get(intent.invoiceId);
  if (!invoice) return null;
  const nextStatus = intent.status === "confirmed" ? "paid" : intent.status === "late" ? "late_payment" : intent.status === "ambiguous" ? "ambiguous" : intent.status === "duplicate" ? "duplicate" : intent.status === "underpaid" ? "underpaid" : invoice.status;
  if (nextStatus !== invoice.status || (intent.status === "confirmed" && invoice.paidIntentId !== intent.id)) {
    invoice.status = nextStatus;
    invoice.paidAt = intent.status === "confirmed" ? (invoice.paidAt || new Date().toISOString()) : invoice.paidAt;
    invoice.paidIntentId = intent.status === "confirmed" ? intent.id : invoice.paidIntentId;
    await persistInvoice(invoice);
    await store.event(invoice.id, eventType, nextStatus, { intentId: intent.id, signature: intent.transactionSignature, status: intent.status, matchedBy: intent.matchedBy });
  }
  return invoice;
}

async function restorePersistentState() {
  const state = await store.loadState();
  for (const row of state.invoices) {
    hydrateInvoice(row);
  }
  for (const row of state.intents) {
    hydrateIntent(row);
  }
  console.log(`[storage] sqlite_ready invoices=${invoices.size} payment_intents=${paymentIntents.size}`);
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function text(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

async function fetchJson(url, options = {}, timeoutMs = 18000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const body = await response.text();
    let parsed = null;
    try {
      parsed = body ? JSON.parse(body) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const error = new Error(`Upstream request failed with HTTP ${response.status}`);
      error.status = response.status;
      error.body = parsed;
      throw error;
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function coinGeckoRequest(path, params = {}) {
  if (!coinGeckoKey) throw new Error("COINGECKO_API_KEY is not configured");
  const isPro = ["pro", "analyst", "lite", "enterprise"].includes(coinGeckoTier);
  const base = isPro ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
  const authParam = isPro ? "x_cg_pro_api_key" : "x_cg_demo_api_key";
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries({ ...params, [authParam]: coinGeckoKey })) url.searchParams.set(key, value);
  return fetchJson(url);
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function standardDeviation(values) {
  if (values.length < 3) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / values.length;
  return Math.sqrt(variance);
}

function volatilityFromHistory(prices = []) {
  const hourlyReturns = [];
  for (let index = 1; index < prices.length; index += 1) {
    const previous = Number(prices[index - 1]?.[1]);
    const current = Number(prices[index]?.[1]);
    if (previous > 0 && current > 0) hourlyReturns.push((current - previous) / previous);
  }
  const deviation = standardDeviation(hourlyReturns);
  return deviation === null ? null : Number((deviation * Math.sqrt(24) * 100).toFixed(3));
}

function assetSnapshot(prices, markets, id) {
  const market = markets.find((item) => item.id === id) || {};
  const price = prices[id] || {};
  return {
    id,
    usd: numberOrNull(price.usd),
    ngn: numberOrNull(price.ngn),
    change24h: numberOrNull(price.usd_24h_change ?? price.ngn_24h_change),
    volumeUsd: numberOrNull(market.total_volume),
    marketCapUsd: numberOrNull(market.market_cap),
    lastUpdated: market.last_updated || null,
  };
}

async function getMarketSnapshot({ force = false } = {}) {
  if (!force && marketCache.value && marketCache.expiresAt > Date.now()) return marketCache.value;
  const [prices, markets, history] = await Promise.all([
    coinGeckoRequest("/simple/price", {
      ids: "solana,tether,usd-coin",
      vs_currencies: "usd,ngn",
      include_24hr_change: "true",
    }),
    coinGeckoRequest("/coins/markets", {
      vs_currency: "usd",
      ids: "solana,tether,usd-coin",
      price_change_percentage: "24h",
    }),
    coinGeckoRequest("/coins/solana/market_chart", {
      vs_currency: "usd",
      days: "1",
      interval: "hourly",
    }),
  ]);

  const assets = {
    USDT: assetSnapshot(prices, markets, "tether"),
    USDC: assetSnapshot(prices, markets, "usd-coin"),
    SOL: assetSnapshot(prices, markets, "solana"),
  };
  if (Object.values(assets).some((asset) => asset.ngn === null || asset.usd === null)) {
    throw new Error("CoinGecko returned incomplete USD/NGN pricing data");
  }

  const updatedTimes = Object.values(assets).map((asset) => Date.parse(asset.lastUpdated || "")).filter(Number.isFinite);
  const stablecoinDeviation = {
    USDT: Number(Math.abs((assets.USDT.usd || 0) - 1) * 100).toFixed(3),
    USDC: Number(Math.abs((assets.USDC.usd || 0) - 1) * 100).toFixed(3),
  };
  const snapshot = {
    source: "CoinGecko",
    simulated: false,
    fetchedAt: new Date().toISOString(),
    marketUpdatedAt: updatedTimes.length ? new Date(Math.max(...updatedTimes)).toISOString() : null,
    assets,
    solVolatility24h: volatilityFromHistory(history?.prices || []),
    historicalPoints: Array.isArray(history?.prices) ? history.prices.length : 0,
    stablecoinDeviation,
    liquidity: {
      available: false,
      note: "CoinGecko market volume is shown as activity context, not guaranteed executable liquidity.",
    },
  };
  marketCache.value = snapshot;
  marketCache.expiresAt = Date.now() + 30_000;
  return snapshot;
}

function simulatedSnapshot(scenario) {
  const base = {
    source: "Simulated market condition",
    simulated: true,
    fetchedAt: new Date().toISOString(),
    marketUpdatedAt: null,
    historicalPoints: 24,
    liquidity: {
      available: false,
      note: "This scenario is simulated; volume is not treated as executable liquidity.",
    },
    assets: {
      USDT: { id: "tether", usd: 1.0004, ngn: 1978.25, change24h: 0.04, volumeUsd: 1_250_000_000 },
      USDC: { id: "usd-coin", usd: 0.9997, ngn: 1976.87, change24h: -0.03, volumeUsd: 920_000_000 },
      SOL: { id: "solana", usd: 142.8, ngn: 282_600, change24h: 1.8, volumeUsd: 2_780_000_000 },
    },
    solVolatility24h: 3.1,
    stablecoinDeviation: { USDT: "0.040", USDC: "0.030" },
  };
  if (scenario === "sol-volatility") {
    base.assets.SOL = { ...base.assets.SOL, usd: 126.1, ngn: 249_700, change24h: -12.8, volumeUsd: 2_100_000_000 };
    base.solVolatility24h = 18.7;
  }
  if (scenario === "stablecoin-instability") {
    base.assets.USDT = { ...base.assets.USDT, usd: 0.974, ngn: 1926.7, change24h: -2.6 };
    base.assets.USDC = { ...base.assets.USDC, usd: 1.018, ngn: 2013.6, change24h: 1.8 };
    base.stablecoinDeviation = { USDT: "2.600", USDC: "1.800" };
  }
  return base;
}

function modelCandidates() {
  const preferredNames = [geminiPreferred, "gemini-3.1-flash-lite-preview", "gemini-3.5-flash-lite"];
  const candidates = [];
  for (const modelName of preferredNames) {
    if (!modelName || candidates.some((candidate) => candidate.model === modelName)) continue;
    const configured = localModels.find((model) => model.provider?.toLowerCase() === "gemini" && model.model === modelName);
    // Local model files identify models only. Credentials must come from the environment.
    const apiKey = geminiEnvKey;
    if (apiKey) candidates.push({ provider: "gemini", model: modelName, apiKey });
  }
  return candidates;
}

function assessmentFingerprint(snapshot, scenario = "live") {
  const compact = JSON.stringify({ scenario, assets: snapshot.assets, volatility: snapshot.solVolatility24h, deviations: snapshot.stablecoinDeviation });
  return createHash("sha256").update(compact).digest("hex");
}

function extractGeminiText(body) {
  return (body?.candidates || []).flatMap((candidate) => candidate?.content?.parts || []).map((part) => part?.text || "").join("\n").trim();
}

function safeJsonText(textValue) {
  const withoutFence = textValue.replace(/^```json\s*/i, "").replace(/\s*```$/i, "").trim();
  return JSON.parse(withoutFence);
}

function normalizeOption(value, fallbackValidity) {
  const source = value && typeof value === "object" ? value : {};
  const status = source.status === "restricted" ? "restricted" : source.status === "available" ? "available" : null;
  const validity = Number(source.quoteValiditySeconds);
  if (!status || !Number.isFinite(validity)) return null;
  return {
    status,
    quoteValiditySeconds: Math.min(300, Math.max(30, Math.round(validity))),
    reason: String(source.reason || "Market conditions assessed.").slice(0, 180),
  };
}

function validateAssessment(payload, provider, model) {
  const source = payload?.decision && typeof payload.decision === "object" ? payload.decision : payload;
  const usdt = normalizeOption(source?.USDT || source?.usdt, 120);
  const usdc = normalizeOption(source?.USDC || source?.usdc, 120);
  const sol = normalizeOption(source?.SOL || source?.sol, 90);
  const settlement = String(source?.settlementPreference || source?.settlement_preference || "").toUpperCase();
  if (!usdt || !usdc || !sol || !["USDT", "USDC"].includes(settlement)) throw new Error("Structured assessment did not match the payment decision schema");
  return {
    available: true,
    provider,
    model,
    options: { USDT: usdt, USDC: usdc, SOL: sol },
    settlementPreference: settlement,
    summary: String(source?.summary || source?.decisionSummary || "Payment conditions assessed from current market data.").slice(0, 220),
  };
}

async function assessMarket(snapshot, scenario = "live") {
  const fingerprint = assessmentFingerprint(snapshot, scenario);
  const cached = assessmentCache.get(fingerprint);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const candidates = modelCandidates();
  if (candidates.length === 0) {
    return { available: false, provider: null, model: null, reason: "No configured Gemini model with a local credential was found." };
  }

  const prompt = `You are the NairaBridge payment risk agent. Protect the merchant's intended naira invoice value while keeping customer payment choices practical. Use only the market snapshot below; do not invent facts. CoinGecko volume is activity context, not guaranteed executable liquidity. Choose quote validity within 30 to 300 seconds. Restrict an option only when the supplied evidence supports it. For SOL, choose a stablecoin settlement preference. Return JSON only with this shape: {"USDT":{"status":"available|restricted","quoteValiditySeconds":120,"reason":"short"},"USDC":{"status":"available|restricted","quoteValiditySeconds":120,"reason":"short"},"SOL":{"status":"available|restricted","quoteValiditySeconds":90,"reason":"short"},"settlementPreference":"USDT|USDC","summary":"short plain-language explanation"}.\nScenario: ${scenario}.\nMarket snapshot: ${JSON.stringify(snapshot)}`;
  const payload = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0, maxOutputTokens: 400 },
  };

  for (const candidate of candidates) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidate.model)}:generateContent?key=${encodeURIComponent(candidate.apiKey)}`;
      const response = await fetchJson(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, 20_000);
      const assessment = validateAssessment(safeJsonText(extractGeminiText(response)), candidate.provider, candidate.model);
      assessmentCache.set(fingerprint, { value: assessment, expiresAt: Date.now() + 60_000 });
      console.log(`[ai] provider=${candidate.provider} model=${candidate.model} status=ok`);
      return assessment;
    } catch (error) {
      logFailure("ai", error, `provider=${candidate.provider} model=${candidate.model}`);
    }
  }
  return { available: false, provider: null, model: null, reason: "Configured AI models did not return a valid structured assessment." };
}

function quoteMethods(amountNgn, snapshot, assessment) {
  const definitions = [
    ["USDT", "USDT on Solana", 6],
    ["USDC", "USDC on Solana", 6],
    ["SOL", "SOL", 6],
  ];
  return [
    {
      id: "bank",
      label: "Naira bank transfer",
      type: "bank",
      available: true,
      amountNgn,
      displayAmount: `₦${Math.round(amountNgn).toLocaleString("en-NG")}`,
      note: "Demonstration only — no payment gateway connected.",
    },
    ...definitions.map(([id, label, decimals]) => {
      const asset = snapshot.assets[id];
      const decision = assessment?.options?.[id];
      const amount = amountNgn / asset.ngn;
      const solanaAsset = SOLANA_ASSETS[id];
      const configuredForNetwork = id === "SOL" || Boolean(solanaAsset.mint);
      return {
        id: id.toLowerCase(),
        asset: id,
        label,
        type: "crypto",
        available: configuredForNetwork && Boolean(decision?.status === "available"),
        amount: Number(amount.toFixed(decimals)),
        decimals: solanaAsset.decimals,
        mint: solanaAsset.mint,
        network: solanaNetwork,
        displayAmount: `${Number(amount.toFixed(decimals)).toLocaleString("en-US", { maximumFractionDigits: decimals })} ${id}`,
        exchangeRateNgn: Number(asset.ngn),
        marketUpdatedAt: asset.lastUpdated || snapshot.marketUpdatedAt || snapshot.fetchedAt || null,
        rateSource: snapshot.source,
        rateIsSimulated: Boolean(snapshot.simulated),
        feeNgn: 0,
        feeDisclosure: "No additional NairaBridge fee.",
        quoteValiditySeconds: decision?.quoteValiditySeconds || null,
        note: !configuredForNetwork ? `Configure a ${id} mint for ${solanaNetwork}.` : decision?.reason || "Awaiting market assessment.",
        settlementPreference: id === "SOL" ? assessment?.settlementPreference || "USDT" : id,
      };
    }),
  ];
}

function activityLog(snapshot, assessment, simulated = false) {
  const rows = [
    { label: "Market checked", detail: snapshot.simulated ? "A clearly labelled demo scenario was loaded." : "Current CoinGecko price and market context checked." },
    { label: "Payment choices reviewed", detail: "USDT, USDC and SOL were compared with this naira invoice." },
  ];
  if (assessment?.available) {
    const sol = assessment.options.SOL;
    if (sol.status === "restricted") rows.push({ label: "SOL paused", detail: "SOL is unavailable for this quote because the market looks less stable." });
    else rows.push({ label: "SOL quote ready", detail: `${simulated ? Math.max(300, sol.quoteValiditySeconds) : sol.quoteValiditySeconds}-second quote window selected.` });
    rows.push({ label: "Stablecoin option selected", detail: `${assessment.settlementPreference} has the steadier quote preference for this market read.` });
  } else {
    rows.push({ label: "Crypto options paused", detail: "Payment safety could not complete a market check, so crypto quotes were not issued." });
  }
  return rows;
}

async function solanaRpc(method, params = []) {
  const body = await fetchJson(solanaRpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }, 12_000);
  if (body?.error) throw new Error(`Solana RPC ${method} failed: ${body.error.message || "unknown error"}`);
  return body?.result;
}

async function solanaStatus() {
  if (solanaCache.value && solanaCache.expiresAt > Date.now()) return solanaCache.value;
  try {
    const result = await solanaRpc("getEpochInfo");
    const value = result ? { connected: true, network: `Solana ${solanaNetwork}`, epoch: result.epoch, slot: result.absoluteSlot, receivingAddressConfigured: isPublicKey(solanaMerchantAddress) } : { connected: false, network: `Solana ${solanaNetwork}`, receivingAddressConfigured: isPublicKey(solanaMerchantAddress) };
    solanaCache.value = value;
    solanaCache.expiresAt = Date.now() + 60_000;
    return value;
  } catch {
    return { connected: false, network: `Solana ${solanaNetwork}`, receivingAddressConfigured: isPublicKey(solanaMerchantAddress) };
  }
}

function paymentRequestUrl(intent) {
  const params = new URLSearchParams();
  params.set("amount", Number(intent.amount).toFixed(intent.decimals));
  if (intent.mint) params.set("spl-token", intent.mint);
  if (intent.reference) params.set("reference", intent.reference);
  params.set("label", "NairaBridge");
  params.set("message", intent.description);
  if (intent.environment === "devnet") params.set("cluster", "devnet");
  return `solana:${intent.recipient}?${params.toString()}`;
}

function publicIntent(intent) {
  return {
    id: intent.id,
    invoiceId: intent.invoiceId,
    invoiceNumber: intent.invoiceNumber,
    environment: intent.environment,
    simulated: intent.environment === "demo",
    status: intent.status,
    asset: intent.asset,
    label: intent.label,
    amount: intent.amount,
    displayAmount: intent.displayAmount,
    decimals: intent.decimals,
    mint: intent.mint,
    network: intent.network,
    recipient: intent.recipient,
    reference: intent.reference || null,
    solanaPayUrl: intent.solanaPayUrl,
    qrDataUrl: intent.qrDataUrl,
    createdAt: intent.createdAt,
    expiresAt: intent.expiresAt,
    message: intent.message,
    transactionSignature: intent.transactionSignature || null,
    receivedAmount: intent.receivedAmount !== null && intent.receivedAmount !== undefined ? displayAtomic(intent.receivedAmount, intent.decimals, intent.asset) : null,
    receivedAtomic: intent.receivedAmount || null,
    matchedBy: intent.matchedBy || null,
  };
}

function transactionAccountKeys(transaction) {
  return transaction?.transaction?.message?.accountKeys || [];
}

function accountKeyAt(transaction, index) {
  const key = transactionAccountKeys(transaction)[Number(index)];
  return typeof key === "string" ? key : key?.pubkey;
}

function allParsedInstructions(transaction) {
  const instructions = [...(transaction?.transaction?.message?.instructions || [])];
  for (const group of transaction?.meta?.innerInstructions || []) instructions.push(...(group.instructions || []));
  return instructions;
}

function nativeReceivedAtomic(transaction) {
  let received = 0n;
  for (const instruction of allParsedInstructions(transaction)) {
    const parsed = instruction?.parsed;
    if (instruction?.program !== "system" || !parsed || !["transfer", "transferChecked"].includes(parsed.type)) continue;
    if (parsed.info?.destination === solanaMerchantAddress && parsed.info?.lamports !== undefined) received += BigInt(parsed.info.lamports);
  }
  return received;
}

function tokenBalanceMap(entries = []) {
  return new Map(entries.map((entry) => [Number(entry.accountIndex), entry]));
}

async function merchantTokenAccounts(mint) {
  const result = await solanaRpc("getTokenAccountsByOwner", [solanaMerchantAddress, { mint }, { encoding: "jsonParsed" }]);
  return new Set((result?.value || []).map((item) => item.pubkey).filter(Boolean));
}

async function tokenReceivedAtomic(transaction, intent) {
  const ownedAccounts = await merchantTokenAccounts(intent.mint);
  const before = tokenBalanceMap(transaction?.meta?.preTokenBalances || []);
  const after = tokenBalanceMap(transaction?.meta?.postTokenBalances || []);
  let received = 0n;
  for (const [accountIndex, post] of after) {
    if (post.mint !== intent.mint) continue;
    const ownerMatches = post.owner ? post.owner === solanaMerchantAddress : ownedAccounts.has(accountKeyAt(transaction, accountIndex));
    if (!ownerMatches) continue;
    const previous = before.get(accountIndex);
    const beforeAmount = previous?.mint === intent.mint ? BigInt(previous.uiTokenAmount?.amount || "0") : 0n;
    const afterAmount = BigInt(post.uiTokenAmount?.amount || "0");
    if (afterAmount > beforeAmount) received += afterAmount - beforeAmount;
  }
  return received;
}

async function receivedAmountForTransaction(transaction, intent) {
  if (!transaction || transaction.meta?.err) return 0n;
  if (intent.asset === "SOL") return nativeReceivedAtomic(transaction);
  return tokenReceivedAtomic(transaction, intent);
}

function openMatchingIntents(intent) {
  return [...paymentIntents.values()].filter((candidate) => candidate.id !== intent.id
    && candidate.environment === intent.environment
    && candidate.status === "awaiting_payment"
    && candidate.asset === intent.asset
    && candidate.mint === intent.mint
    && candidate.recipient === intent.recipient
    && candidate.expectedAtomic === intent.expectedAtomic);
}

function transactionResult(intent, signature, receivedAtomic, matchedBy) {
  const received = BigInt(receivedAtomic || 0);
  if (received <= 0n) return null;
  const expected = BigInt(intent.expectedAtomic);
  const late = Date.parse(intent.expiresAt) <= Date.now();
  const duplicateFor = consumedSignatures.get(signature);
  let status = "confirmed";
  let message = "Payment verified on Solana.";
  if (duplicateFor && duplicateFor !== intent.id) {
    status = "duplicate";
    message = "This transaction has already been matched to another invoice.";
  } else if (!String(matchedBy || "").includes("reference") && openMatchingIntents(intent).length > 0) {
    status = "ambiguous";
    message = "This transfer matches more than one open invoice and has no unique payment reference. Review it manually.";
  } else if (received < expected) {
    status = "underpaid";
    message = `Received ${displayAtomic(received, intent.decimals, intent.asset)}; the quoted amount is ${intent.displayAmount}.`;
  } else if (late) {
    status = "late";
    message = "Payment received after the quote expired. Review before fulfilling this invoice.";
  }
  return { status, message, received, signature };
}

async function inspectPaymentTransaction(intent, signature, matchedBy) {
  try {
    const transaction = await solanaRpc("getTransaction", [signature, { commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }]);
    const received = await receivedAmountForTransaction(transaction, intent);
    const result = transactionResult(intent, signature, received, matchedBy);
    if (!result) return null;
    return { ...result, matchedBy };
  } catch (error) {
    logFailure("payment_verify", error, `intent=${intent.id}`);
    return null;
  }
}

async function paymentCandidates(intent) {
  const signatures = new Map();
  const add = (rows, matchedBy) => {
    for (const row of rows || []) {
      if (!row?.signature || row.err) continue;
      const current = signatures.get(row.signature);
      signatures.set(row.signature, current ? `${current}+${matchedBy}` : matchedBy);
    }
  };
  const referenceRows = await solanaRpc("getSignaturesForAddress", [intent.reference, { limit: 20, commitment: "finalized" }]);
  add(referenceRows, "reference");
  const merchantRows = await solanaRpc("getSignaturesForAddress", [solanaMerchantAddress, { limit: 20, commitment: "finalized" }]);
  add(merchantRows, "merchant address");
  return [...signatures.entries()].slice(0, 24);
}

async function verifyPaymentCore(intent, signature = "") {
  if (intent.status === "confirmed" && intent.transactionSignature) return intent;
  const candidates = signature ? [[signature, "signature"]] : await paymentCandidates(intent);
  for (const [candidate, matchedBy] of candidates) {
    if (intent.checkedSignatures.has(candidate)) continue;
    intent.checkedSignatures.add(candidate);
    const result = await inspectPaymentTransaction(intent, candidate, matchedBy);
    if (!result) continue;
    intent.status = result.status;
    intent.message = result.message;
    intent.receivedAmount = result.received.toString();
    intent.transactionSignature = result.signature;
    intent.matchedBy = result.matchedBy;
    if (result.status === "confirmed") consumedSignatures.set(result.signature, intent.id);
    break;
  }
  return intent;
}

async function verifyPayment(intent, signature = "") {
  const existing = verificationInFlight.get(intent.id);
  if (existing) return existing;
  const operation = verifyPaymentCore(intent, signature);
  verificationInFlight.set(intent.id, operation);
  try {
    return await operation;
  } finally {
    if (verificationInFlight.get(intent.id) === operation) verificationInFlight.delete(intent.id);
  }
}

function outstandingGenuineIntents() {
  return [...paymentIntents.values()]
    .filter((intent) => intent.environment !== "demo"
      && intent.status === "awaiting_payment"
      && invoices.get(intent.invoiceId)?.demo !== true)
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
}

async function monitorOutstandingPayments() {
  if (paymentMonitorState.running) return;
  paymentMonitorState.running = true;
  paymentMonitorState.lastRunAt = new Date().toISOString();
  paymentMonitorState.lastError = null;
  try {
    const candidates = outstandingGenuineIntents();
    if (candidates.length === 0) return;
    const start = paymentMonitorState.cursor % candidates.length;
    const selected = Array.from({ length: Math.min(PAYMENT_MONITOR_BATCH_SIZE, candidates.length) }, (_, index) => candidates[(start + index) % candidates.length]);
    paymentMonitorState.cursor = (start + selected.length) % candidates.length;
    for (const intent of selected) {
      try {
        await verifyPayment(intent);
        await persistIntent(intent);
        await updateInvoiceFromIntent(intent, "background_payment_status");
      } catch (error) {
        paymentMonitorState.lastError = errorClass(error);
        logFailure("payment_monitor", error, `intent=${intent.id}`);
      }
    }
  } finally {
    paymentMonitorState.running = false;
  }
}

function startPaymentMonitor() {
  if (paymentMonitorState.timer) return;
  paymentMonitorState.timer = setInterval(() => {
    void monitorOutstandingPayments();
  }, PAYMENT_MONITOR_INTERVAL_MS);
  paymentMonitorState.timer.unref?.();
  void monitorOutstandingPayments();
}

function simulatedDemo(scenario) {
  const snapshot = simulatedSnapshot(scenario);
  return { snapshot, title: scenario === "sol-volatility" ? "SOL moves quickly" : "Stablecoin moves away from $1", label: "Sample market condition" };
}

function requestOrigin(req) {
  return configuredPublicBaseUrl || `http://${req.headers.host || `localhost:${PORT}`}`;
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map((part) => {
    const index = part.indexOf("=");
    if (index < 0) return ["", ""];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function secureRequest(req) {
  return req.headers["x-forwarded-proto"] === "https" || publicBaseUrl.startsWith("https://");
}

function sessionCookie(token, req, maxAge = Math.floor(merchantSessionTtlMs / 1000)) {
  return `nairabridge_session=${encodeURIComponent(token)}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secureRequest(req) ? "; Secure" : ""}`;
}

function merchantSession(req) {
  const token = parseCookies(req).nairabridge_session;
  const session = token ? merchantSessions.get(token) : null;
  if (!session || session.expiresAt <= Date.now()) {
    if (token) merchantSessions.delete(token);
    return null;
  }
  return session;
}

function passwordMatches(candidate) {
  if (!adminPassword || typeof candidate !== "string") return false;
  const expected = Buffer.from(adminPassword);
  const provided = Buffer.from(candidate);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

function requireMerchant(req, res) {
  if (!adminPassword) {
    json(res, 503, { code: "MERCHANT_AUTH_NOT_CONFIGURED", error: "Merchant access is not configured on this deployment." });
    return false;
  }
  if (!merchantSession(req)) {
    json(res, 401, { code: "AUTH_REQUIRED", error: "Merchant sign-in required." });
    return false;
  }
  return true;
}

function handleAuthStatus(req, res) {
  return json(res, 200, { configured: Boolean(adminPassword), authenticated: Boolean(merchantSession(req)) });
}

async function handleAuthLogin(req, res) {
  if (!adminPassword) return json(res, 503, { code: "MERCHANT_AUTH_NOT_CONFIGURED", error: "Merchant access is not configured on this deployment." });
  const body = await readBody(req);
  if (!passwordMatches(String(body.password || ""))) return json(res, 401, { code: "AUTH_INVALID", error: "That merchant password is not correct." });
  const token = randomBytes(32).toString("base64url");
  merchantSessions.set(token, { createdAt: Date.now(), expiresAt: Date.now() + merchantSessionTtlMs });
  res.setHeader("Set-Cookie", sessionCookie(token, req));
  return json(res, 200, { authenticated: true });
}

function handleAuthLogout(req, res) {
  const token = parseCookies(req).nairabridge_session;
  if (token) merchantSessions.delete(token);
  res.setHeader("Set-Cookie", sessionCookie("", req, 0));
  return json(res, 200, { authenticated: false });
}

function invoiceNumber() {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `NB-${date}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

async function createInvoiceQuote(body, options = {}) {
  const checkoutAttemptId = normalizeRequestKey(options.checkoutAttemptId);
  if (!checkoutAttemptId) return createInvoiceQuoteCore(body, options);
  const inMemory = [...invoices.values()].find((invoice) => invoice.checkoutAttemptId === checkoutAttemptId);
  const existingRow = inMemory || await store.findInvoiceByCheckoutAttempt(checkoutAttemptId);
  if (existingRow) {
    const invoice = hydrateInvoice(existingRow);
    const quote = quotes.get(invoice.quoteId) || invoice.quote;
    if (quote) return { invoice, quote };
  }
  const pending = inFlightCheckoutAttempts.get(checkoutAttemptId);
  if (pending) return pending;
  const operation = createInvoiceQuoteCore(body, { ...options, checkoutAttemptId });
  inFlightCheckoutAttempts.set(checkoutAttemptId, operation);
  try {
    return await operation;
  } finally {
    if (inFlightCheckoutAttempts.get(checkoutAttemptId) === operation) inFlightCheckoutAttempts.delete(checkoutAttemptId);
  }
}

async function createInvoiceQuoteCore(body, { demo = false, origin = publicBaseUrl, existingInvoice = null, checkoutAttemptId = "", scenario = "", snapshotOverride = null } = {}) {
  const simulated = Boolean(demo);
  const normalizedAttemptId = normalizeRequestKey(checkoutAttemptId);
  if (normalizedAttemptId && !existingInvoice) {
    const inMemory = [...invoices.values()].find((invoice) => invoice.checkoutAttemptId === normalizedAttemptId);
    const existingRow = inMemory || await store.findInvoiceByCheckoutAttempt(normalizedAttemptId);
    if (existingRow) {
      const invoice = hydrateInvoice(existingRow);
      const quote = quotes.get(invoice.quoteId) || invoice.quote;
      if (quote) return { invoice, quote };
    }
  }
  const amountNgn = Number(body.amountNgn);
  if (!Number.isFinite(amountNgn) || amountNgn <= 0 || amountNgn > 100_000_000) {
    throw publicError("Enter a valid amount between ₦1 and ₦100,000,000.", 400, "INVALID_INVOICE");
  }
  const merchantName = String(body.businessName || "NairaBridge merchant").trim().slice(0, 80);
  const customerName = String(body.customerName || body.customer || "").trim().slice(0, 120);
  const customerEmail = String(body.customerEmail || body.email || "").trim().slice(0, 180);
  const description = String(body.description || "Payment").trim().slice(0, 140);
  if (!merchantName || !customerName || !/^\S+@\S+\.\S+$/.test(customerEmail) || !description) {
    throw publicError("Business name, customer name, customer email and description are required.", 400, "INVALID_INVOICE");
  }

  let snapshot = snapshotOverride;
  if (!snapshot) {
    try {
      snapshot = await getMarketSnapshot({ force: true });
    } catch (error) {
      if (!simulated) throw publicError("Live CoinGecko market data is unavailable, so a crypto quote was not issued.", 503, "MARKET_DATA_UNAVAILABLE");
      snapshot = simulatedSnapshot("normal");
    }
  }
  const assessment = await assessMarket(snapshot, scenario || (simulated ? "demo-invoice" : "live"));
  const methods = quoteMethods(amountNgn, snapshot, assessment.available ? assessment : null);
  const quoteId = `nb_${randomUUID()}`;
  const assessedValidity = assessment.available ? Math.min(...Object.values(assessment.options).map((option) => option.quoteValiditySeconds)) : null;
  const validity = simulated && assessedValidity ? Math.max(300, assessedValidity) : assessedValidity;
  const createdAt = new Date().toISOString();
  const overallExpiresAt = validity ? new Date(Date.parse(createdAt) + validity * 1000).toISOString() : null;
  const methodsWithExpiry = methods.map((method) => {
    const effectiveValidity = method.quoteValiditySeconds
      ? (simulated ? Math.max(300, method.quoteValiditySeconds) : method.quoteValiditySeconds)
      : null;
    return {
      ...method,
      quoteValiditySeconds: effectiveValidity,
      expiresAt: effectiveValidity
        ? new Date(Date.parse(createdAt) + effectiveValidity * 1000).toISOString()
        : overallExpiresAt,
    };
  });
  const invoice = existingInvoice || {
    id: `inv_${randomUUID()}`,
    invoiceNumber: invoiceNumber(),
    shareToken: randomBytes(18).toString("base64url"),
    shareLink: "",
    merchantName,
    customerName,
    customerEmail,
    description,
    amountNgn,
    status: "pending",
    quoteId,
    quote: null,
    demo: simulated,
    createdAt,
    updatedAt: createdAt,
    sentAt: null,
    emailStatus: "not_sent",
    emailProvider: null,
    emailMessageId: null,
    emailAcceptedAt: null,
    emailLastError: null,
    paidAt: null,
    paidIntentId: null,
    checkoutAttemptId: normalizedAttemptId || null,
  };
  if (existingInvoice) {
    invoice.quoteId = quoteId;
    invoice.quote = null;
    invoice.updatedAt = createdAt;
    invoice.status = invoice.status === "paid" ? "paid" : invoice.sentAt ? "sent" : "pending";
    invoice.checkoutAttemptId = invoice.checkoutAttemptId || normalizedAttemptId || null;
  }
  invoice.shareLink = `${origin.replace(/\/$/, "")}/?invoice=${encodeURIComponent(invoice.shareToken)}`;
  const quote = {
    quoteId,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    environment: simulated ? "demo" : paymentEnvironment,
    scenario: scenario || null,
    createdAt,
    expiresAt: overallExpiresAt,
    assessmentExpiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
    merchant: { name: merchantName, customer: customerName, description },
    amountNgn,
    source: snapshot.source,
    snapshot,
    assessment,
    methods: methodsWithExpiry,
    activity: activityLog(snapshot, assessment, simulated),
    invoice: invoicePublic(invoice),
  };
  invoice.quote = quote;
  quotes.set(quoteId, quote);
  invoices.set(invoice.id, invoice);
  invoiceTokens.set(invoice.shareToken, invoice.id);
  try {
    await persistInvoice(invoice);
  } catch (error) {
    if (normalizedAttemptId && errorClass(error) === "sqlite_error") {
      const duplicate = await store.findInvoiceByCheckoutAttempt(normalizedAttemptId);
      if (duplicate) {
        const duplicateInvoice = hydrateInvoice(duplicate);
        const duplicateQuote = quotes.get(duplicateInvoice.quoteId) || duplicateInvoice.quote;
        if (duplicateQuote) return { invoice: duplicateInvoice, quote: duplicateQuote };
      }
    }
    throw error;
  }
  await store.event(invoice.id, existingInvoice ? "quote_refreshed" : "invoice_created", invoice.status, { invoiceNumber: invoice.invoiceNumber, demo: simulated });
  return { invoice, quote };
}

async function handleQuote(req, res) {
  if (!requireMerchant(req, res)) return;
  if (paymentEnvironment === "demo") return json(res, 409, { code: "MERCHANT_ENVIRONMENT_NOT_LIVE", error: "Merchant invoices require a devnet or mainnet payment environment." });
  const body = await readBody(req);
  try {
    const { quote } = await createInvoiceQuote(body, { origin: requestOrigin(req), checkoutAttemptId: body.checkoutAttemptId || req.headers["idempotency-key"] });
    return json(res, 200, quote);
  } catch (error) {
    logFailure("invoice_quote", error);
    return respondError(res, error, "We couldn't prepare your invoice quote. Please try again.", 500, "QUOTE_UNAVAILABLE");
  }
}

function customerQuote(quote, invoice) {
  const safeAssessment = quote.assessment ? {
    available: Boolean(quote.assessment.available),
    summary: quote.assessment.available ? "Payment choices checked against current market data." : "Payment choices are temporarily paused.",
    settlementPreference: quote.assessment.settlementPreference || null,
  } : { available: false, summary: "Payment choices are temporarily paused.", settlementPreference: null };
  return {
    ...quote,
    assessment: safeAssessment,
    methods: (quote.methods || [])
      .filter((method) => quote.environment === "demo" || method.type !== "bank")
      .map((method) => ({
      ...method,
      note: method.available ? "Quote protected for this payment." : "Not available for this quote.",
      })),
    invoice: invoicePublic(invoice, { customer: true }),
  };
}

function htmlEscape(value) {
  return String(value ?? "").replace(/[&<>\"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#039;" }[character]));
}

async function sendInvoiceEmail(invoice) {
  const configured = emailProvider === "resend" && Boolean(emailApiKey) && Boolean(emailFrom);
  if (!configured) return {
    configured: false,
    accepted: false,
    delivered: false,
    deliveryConfirmed: false,
    provider: null,
    reason: "Live email delivery is not configured. Share the payment link instead.",
  };
  const html = `<div style="font-family:Arial,sans-serif;color:#17231d;max-width:560px;margin:auto"><p style="letter-spacing:.12em;text-transform:uppercase;color:#5d7566;font-size:12px">NairaBridge invoice</p><h1 style="font-size:28px;margin:0 0 16px">${htmlEscape(invoice.merchantName)} sent you an invoice</h1><p style="font-size:16px;line-height:1.6">Hi ${htmlEscape(invoice.customerName)}, please review your invoice for <strong>${htmlEscape(invoice.description)}</strong>.</p><div style="background:#f0f5ef;border-radius:12px;padding:20px;margin:24px 0"><p style="margin:0 0 8px;color:#5d7566;font-size:12px;text-transform:uppercase;letter-spacing:.1em">Amount due</p><strong style="font-size:26px">₦${Math.round(invoice.amountNgn).toLocaleString("en-NG")}</strong><p style="margin:12px 0 0;color:#5d7566">Invoice ${htmlEscape(invoice.invoiceNumber)}</p></div><a href="${htmlEscape(invoice.shareLink)}" style="display:inline-block;background:#173d2a;color:white;text-decoration:none;padding:14px 20px;border-radius:8px;font-weight:bold">View &amp; Pay Invoice</a><p style="font-size:13px;color:#6b7b70;line-height:1.5;margin-top:28px">NairaBridge keeps the price in naira and verifies crypto payment on Solana. Never share your wallet keys.</p></div>`;
  try {
    const response = await fetchJson("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${emailApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: emailFrom, to: [invoice.customerEmail], subject: `Invoice ${invoice.invoiceNumber} from ${invoice.merchantName}`, html }),
    }, 15_000);
    const messageId = typeof response?.id === "string" ? response.id : "";
    if (!messageId) throw new Error("Resend response did not include a message ID");
    console.log(`[email] invoice=${invoice.invoiceNumber} provider=resend status=accepted message_id=${messageId}`);
    return {
      configured: true,
      accepted: true,
      delivered: false,
      deliveryConfirmed: false,
      provider: "resend",
      messageId,
      reason: "Resend accepted the invoice email. Inbox delivery is not confirmed.",
    };
  } catch (error) {
    logFailure("email", error, `invoice=${invoice.invoiceNumber} provider=resend`);
    return {
      configured: true,
      accepted: false,
      delivered: false,
      deliveryConfirmed: false,
      provider: "resend",
      reason: "Resend did not accept the email. The payment link remains available; try again when ready.",
    };
  }
}

async function handleInvoices(req, res) {
  if (!requireMerchant(req, res)) return;
  const rows = [...invoices.values()]
    .filter((invoice) => !invoice.demo)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return json(res, 200, { invoices: rows.map((invoice) => invoicePublic(invoice)) });
}

async function handleSharedInvoice(url, res) {
  const token = url.pathname.split("/").pop();
  const invoiceId = invoiceTokens.get(token);
  const invoice = invoiceId ? invoices.get(invoiceId) : null;
  if (!invoice) return json(res, 404, { error: "This invoice link is invalid or has expired." });
  const quote = quotes.get(invoice.quoteId) || invoice.quote;
  if (!quote) return json(res, 503, { error: "This invoice quote is unavailable. Ask the merchant for a refreshed link." });
  return json(res, 200, { simulated: invoice.demo, invoice: invoicePublic(invoice, { customer: true }), quote: customerQuote(quote, invoice) });
}

async function handleSendInvoice(req, res, invoiceId) {
  if (!requireMerchant(req, res)) return;
  const invoice = invoices.get(invoiceId);
  if (!invoice) return json(res, 404, { error: "Invoice not found." });
  if (invoice.demo) return json(res, 409, { code: "DEMO_EMAIL_NOT_SENT", error: "Demo invoices are completed inside Try the Demo and never send live email." });
  const body = await readBody(req);
  const resend = body.resend === true;
  if (invoice.emailStatus === "accepted" && !resend) {
    return json(res, 409, {
      code: "INVOICE_ALREADY_SENT",
      error: "This invoice email was already accepted. Use Resend invoice to send it again intentionally.",
      invoice: invoicePublic(invoice),
      shareLink: invoice.shareLink,
      email: {
        configured: true,
        accepted: true,
        delivered: false,
        deliveryConfirmed: false,
        provider: invoice.emailProvider,
        messageId: invoice.emailMessageId,
        reason: "The invoice email was already accepted.",
      },
    });
  }

  let operation = inFlightInvoiceEmails.get(invoice.id);
  if (!operation) {
    operation = (async () => {
      const email = await sendInvoiceEmail(invoice);
      const acceptedAt = email.accepted ? new Date().toISOString() : invoice.emailAcceptedAt;
      invoice.emailProvider = email.provider || invoice.emailProvider || null;
      invoice.emailMessageId = email.messageId || invoice.emailMessageId || null;
      invoice.emailAcceptedAt = acceptedAt || null;
      invoice.emailLastError = email.accepted ? null : email.reason;
      if (email.accepted) {
        invoice.emailStatus = "accepted";
        invoice.sentAt = invoice.sentAt || acceptedAt;
        if (invoice.status === "pending") invoice.status = "sent";
      } else if (invoice.emailStatus !== "accepted") {
        invoice.emailStatus = email.configured ? "failed" : "not_configured";
      }
      await persistInvoice(invoice);
      await store.event(invoice.id, email.accepted ? "invoice_email_accepted" : "invoice_email_failed", invoice.status, {
        provider: email.provider,
        accepted: Boolean(email.accepted),
        delivered: false,
        deliveryConfirmed: false,
        messageId: email.messageId || null,
        resend,
      });
      return { invoice, shareLink: invoice.shareLink, email };
    })();
    inFlightInvoiceEmails.set(invoice.id, operation);
  }
  try {
    const result = await operation;
    return json(res, 200, { invoice: invoicePublic(result.invoice), shareLink: result.shareLink, email: result.email });
  } catch (error) {
    logFailure("invoice_email", error, `invoice=${invoice.invoiceNumber}`);
    return respondError(res, error, "The invoice email could not be processed. The payment link remains available.", 503, "EMAIL_SEND_FAILED");
  } finally {
    if (inFlightInvoiceEmails.get(invoice.id) === operation) inFlightInvoiceEmails.delete(invoice.id);
  }
}

async function handleRefreshSharedInvoice(req, res, token) {
  const invoiceId = invoiceTokens.get(token);
  const invoice = invoiceId ? invoices.get(invoiceId) : null;
  if (!invoice) return json(res, 404, { error: "This invoice link is invalid or has expired." });
  if (invoice.status === "paid") return json(res, 409, { error: "This invoice is already paid." });
  try {
    const { invoice: refreshed, quote } = await createInvoiceQuote({
      businessName: invoice.merchantName,
      customerName: invoice.customerName,
      customerEmail: invoice.customerEmail,
      description: invoice.description,
      amountNgn: invoice.amountNgn,
    }, { demo: invoice.demo, origin: requestOrigin(req), existingInvoice: invoice });
    return json(res, 200, { simulated: refreshed.demo, invoice: invoicePublic(refreshed, { customer: true }), quote: customerQuote(quote, refreshed) });
  } catch (error) {
    logFailure("quote_refresh", error);
    return respondError(res, error, "We couldn't refresh this quote. Please try again.", 503, "QUOTE_UNAVAILABLE");
  }
}

async function handleDemoShopQuote(req, res) {
  const body = await readBody(req);
  try {
    const { invoice, quote } = await createInvoiceQuote({
      businessName: "Kora Market",
      customerName: String(body.customerName || "Demo Shopper"),
      customerEmail: "demo.shopper@example.test",
      description: String(body.description || "Sample Nigerian storefront order"),
      amountNgn: body.amountNgn,
    }, { demo: true, origin: requestOrigin(req), checkoutAttemptId: body.checkoutAttemptId || req.headers["idempotency-key"] });
    invoice.sentAt = invoice.sentAt || new Date().toISOString();
    invoice.status = "sent";
    await persistInvoice(invoice);
    await store.event(invoice.id, "demo_shop_order_created", invoice.status, { simulated: true });
    return json(res, 200, { simulated: true, invoice: invoicePublic(invoice, { customer: true }), quote: customerQuote(quote, invoice) });
  } catch (error) {
    logFailure("shop_checkout", error);
    return respondError(res, error, "We couldn't prepare your checkout. Please try again.", 503, "CHECKOUT_UNAVAILABLE");
  }
}

async function handleDemoScenarioQuote(req, res) {
  const body = await readBody(req);
  const scenario = ["normal", "sol-volatility", "stablecoin-instability"].includes(String(body.scenario || "")) ? String(body.scenario) : "normal";
  try {
    const { invoice, quote } = await createInvoiceQuote({
      businessName: "NairaBridge sample merchant",
      customerName: "Demo Shopper",
      customerEmail: "demo.scenario@example.test",
      description: scenario === "normal" ? "Normal market checkout" : scenario === "sol-volatility" ? "Unstable market checkout" : "Stablecoin instability checkout",
      amountNgn: 185_000,
    }, {
      demo: true,
      scenario,
      snapshotOverride: scenario === "normal" ? null : simulatedSnapshot(scenario),
      origin: requestOrigin(req),
      checkoutAttemptId: body.checkoutAttemptId || req.headers["idempotency-key"],
    });
    invoice.sentAt = invoice.sentAt || new Date().toISOString();
    invoice.status = "sent";
    await persistInvoice(invoice);
    await store.event(invoice.id, "demo_scenario_checkout_created", invoice.status, { simulated: true, scenario });
    return json(res, 200, { simulated: true, scenario, invoice: invoicePublic(invoice, { customer: true }), quote: customerQuote(quote, invoice) });
  } catch (error) {
    logFailure("demo_scenario_quote", error);
    return respondError(res, error, "We couldn't prepare this sample checkout. Please try again.", 503, "CHECKOUT_UNAVAILABLE");
  }
}

async function seedDemoInbox() {
  const existing = [...invoices.values()].find((invoice) => invoice.demo && invoice.customerEmail === "demo.customer@example.test" && invoice.status !== "paid" && (!invoice.quote?.expiresAt || Date.parse(invoice.quote.expiresAt) > Date.now()));
  if (existing) return existing;
  const { invoice } = await createInvoiceQuote({
    businessName: "Ayo Studio",
    customerName: "Demo Customer",
    customerEmail: "demo.customer@example.test",
    description: "Brand identity sprint",
    amountNgn: "185000",
  }, { demo: true, origin: publicBaseUrl });
  invoice.sentAt = new Date().toISOString();
  invoice.status = "sent";
  await persistInvoice(invoice);
  await store.event(invoice.id, "demo_email_received", invoice.status, { simulated: true });
  return invoice;
}

async function handleDemoInbox(res) {
  try {
    await seedDemoInbox();
    const inboxInvoices = [...invoices.values()]
      .filter((invoice) => invoice.demo && invoice.sentAt)
      .sort((a, b) => Date.parse(b.sentAt || b.createdAt) - Date.parse(a.sentAt || a.createdAt))
      .slice(0, 20);
    return json(res, 200, { simulated: true, emailConfigured: emailProvider === "resend" && Boolean(emailApiKey) && Boolean(emailFrom), invoices: inboxInvoices.map((invoice) => invoicePublic(invoice)), message: "Simulated customer inbox — no email was sent." });
  } catch (error) {
    logFailure("demo_inbox", error);
    return respondError(res, error, "We couldn't load the demo inbox. Please try again.", 503, "INBOX_UNAVAILABLE");
  }
}

async function handleDemo(url, res) {
  const scenario = ["normal", "sol-volatility", "stablecoin-instability"].includes(url.searchParams.get("scenario")) ? url.searchParams.get("scenario") : "normal";
  let snapshot;
  let title = "Normal market conditions";
  let label = "Live CoinGecko data";
  if (scenario === "normal") {
    try {
      snapshot = await getMarketSnapshot();
    } catch {
      return json(res, 503, { code: "MARKET_DATA_UNAVAILABLE", error: "Live CoinGecko market data is unavailable. The normal scenario cannot be shown as current data." });
    }
  } else {
    const simulated = simulatedDemo(scenario);
    snapshot = simulated.snapshot;
    title = simulated.title;
    label = simulated.label;
  }
  const assessment = await assessMarket(snapshot, scenario);
  const amountNgn = 185_000;
  return json(res, 200, {
    scenario,
    title,
    label,
    amountNgn,
    snapshot,
    assessment,
    methods: quoteMethods(amountNgn, snapshot, assessment.available ? assessment : null),
    activity: activityLog(snapshot, assessment, snapshot.simulated),
  });
}

async function handlePaymentIntent(req, res) {
  const body = await readBody(req);
  const quote = quotes.get(String(body.quoteId || ""));
  if (!quote) return json(res, 404, { error: "This quote is no longer available. Create a new invoice." });
  const method = quote.methods.find((item) => item.id === body.method);
  if (!method || !method.available) return json(res, 409, { error: "That payment method is not available for this quote." });
  const idempotencyKey = normalizeRequestKey(body.idempotencyKey || req.headers["idempotency-key"]) || `quote:${quote.quoteId}:method:${method.id}`;
  const existingMemory = [...paymentIntents.values()].find((intent) => intent.idempotencyKey === idempotencyKey);
  const existingRow = existingMemory || await store.findIntentByIdempotencyKey(idempotencyKey);
  if (existingRow) {
    const existingIntent = hydrateIntent(existingRow);
    return json(res, 200, { status: existingIntent.status, paymentIntent: publicIntent(existingIntent) });
  }
  const expirations = [method.expiresAt, quote.expiresAt].filter(Boolean).map((value) => Date.parse(value)).filter(Number.isFinite);
  const methodExpiresAt = expirations.length ? new Date(Math.min(...expirations)).toISOString() : null;
  if (methodExpiresAt && Date.parse(methodExpiresAt) <= Date.now()) return json(res, 409, { error: "This payment quote has expired. Refresh the quote to continue." });
  const invoice = invoices.get(quote.invoiceId);
  if (!invoice) return json(res, 404, { error: "Invoice record not found." });
  const environment = quote.environment || paymentEnvironment;
  const isBank = method.type === "bank";
  if (!isBank && environment !== "demo" && !isPublicKey(solanaMerchantAddress)) return json(res, 503, { error: "The merchant Solana receiving address is not configured." });
  const solanaAsset = isBank ? { mint: null, decimals: 2 } : SOLANA_ASSETS[method.asset];
  const expectedAtomic = atomicAmount(isBank ? invoice.amountNgn : method.amount, solanaAsset.decimals);
  if (expectedAtomic === null || expectedAtomic <= 0n) return json(res, 422, { error: "This invoice is too small to represent as a positive on-chain payment amount." });
  const intent = {
    id: `pi_${randomUUID()}`,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    quoteId: quote.quoteId,
    environment,
    status: "awaiting_payment",
    asset: isBank ? "NGN" : method.asset,
    label: method.label,
    amount: isBank ? invoice.amountNgn : method.amount,
    displayAmount: isBank ? `₦${Math.round(invoice.amountNgn).toLocaleString("en-NG")}` : method.displayAmount,
    decimals: solanaAsset.decimals,
    mint: solanaAsset.mint,
    network: isBank ? "demo" : environment === "devnet" ? "devnet" : solanaNetwork,
    recipient: isBank ? null : environment === "demo" ? "Demo merchant" : solanaMerchantAddress,
    reference: isBank ? null : base58Encode(randomBytes(32)),
    expectedAtomic: expectedAtomic.toString(),
    description: quote.merchant.description,
    createdAt: new Date().toISOString(),
    expiresAt: methodExpiresAt,
    message: isBank ? "Demo bank transfer instructions are ready. No bank payment is being initiated." : environment === "demo" ? "Demo payment ready. No blockchain transaction will be submitted." : "Waiting for a finalized Solana payment.",
    transactionSignature: null,
    receivedAmount: null,
    matchedBy: null,
    checkedSignatures: new Set(),
    idempotencyKey,
  };
  intent.solanaPayUrl = !isBank && environment !== "demo" && isPublicKey(intent.recipient) ? paymentRequestUrl(intent) : null;
  intent.qrDataUrl = intent.solanaPayUrl ? await QRCode.toDataURL(intent.solanaPayUrl, { width: 280, margin: 1, errorCorrectionLevel: "M" }) : null;
  paymentIntents.set(intent.id, intent);
  try {
    await persistIntent(intent);
  } catch (error) {
    paymentIntents.delete(intent.id);
    if (errorClass(error) === "sqlite_error") {
      const duplicate = await store.findIntentByIdempotencyKey(idempotencyKey);
      if (duplicate) {
        const duplicateIntent = hydrateIntent(duplicate);
        return json(res, 200, { status: duplicateIntent.status, paymentIntent: publicIntent(duplicateIntent) });
      }
    }
    throw error;
  }
  if (invoice.status === "pending" || invoice.status === "sent") {
    invoice.status = "awaiting_payment";
    await persistInvoice(invoice);
    await store.event(invoice.id, "payment_intent_created", invoice.status, { intentId: intent.id, environment });
  }
  console.log(`[payment] intent_created id=${intent.id} asset=${intent.asset} network=${intent.network}`);
  return json(res, 200, { status: intent.status, paymentIntent: publicIntent(intent) });
}

async function handlePaymentStatus(url, res) {
  const intent = paymentIntents.get(url.pathname.split("/")[3]);
  if (!intent) return json(res, 404, { error: "Payment intent not found." });
  if (intent.environment !== "demo" && intent.asset !== "NGN") {
    try {
      await verifyPayment(intent);
    } catch (error) {
      intent.message = "Solana verification is temporarily unavailable. Try again shortly.";
      logFailure("payment_scan", error, `intent=${intent.id}`);
    }
  }
  await persistIntent(intent);
  const invoice = await updateInvoiceFromIntent(intent);
  return json(res, 200, { paymentIntent: publicIntent(intent), invoice: invoice ? invoicePublic(invoice, { customer: true }) : null });
}

async function handlePaymentSignature(req, res, intentId) {
  const intent = paymentIntents.get(intentId);
  if (!intent) return json(res, 404, { error: "Payment intent not found." });
  if (intent.environment === "demo" || intent.asset === "NGN") return json(res, 409, { error: "Demo payments do not accept blockchain signatures." });
  const body = await readBody(req);
  const signature = String(body.signature || "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{80,100}$/.test(signature)) return json(res, 400, { error: "Enter a valid Solana transaction signature." });
  await verifyPayment(intent, signature);
  await persistIntent(intent);
  const invoice = await updateInvoiceFromIntent(intent);
  return json(res, 200, { paymentIntent: publicIntent(intent), invoice: invoice ? invoicePublic(invoice, { customer: true }) : null });
}

async function handleSimulatePayment(req, res, intentId) {
  const intent = paymentIntents.get(intentId);
  if (!intent) return json(res, 404, { error: "Payment intent not found." });
  const invoice = invoices.get(intent.invoiceId);
  if (intent.environment !== "demo" || !invoice?.demo) return json(res, 409, { error: "Simulated payments are only available for demo invoices." });
  if (intent.status === "confirmed") return json(res, 200, { paymentIntent: publicIntent(intent), invoice: invoicePublic(invoice, { customer: true }) });
  if (intent.status !== "awaiting_payment") return json(res, 409, { error: "This demo payment is no longer awaiting completion." });
  intent.status = "confirmed";
  intent.receivedAmount = intent.expectedAtomic;
  intent.matchedBy = "demo_simulation";
  intent.message = "Demo payment confirmed. No blockchain transaction was submitted.";
  intent.transactionSignature = null;
  await persistIntent(intent);
  await updateInvoiceFromIntent(intent, "demo_payment_confirmed");
  return json(res, 200, { paymentIntent: publicIntent(intent), invoice: invoicePublic(invoice, { customer: true }) });
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error("Request too large");
  }
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    return {};
  }
}

const mimeTypes = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };

async function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = normalize(join(PUBLIC_DIR, requested));
  if (!filePath.startsWith(PUBLIC_DIR + sep)) return text(res, 403, "Forbidden");
  try {
    await access(filePath);
    const file = await readFile(filePath);
    res.writeHead(200, { "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream", "Content-Length": file.length });
    return res.end(file);
  } catch {
    if (!extname(requested)) {
      const file = await readFile(join(PUBLIC_DIR, "index.html"));
      res.writeHead(200, { "Content-Type": mimeTypes[".html"], "Content-Length": file.length });
      return res.end(file);
    }
    return text(res, 404, "Not found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (req.method === "GET" && url.pathname === "/api/status") return json(res, 200, { environment: paymentEnvironment, coingecko: { configured: Boolean(coinGeckoKey), tier: coinGeckoTier }, ai: { configured: modelCandidates().length > 0, preferred: geminiPreferred, fallbacks: modelCandidates().slice(1).map((model) => model.model) }, solana: await solanaStatus(), email: { configured: emailProvider === "resend" && Boolean(emailApiKey) && Boolean(emailFrom) }, storage: { type: "sqlite", pathConfigured: Boolean(storagePath) }, paymentMonitoring: { enabled: true, intervalSeconds: PAYMENT_MONITOR_INTERVAL_MS / 1000, batchSize: PAYMENT_MONITOR_BATCH_SIZE, running: paymentMonitorState.running, outstandingIntents: outstandingGenuineIntents().length, lastRunAt: paymentMonitorState.lastRunAt, lastError: paymentMonitorState.lastError } });
    if (req.method === "GET" && url.pathname === "/api/auth/status") return handleAuthStatus(req, res);
    if (req.method === "POST" && url.pathname === "/api/auth/login") return await handleAuthLogin(req, res);
    if (req.method === "POST" && url.pathname === "/api/auth/logout") return handleAuthLogout(req, res);
    if (req.method === "GET" && url.pathname === "/api/demo") return await handleDemo(url, res);
    if (req.method === "GET" && url.pathname === "/api/demo/inbox") return await handleDemoInbox(res);
    if (req.method === "POST" && url.pathname === "/api/demo/shop-quote") return await handleDemoShopQuote(req, res);
    if (req.method === "POST" && url.pathname === "/api/demo/scenario-quote") return await handleDemoScenarioQuote(req, res);
    if (req.method === "GET" && url.pathname === "/api/invoices") return await handleInvoices(req, res);
    if (req.method === "GET" && url.pathname.startsWith("/api/invoices/share/")) return await handleSharedInvoice(url, res);
    if (req.method === "POST" && url.pathname.startsWith("/api/invoices/share/") && url.pathname.endsWith("/refresh")) return await handleRefreshSharedInvoice(req, res, url.pathname.split("/")[4]);
    if (req.method === "POST" && /^\/api\/invoices\/[^/]+\/send$/.test(url.pathname)) return await handleSendInvoice(req, res, url.pathname.split("/")[3]);
    if (req.method === "POST" && url.pathname === "/api/quote") return await handleQuote(req, res);
    if (req.method === "POST" && url.pathname === "/api/payment-intent") return await handlePaymentIntent(req, res);
    if (req.method === "GET" && /^\/api\/payment-intent\/[^/]+\/status$/.test(url.pathname)) return await handlePaymentStatus(url, res);
    if (req.method === "POST" && /^\/api\/payment-intent\/[^/]+\/verify-signature$/.test(url.pathname)) return await handlePaymentSignature(req, res, url.pathname.split("/")[3]);
    if (req.method === "POST" && /^\/api\/payment-intent\/[^/]+\/simulate$/.test(url.pathname)) return await handleSimulatePayment(req, res, url.pathname.split("/")[3]);
    if (req.method === "GET") return await serveStatic(req, res, url);
    return json(res, 405, { error: "Method not allowed" });
  } catch (error) {
    logFailure("server", error);
    return respondError(res, error, "We couldn't complete that request. Please try again.", 500, "REQUEST_FAILED");
  }
});

try {
  await store.init();
  await restorePersistentState();
  startPaymentMonitor();
  server.listen(PORT, () => console.log(`NairaBridge running at http://localhost:${PORT} environment=${paymentEnvironment}`));
} catch (error) {
  logFailure("storage_startup", error);
  process.exitCode = 1;
}
