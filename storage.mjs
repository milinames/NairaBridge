import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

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
  }

  async command(sql, jsonOutput = false) {
    const args = ["-batch"];
    if (jsonOutput) args.push("-json");
    args.push(this.filePath, sql);
    const result = await execFileAsync("sqlite3", args, { maxBuffer: 8 * 1024 * 1024 });
    return result.stdout.trim();
  }

  async init() {
    await mkdir(dirname(this.filePath), { recursive: true });
    await this.command(`
      PRAGMA journal_mode = WAL;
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
        paid_at TEXT,
        paid_intent_id TEXT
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

  async saveInvoice(invoice) {
    const sql = `INSERT INTO invoices (
      id, invoice_number, share_token, merchant_name, customer_name, customer_email,
      description, amount_ngn, status, quote_id, quote_json, demo, created_at,
      updated_at, sent_at, paid_at, paid_intent_id
    ) VALUES (
      ${sqlValue(invoice.id)}, ${sqlValue(invoice.invoiceNumber)}, ${sqlValue(invoice.shareToken)},
      ${sqlValue(invoice.merchantName)}, ${sqlValue(invoice.customerName)}, ${sqlValue(invoice.customerEmail)},
      ${sqlValue(invoice.description)}, ${Number(invoice.amountNgn)}, ${sqlValue(invoice.status)},
      ${sqlValue(invoice.quoteId)}, ${sqlValue(jsonValue(invoice.quote))}, ${invoice.demo ? 1 : 0},
      ${sqlValue(invoice.createdAt)}, ${sqlValue(invoice.updatedAt)}, ${sqlValue(invoice.sentAt)},
      ${sqlValue(invoice.paidAt)}, ${sqlValue(invoice.paidIntentId)}
    ) ON CONFLICT(id) DO UPDATE SET
      invoice_number=excluded.invoice_number, share_token=excluded.share_token,
      merchant_name=excluded.merchant_name, customer_name=excluded.customer_name,
      customer_email=excluded.customer_email, description=excluded.description,
      amount_ngn=excluded.amount_ngn, status=excluded.status, quote_id=excluded.quote_id,
      quote_json=excluded.quote_json, demo=excluded.demo, updated_at=excluded.updated_at,
      sent_at=excluded.sent_at, paid_at=excluded.paid_at, paid_intent_id=excluded.paid_intent_id;`;
    await this.command(sql);
  }

  async saveIntent(intent) {
    const sql = `INSERT INTO payment_intents (
      id, invoice_id, quote_id, environment, status, asset, label, amount, decimals,
      mint, network, recipient, reference, expected_atomic, description, created_at,
      expires_at, message, transaction_signature, received_atomic, matched_by,
      checked_signatures_json, qr_data_url, solana_pay_url
    ) VALUES (
      ${sqlValue(intent.id)}, ${sqlValue(intent.invoiceId)}, ${sqlValue(intent.quoteId)},
      ${sqlValue(intent.environment)}, ${sqlValue(intent.status)}, ${sqlValue(intent.asset)},
      ${sqlValue(intent.label)}, ${Number(intent.amount)}, ${Number(intent.decimals)},
      ${sqlValue(intent.mint)}, ${sqlValue(intent.network)}, ${sqlValue(intent.recipient)},
      ${sqlValue(intent.reference)}, ${sqlValue(intent.expectedAtomic)}, ${sqlValue(intent.description)},
      ${sqlValue(intent.createdAt)}, ${sqlValue(intent.expiresAt)}, ${sqlValue(intent.message)},
      ${sqlValue(intent.transactionSignature)}, ${sqlValue(intent.receivedAmount)}, ${sqlValue(intent.matchedBy)},
      ${sqlValue(jsonValue([...intent.checkedSignatures]))}, ${sqlValue(intent.qrDataUrl)}, ${sqlValue(intent.solanaPayUrl)}
    ) ON CONFLICT(id) DO UPDATE SET
      status=excluded.status, message=excluded.message, transaction_signature=excluded.transaction_signature,
      received_atomic=excluded.received_atomic, matched_by=excluded.matched_by,
      checked_signatures_json=excluded.checked_signatures_json, qr_data_url=excluded.qr_data_url,
      solana_pay_url=excluded.solana_pay_url;`;
    await this.command(sql);
  }

  async event(invoiceId, type, status, detail = {}) {
    await this.command(`INSERT INTO invoice_events (invoice_id, type, status, detail_json, created_at)
      VALUES (${sqlValue(invoiceId)}, ${sqlValue(type)}, ${sqlValue(status)}, ${sqlValue(jsonValue(detail))}, ${sqlValue(new Date().toISOString())});`);
  }
}
