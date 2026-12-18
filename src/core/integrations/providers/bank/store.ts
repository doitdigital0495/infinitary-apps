import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bankPsuTypeSchema } from "@shared/bank";
import { forgeSignInStateSchema } from "@shared/forges";
import { integrationIdSchema, integrationNameSchema } from "@shared/integrations";
import { z } from "zod";

/**
 * Saved state for the Bank accounts integration (docs/integrations.md, "Banks"):
 * - `bank-app.json` (0600): the person's Enable Banking app id, redirect URL,
 *   public certificate PEM, and the Secrets reference of the private key (never
 *   the private key itself).
 * - `bank.json` (0600): one record per linked bank row (session id, consent
 *   validity, health, and linked accounts).
 * - `bank-cache.json` (0600): short-lived per-account balances, transaction
 *   history, and rolling 24-hour read timestamps.
 */

const APP_FILE = "bank-app.json";
const CONNECTIONS_FILE = "bank.json";
const CACHE_FILE = "bank-cache.json";

const bankAppRecordSchema = z
  .object({
    keyRef: z.string().min(1).max(64),
    certificatePem: z.string().min(1).max(16_384),
    redirectUrl: z.string().min(1).max(512),
    appId: z.string().min(1).max(256).optional(),
    /** Enable Banking session IDs whose DELETE failed and must be retried before forgetting keyRef. */
    pendingRevocations: z.array(z.string().min(1).max(256)).default([]),
    /** Session IDs for an in-progress Remove (never renewal), so restart drops any lingering row. */
    pendingRemovals: z.array(z.string().min(1).max(256)).default([]),
    /** True when all bank rows and revocations are done, but forgetHidden(keyRef) failed and must be retried. */
    pendingKeyForget: z.boolean().default(false),
  })
  .strict();
export type BankAppRecord = z.infer<typeof bankAppRecordSchema>;

const bankAccountRecordSchema = z
  .object({
    /** Stable key across consent renewals: identification_hash, else iban+currency, else uid. */
    stableId: z.string().min(1).max(256),
    /** Current Enable Banking account uid for this session. */
    uid: z.string().min(1).max(256),
    iban: z.string().min(1).max(64).optional(),
    name: z.string().min(1).max(200),
    currency: z.string().min(1).max(16),
    accountType: bankPsuTypeSchema,
    cashAccountType: z.string().min(1).max(64).optional(),
  })
  .strict();
export type BankAccountRecord = z.infer<typeof bankAccountRecordSchema>;

const bankConnectionRecordSchema = z
  .object({
    id: integrationIdSchema,
    /** Clean default display name (e.g. "PayPal", "PayPal 2"); older records omit it and fall back to `bank`. */
    name: integrationNameSchema.optional(),
    bank: z.string().min(1).max(200),
    country: z.string().regex(/^[A-Z]{2}$/),
    psuType: bankPsuTypeSchema,
    sessionId: z.string().min(1).max(256),
    validUntil: z.number().nullable(),
    /** Requested bank-specific consent ceiling (enforced even if the bank omits valid_until). */
    maxValidUntil: z.number().optional(),
    /** Bank's verified maximum_consent_validity in seconds from /aspsps at link time. */
    aspspMaxConsentSeconds: z.number().int().positive().optional(),
    health: forgeSignInStateSchema,
    linkedAt: z.number(),
    accounts: z.array(bankAccountRecordSchema),
  })
  .strict();
export type BankConnectionRecord = z.infer<typeof bankConnectionRecordSchema>;

const bankBalanceItemSchema = z
  .object({
    name: z.string().optional(),
    balanceType: z.string(),
    amount: z.string(),
    currency: z.string(),
    referenceDate: z.string().nullable().optional(),
    lastChangeDateTime: z.string().nullable().optional(),
  })
  .strict();
export type BankBalanceItem = z.infer<typeof bankBalanceItemSchema>;

const bankTransactionItemSchema = z
  .object({
    key: z.string().min(1),
    entryReference: z.string().nullable().optional(),
    bookingDate: z.string().nullable().optional(),
    valueDate: z.string().nullable().optional(),
    transactionDate: z.string().nullable().optional(),
    status: z.string(),
    creditDebitIndicator: z.string(),
    amount: z.string(),
    currency: z.string(),
    referenceNumber: z.string().nullable().optional(),
    remittanceInformation: z.array(z.string()),
    counterpartyName: z.string().nullable().optional(),
    counterpartyIban: z.string().nullable().optional(),
    bankTransactionCode: z.string().nullable().optional(),
    /** When this transaction was fetched into the local cache (used for 30-day expiry). */
    fetchedAt: z.number().optional(),
  })
  .strict();
export type BankTransactionItem = z.infer<typeof bankTransactionItemSchema>;

const bankCoveredRangeSchema = z
  .object({
    from: z.string().nullable(),
    to: z.string().nullable(),
    fetchedAt: z.number(),
  })
  .strict();
export type BankCoveredRange = z.infer<typeof bankCoveredRangeSchema>;

const bankAccountCacheSchema = z
  .object({
    balances: z.array(bankBalanceItemSchema).optional(),
    balancesFetchedAt: z.number().optional(),
    transactions: z.array(bankTransactionItemSchema).optional(),
    transactionsFetchedAt: z.number().optional(),
    coveredRanges: z.array(bankCoveredRangeSchema).default([]),
    readTimestamps: z.array(z.number()),
  })
  .strict();
export type BankAccountCache = z.infer<typeof bankAccountCacheSchema>;

const bankCacheFileSchema = z.record(z.string(), bankAccountCacheSchema);
export type BankCacheMap = z.infer<typeof bankCacheFileSchema>;

