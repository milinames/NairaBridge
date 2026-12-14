import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const execFileAsync = promisify(execFile);

function sqlValue(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${String(value).replace(/\0/g, "").replaceAll("'", "''")}'`;
}

function jsonValue(value) {
  return JSON.stringify(value ?? null);
}

export class SQLiteStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.writeQueue = Promise.resolve();
  }

  async command(sql, jsonOutput = false) {
    let lastError;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const result = await execFileAsync("sqlite3", ["-batch", ...(jsonOutput ? ["-json"] : []), "-cmd", ".timeout 5000", "-cmd", "PRAGMA foreign_keys=ON", this.filePath, sql], {
          maxBuffer: 8 * 1024 * 1024,
          env: process.env,
        });
        return result.stdout.trim();
      } catch (error) {
        lastError = error;
        const detail = `${error?.stderr || ""} ${error?.message || ""}`.toLowerCase();
        const retryable = detail.includes("database is locked") || detail.includes("database table is locked") || detail.includes("busy");
        if (!retryable || attempt === 4) throw error;
        await delay(50 * (2 ** attempt));
      }
    }
    throw lastError;
  }

  async write(sql) {
    const operation = this.writeQueue
      .catch(() => {})
      .then(() => this.command(sql));
    this.writeQueue = operation;
    return operation;
  }

  async init() {
    await mkdir(dirname(this.filePath), { recursive: true });
    await this.command(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        invoice_number TEXT NOT NULL UNIQUE,
        share_token TEXT NOT NULL UNIQUE,
        merchant_name TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_email TEXT NOT NULL,
        description TEXT NOT NULL,
        amount_ngn REAL NOT NULL,
        status TEXT NOT NULL,
        quote_id TEXT,
        quote_json TEXT,
        demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_at TEXT,
        email_status TEXT NOT NULL DEFAULT 'not_sent',
        email_provider TEXT,
        email_message_id TEXT,
        email_accepted_at TEXT,
        email_last_error TEXT,
        paid_at TEXT,
        paid_intent_id TEXT,
        checkout_attempt_id TEXT
      );
      CREATE TABLE IF NOT EXISTS payment_intents (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL,
        quote_id TEXT NOT NULL,
        environment TEXT NOT NULL,
        status TEXT NOT NULL,
        asset TEXT NOT NULL,
        label TEXT NOT NULL,
        amount REAL NOT NULL,
        decimals INTEGER NOT NULL,
        mint TEXT,
        network TEXT NOT NULL,
        recipient TEXT,
        reference TEXT,
        expected_atomic TEXT,
        description TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        message TEXT,
        transaction_signature TEXT,
        received_atomic TEXT,
        matched_by TEXT,
        checked_signatures_json TEXT NOT NULL DEFAULT '[]',
        qr_data_url TEXT,
        solana_pay_url TEXT,
        idempotency_key TEXT,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS payment_transaction_signature_idx
        ON payment_intents(transaction_signature)
        WHERE transaction_signature IS NOT NULL AND status = 'confirmed';
      CREATE TABLE IF NOT EXISTS invoice_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id TEXT NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        detail_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id)
      );
    `);
    const invoiceColumns = await this.command("PRAGMA table_info(invoices);", true);
    const invoiceColumnNames = new Set(JSON.parse(invoiceColumns || "[]").map((column) => column.name));
    const invoiceMigrations = [
      ["checkout_attempt_id", "TEXT"],
      ["email_status", "TEXT NOT NULL DEFAULT 'not_sent'"],
      ["email_provider", "TEXT"],
      ["email_message_id", "TEXT"],
      ["email_accepted_at", "TEXT"],
      ["email_last_error", "TEXT"],
    ];
    for (const [column, definition] of invoiceMigrations) {
      if (invoiceColumnNames.has(column)) continue;
      try {
        await this.write(`ALTER TABLE invoices ADD COLUMN ${column} ${definition};`);
      } catch (error) {
        if (!String(error?.stderr || error?.message || "").toLowerCase().includes("duplicate column")) throw error;
      }
    }
    const intentColumns = await this.command("PRAGMA table_info(payment_intents);", true);
    if (!JSON.parse(intentColumns || "[]").some((column) => column.name === "idempotency_key")) {
      try {
        await this.write("ALTER TABLE payment_intents ADD COLUMN idempotency_key TEXT;");
      } catch (error) {
        if (!String(error?.stderr || error?.message || "").toLowerCase().includes("duplicate column")) throw error;
      }
    }
    await this.write(`
      CREATE UNIQUE INDEX IF NOT EXISTS invoices_checkout_attempt_idx
        ON invoices(checkout_attempt_id)
        WHERE checkout_attempt_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS payment_intents_idempotency_idx
        ON payment_intents(idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `);
  }

  async loadState() {
    const invoiceText = await this.command("SELECT * FROM invoices ORDER BY created_at DESC;", true);
    const intentText = await this.command("SELECT * FROM payment_intents ORDER BY created_at ASC;", true);
    const eventText = await this.command("SELECT * FROM invoice_events ORDER BY id ASC;", true);
    return {
      invoices: invoiceText ? JSON.parse(invoiceText) : [],
      intents: intentText ? JSON.parse(intentText) : [],
      events: eventText ? JSON.parse(eventText) : [],
    };
  }

  async findInvoiceByCheckoutAttempt(checkoutAttemptId) {
    if (!checkoutAttemptId) return null;
    const text = await this.command(`SELECT * FROM invoices WHERE checkout_attempt_id = ${sqlValue(checkoutAttemptId)} LIMIT 1;`, true);
    const rows = text ? JSON.parse(text) : [];
    return rows[0] || null;
  }

  async findIntentByIdempotencyKey(idempotencyKey) {
    if (!idempotencyKey) return null;
    const text = await this.command(`SELECT * FROM payment_intents WHERE idempotency_key = ${sqlValue(idempotencyKey)} LIMIT 1;`, true);
    const rows = text ? JSON.parse(text) : [];
    return rows[0] || null;
  }

  async saveInvoice(invoice) {
    const sql = `INSERT INTO invoices (
      id, invoice_number, share_token, merchant_name, customer_name, customer_email,
      description, amount_ngn, status, quote_id, quote_json, demo, created_at,
      updated_at, sent_at, email_status, email_provider, email_message_id,
      email_accepted_at, email_last_error, paid_at, paid_intent_id, checkout_attempt_id
    ) VALUES (
      ${sqlValue(invoice.id)}, ${sqlValue(invoice.invoiceNumber)}, ${sqlValue(invoice.shareToken)},
      ${sqlValue(invoice.merchantName)}, ${sqlValue(invoice.customerName)}, ${sqlValue(invoice.customerEmail)},
      ${sqlValue(invoice.description)}, ${Number(invoice.amountNgn)}, ${sqlValue(invoice.status)},
      ${sqlValue(invoice.quoteId)}, ${sqlValue(jsonValue(invoice.quote))}, ${invoice.demo ? 1 : 0},
      ${sqlValue(invoice.createdAt)}, ${sqlValue(invoice.updatedAt)}, ${sqlValue(invoice.sentAt)},
      ${sqlValue(invoice.emailStatus || "not_sent")}, ${sqlValue(invoice.emailProvider)},
      ${sqlValue(invoice.emailMessageId)}, ${sqlValue(invoice.emailAcceptedAt)},
      ${sqlValue(invoice.emailLastError)},
      ${sqlValue(invoice.paidAt)}, ${sqlValue(invoice.paidIntentId)}, ${sqlValue(invoice.checkoutAttemptId)}
    ) ON CONFLICT(id) DO UPDATE SET
      invoice_number=excluded.invoice_number, share_token=excluded.share_token,
      merchant_name=excluded.merchant_name, customer_name=excluded.customer_name,
      customer_email=excluded.customer_email, description=excluded.description,
      amount_ngn=excluded.amount_ngn, status=excluded.status, quote_id=excluded.quote_id,
      quote_json=excluded.quote_json, demo=excluded.demo, updated_at=excluded.updated_at,
      sent_at=excluded.sent_at, email_status=excluded.email_status,
      email_provider=excluded.email_provider, email_message_id=excluded.email_message_id,
      email_accepted_at=excluded.email_accepted_at, email_last_error=excluded.email_last_error,
      paid_at=excluded.paid_at, paid_intent_id=excluded.paid_intent_id,
      checkout_attempt_id=excluded.checkout_attempt_id;`;
    await this.write(sql);
  }

  async saveIntent(intent) {
    const sql = `INSERT INTO payment_intents (
      id, invoice_id, quote_id, environment, status, asset, label, amount, decimals,
      mint, network, recipient, reference, expected_atomic, description, created_at,
      expires_at, message, transaction_signature, received_atomic, matched_by,
      checked_signatures_json, qr_data_url, solana_pay_url, idempotency_key
    ) VALUES (
      ${sqlValue(intent.id)}, ${sqlValue(intent.invoiceId)}, ${sqlValue(intent.quoteId)},
      ${sqlValue(intent.environment)}, ${sqlValue(intent.status)}, ${sqlValue(intent.asset)},
      ${sqlValue(intent.label)}, ${Number(intent.amount)}, ${Number(intent.decimals)},
      ${sqlValue(intent.mint)}, ${sqlValue(intent.network)}, ${sqlValue(intent.recipient)},
      ${sqlValue(intent.reference)}, ${sqlValue(intent.expectedAtomic)}, ${sqlValue(intent.description)},
      ${sqlValue(intent.createdAt)}, ${sqlValue(intent.expiresAt)}, ${sqlValue(intent.message)},
      ${sqlValue(intent.transactionSignature)}, ${sqlValue(intent.receivedAmount)}, ${sqlValue(intent.matchedBy)},
      ${sqlValue(jsonValue([...intent.checkedSignatures]))}, ${sqlValue(intent.qrDataUrl)}, ${sqlValue(intent.solanaPayUrl)}
      , ${sqlValue(intent.idempotencyKey)}
    ) ON CONFLICT(id) DO UPDATE SET
      status=excluded.status, message=excluded.message, transaction_signature=excluded.transaction_signature,
      received_atomic=excluded.received_atomic, matched_by=excluded.matched_by,
      checked_signatures_json=excluded.checked_signatures_json, qr_data_url=excluded.qr_data_url,
      solana_pay_url=excluded.solana_pay_url, idempotency_key=excluded.idempotency_key;`;
    await this.write(sql);
  }

  async event(invoiceId, type, status, detail = {}) {
    await this.write(`INSERT INTO invoice_events (invoice_id, type, status, detail_json, created_at)
      VALUES (${sqlValue(invoiceId)}, ${sqlValue(type)}, ${sqlValue(status)}, ${sqlValue(jsonValue(detail))}, ${sqlValue(new Date().toISOString())});`);
  }
}