function writePrivateJson(root: string, fileName: string, data: unknown): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, fileName);
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

function filePresent(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export class BankAppStore {
  constructor(readonly root: string) {}

  read(): BankAppRecord | undefined {
    let raw: string;
    try {
      raw = readFileSync(join(this.root, APP_FILE), "utf8");
    } catch {
      return undefined;
    }
    try {
      return bankAppRecordSchema.parse(JSON.parse(raw));
    } catch {
      console.warn("[integrations] the Enable Banking app file could not be read; showing none");
      return undefined;
    }
  }

  write(record: BankAppRecord): void {
    writePrivateJson(this.root, APP_FILE, record);
  }

  remove(): void {
    rmSync(join(this.root, APP_FILE), { force: true });
  }
}

export class BankConnectionsStore {
  constructor(readonly root: string) {}

  read(): BankConnectionRecord[] {
    let raw: string;
    try {
      raw = readFileSync(join(this.root, CONNECTIONS_FILE), "utf8");
    } catch {
      return [];
    }
    try {
      return z.array(bankConnectionRecordSchema).parse(JSON.parse(raw));
    } catch {
      console.warn("[integrations] the bank connections file could not be read; showing none");
      return [];
    }
  }

  present(): boolean {
    return filePresent(join(this.root, CONNECTIONS_FILE));
  }

  write(records: readonly BankConnectionRecord[]): void {
    writePrivateJson(this.root, CONNECTIONS_FILE, records);
  }

  remove(): void {
    rmSync(join(this.root, CONNECTIONS_FILE), { force: true });
  }
}

export class BankCacheStore {
  constructor(readonly root: string) {}

  read(): BankCacheMap {
    let raw: string;
    try {
      raw = readFileSync(join(this.root, CACHE_FILE), "utf8");
    } catch {
      return {};
    }
    try {
      return bankCacheFileSchema.parse(JSON.parse(raw));
    } catch {
      console.warn("[integrations] the bank cache file could not be read; starting empty");
      return {};
    }
  }

  write(cache: BankCacheMap): void {
    writePrivateJson(this.root, CACHE_FILE, cache);
  }

  /**
   * Clear cached balances, transactions, and range coverage for removed accounts
   * while preserving their 24-hour `readTimestamps` so immediately relinking the
   * same account cannot spend a second daily read budget.
   */
  deleteAccounts(stableIds: readonly string[]): void {
    if (stableIds.length === 0) return;
    const current = this.read();
    let changed = false;
    for (const id of stableIds) {
      const entry = current[id];
      if (!entry) continue;
      if (entry.readTimestamps.length > 0) {
        current[id] = { coveredRanges: [], readTimestamps: entry.readTimestamps };
      } else {
        delete current[id];
      }
      changed = true;
    }
    if (changed) this.write(current);
  }

  /**
   * Clear all cached balances, transactions, and range coverage (e.g. when the
   * captain clicks Delete under Settings -> Integrations -> Data) while keeping
   * 24-hour read-budget timestamps intact so the provider rate limit still holds.
   */
  clearCachedData(): void {
    const current = this.read();
    let changed = false;
    for (const [id, entry] of Object.entries(current)) {
      if (
        entry.balances !== undefined ||
        entry.balancesFetchedAt !== undefined ||
        entry.transactions !== undefined ||
        entry.transactionsFetchedAt !== undefined ||
        entry.coveredRanges.length > 0
      ) {
        current[id] = { coveredRanges: [], readTimestamps: entry.readTimestamps };
        changed = true;
      }
    }
    if (changed) this.write(current);
  }

  /**
   * Expire cached balances and transactions older than `maxAgeMs` (30 days,
   * matching `BANK_DATA_KEPT.days`) while preserving recent read-budget timestamps.
   */
  pruneExpired(nowMs: number, maxAgeMs: number): void {
    const cutoff = nowMs - maxAgeMs;
    const readCutoff = nowMs - 24 * 60 * 60 * 1000;
    const current = this.read();
    let changed = false;
    for (const [id, entry] of Object.entries(current)) {
      const next: BankAccountCache = { ...entry };
      if (entry.balancesFetchedAt !== undefined && entry.balancesFetchedAt <= cutoff) {
        delete next.balances;
        delete next.balancesFetchedAt;
        changed = true;
      }
      if (entry.transactions !== undefined) {
        const kept = entry.transactions.filter(
          (tx) => (tx.fetchedAt ?? entry.transactionsFetchedAt ?? 0) > cutoff,
        );
        if (kept.length !== entry.transactions.length) {
          changed = true;
          if (kept.length > 0) {
            next.transactions = kept;
          } else {
            delete next.transactions;
            delete next.transactionsFetchedAt;
          }
        }
      }
      if (entry.transactionsFetchedAt !== undefined && entry.transactionsFetchedAt <= cutoff) {
        delete next.transactionsFetchedAt;
        changed = true;
      }
      const keptRanges = entry.coveredRanges.filter((r) => r.fetchedAt > cutoff);
      if (keptRanges.length !== entry.coveredRanges.length) {
        next.coveredRanges = keptRanges;
        changed = true;
      }
      const keptReads = entry.readTimestamps.filter((ts) => ts > readCutoff);
      if (keptReads.length !== entry.readTimestamps.length) {
        next.readTimestamps = keptReads;
        changed = true;
      }
      const hasData =
        next.balances !== undefined ||
        next.transactions !== undefined ||
        next.coveredRanges.length > 0 ||
        next.readTimestamps.length > 0;
      if (!hasData) {
        delete current[id];
        changed = true;
      } else {
        current[id] = next;
      }
    }
    if (changed) this.write(current);
  }

  remove(): void {
    rmSync(join(this.root, CACHE_FILE), { force: true });
  }
}
