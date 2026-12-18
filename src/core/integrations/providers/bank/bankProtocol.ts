import { createHash, randomBytes } from "node:crypto";
import type { BankPsuType } from "@shared/bank";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_NAME_MAX } from "@shared/integrations";
import { z } from "zod";
import type { IntegrationActionSpec } from "../../binding";
import type {
  BankAccountRecord,
  BankBalanceItem,
  BankConnectionRecord,
  BankCoveredRange,
  BankTransactionItem,
} from "./store";

export const BANK_DAY_MS = 24 * 60 * 60 * 1000;

export const accountsInputSchema = z.strictObject({});

export const balancesInputSchema = z.strictObject({
  account: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe(
      "Optional account id or IBAN from accounts; omit to read every account at this bank.",
    ),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Force a live fetch when the short cache is still fresh (counts against the 4/day budget).",
    ),
});

export const transactionsInputSchema = z.strictObject({
  account: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe(
      "Optional account id or IBAN from accounts; omit to read every account at this bank.",
    ),
  date_from: z
    .string()
    // i18n-exempt: schema validation message served to model
    .regex(/^\d{4}-\d{2}-\d{2}$/, "date_from must be YYYY-MM-DD")
    .optional()
    .describe("Include transactions on or after this date (YYYY-MM-DD)."),
  date_to: z
    .string()
    // i18n-exempt: schema validation message served to model
    .regex(/^\d{4}-\d{2}-\d{2}$/, "date_to must be YYYY-MM-DD")
    .optional()
    .describe("Include transactions on or before this date (YYYY-MM-DD)."),
  status: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe("Optional transaction status filter (e.g. BOOK, PDNG)."),
  page: z.number().int().min(1).default(1).describe("1-based page number."),
  page_size: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("Transactions per page (1-200)."),
  continuation_key: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe("Optional provider continuation_key returned by a previous incomplete read."),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Force a live fetch when the short cache is still fresh (counts against the 4/day budget).",
    ),
});

export function bankActions(): readonly IntegrationActionSpec[] {
  return [
    {
      name: "accounts",
      label: m.integrationsBankActionAccounts(),
      effect: "reads",
      // i18n-exempt: model-facing action description stays English
      description:
        "List the accounts linked on this bank connection, with account type (personal or business), currency, IBAN, consent expiry, and cache status.",
      input: accountsInputSchema,
    },
    {
      name: "balances",
      label: m.integrationsBankActionBalances(),
      effect: "reads",
      // i18n-exempt: model-facing action description stays English
      description:
        "Read account balances from the short local cache or fetch live within the 4-reads-per-day per-account budget, stating cache age.",
      input: balancesInputSchema,
    },
    {
      name: "transactions",
      label: m.integrationsBankActionTransactions(),
      effect: "reads",
      // i18n-exempt: model-facing action description stays English
      description:
        "Read account transactions with optional date range, status filter and paging from the local cache or live within the 4-reads-per-day per-account budget, stating cache age.",
      input: transactionsInputSchema,
    },
  ];
}

function slugifyBank(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "account";
}

export function nextBankRowId(bank: string, existing: readonly BankConnectionRecord[]): string {
  const taken = new Set(existing.map((r) => r.id));
  const base = `bank-${slugifyBank(bank)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base.slice(0, 42)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `bank-${randomBytes(4).toString("hex")}`;
}

export function nextBankRowName(bank: string, existing: readonly BankConnectionRecord[]): string {
  const taken = new Set(existing.map((r) => (r.name ?? r.bank).trim().toLowerCase()));
  const base = bank.trim().slice(0, INTEGRATION_NAME_MAX).trimEnd() || m.integrationsBankChip();
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n++) {
    const suffix = ` ${n}`;
    const candidate = `${base.slice(0, INTEGRATION_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  const suffix = ` ${randomBytes(2).toString("hex")}`;
  return `${base.slice(0, INTEGRATION_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
}

export function isValidHttpsUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function parseAccountType(usage: unknown, fallback: BankPsuType): BankPsuType {
  if (usage === "ORGA") return "business";
  if (usage === "PRIV") return "personal";
  return fallback;
}

export function extractString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function extractName(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const name = (value as Record<string, unknown>).name;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return null;
}

function extractIban(value: unknown): string | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const iban = (value as Record<string, unknown>).iban;
    if (typeof iban === "string" && iban.trim()) return iban.trim();
  }
  return null;
}

export function parseSessionAccounts(
  raw: unknown,
  fallbackPsuType: BankPsuType,
): BankAccountRecord[] {
  if (!Array.isArray(raw)) return [];
  const accounts: BankAccountRecord[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const uid = extractString(obj.uid);
    if (!uid) continue;
    const accountId =
      obj.account_id && typeof obj.account_id === "object" && !Array.isArray(obj.account_id)
        ? (obj.account_id as Record<string, unknown>)
        : undefined;
    const iban = extractString(accountId?.iban);
    const currency = extractString(obj.currency) ?? "EUR";
    const name = extractString(obj.name) ?? iban ?? uid;
    const identificationHash = extractString(obj.identification_hash);
    const stableId = identificationHash ?? (iban ? `${iban}:${currency}` : uid);
    const cashAccountType = extractString(obj.cash_account_type);
    accounts.push({
      stableId,
      uid,
      ...(iban ? { iban } : {}),
      name,
      currency,
      accountType: parseAccountType(obj.usage, fallbackPsuType),
      ...(cashAccountType ? { cashAccountType } : {}),
    });
  }
  return accounts;
}

export function parseBalances(body: unknown): BankBalanceItem[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Enable Banking returned an unreadable balances response.");
  }
  const list = (body as Record<string, unknown>).balances;
  if (!Array.isArray(list)) {
    throw new Error("Enable Banking returned no balances list.");
  }
  const items: BankBalanceItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const amountObj =
      obj.balance_amount &&
      typeof obj.balance_amount === "object" &&
      !Array.isArray(obj.balance_amount)
        ? (obj.balance_amount as Record<string, unknown>)
        : undefined;
    const amount = extractString(amountObj?.amount);
    const currency = extractString(amountObj?.currency);
    if (!amount || !currency) continue;
    const name = extractString(obj.name);
    items.push({
      ...(name ? { name } : {}),
      balanceType: extractString(obj.balance_type) ?? "UNKNOWN",
      amount,
      currency,
      referenceDate: typeof obj.reference_date === "string" ? obj.reference_date : null,
      lastChangeDateTime:
        typeof obj.last_change_date_time === "string" ? obj.last_change_date_time : null,
    });
  }
  return items;
}

function transactionFingerprint(tx: Omit<BankTransactionItem, "key">): string {
  // Never include transaction_id or status so pending->booked transitions dedupe cleanly.
  const parts = [
    tx.bookingDate ?? "",
    tx.valueDate ?? "",
    tx.creditDebitIndicator,
    tx.amount,
    tx.currency,
    tx.referenceNumber ?? "",
    tx.counterpartyName ?? "",
    tx.counterpartyIban ?? "",
    tx.remittanceInformation.join("|"),
  ];
  return `fp:${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 24)}`;
}

export function parseTransactionsPage(
  body: unknown,
  occurrenceCounts: Map<string, number>,
): {
  items: BankTransactionItem[];
  continuationKey: string | null;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Enable Banking returned an unreadable transactions response.");
  }
  const obj = body as Record<string, unknown>;
  const list = obj.transactions;
  if (!Array.isArray(list)) {
    throw new Error("Enable Banking returned no transactions list.");
  }
  const continuationKey =
    typeof obj.continuation_key === "string" && obj.continuation_key.length > 0
      ? obj.continuation_key
      : null;
  const items: BankTransactionItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const amountObj =
      row.transaction_amount &&
      typeof row.transaction_amount === "object" &&
      !Array.isArray(row.transaction_amount)
        ? (row.transaction_amount as Record<string, unknown>)
        : undefined;
    const amount = extractString(amountObj?.amount);
    const currency = extractString(amountObj?.currency);
    if (!amount || !currency) continue;
    const creditDebitIndicator = extractString(row.credit_debit_indicator) ?? "DBIT";
    const isCredit = creditDebitIndicator === "CRDT";
    const counterpartyName = isCredit ? extractName(row.debtor) : extractName(row.creditor);
    const counterpartyIban = isCredit
      ? extractIban(row.debtor_account)
      : extractIban(row.creditor_account);
    const remRaw = row.remittance_information;
    const remittanceInformation = Array.isArray(remRaw)
      ? remRaw.filter((line): line is string => typeof line === "string" && line.length > 0)
      : [];
    const btc =
      row.bank_transaction_code &&
      typeof row.bank_transaction_code === "object" &&
      !Array.isArray(row.bank_transaction_code)
        ? extractString((row.bank_transaction_code as Record<string, unknown>).code)
        : undefined;
    const entryReference = extractString(row.entry_reference) ?? null;
    const transactionId = extractString(row.transaction_id) ?? null;
    const base: Omit<BankTransactionItem, "key"> = {
      entryReference,
      bookingDate: typeof row.booking_date === "string" ? row.booking_date : null,
      valueDate: typeof row.value_date === "string" ? row.value_date : null,
      transactionDate: typeof row.transaction_date === "string" ? row.transaction_date : null,
      status: extractString(row.status) ?? "BOOK",
      creditDebitIndicator,
      amount,
      currency,
      referenceNumber: typeof row.reference_number === "string" ? row.reference_number : null,
      remittanceInformation,
      counterpartyName,
      counterpartyIban,
      bankTransactionCode: btc ?? null,
    };
    const stableKey = entryReference
      ? `ref:${entryReference}`
      : transactionId
        ? `txid:${transactionId}`
        : transactionFingerprint(base);
    const seen = occurrenceCounts.get(stableKey) ?? 0;
    occurrenceCounts.set(stableKey, seen + 1);
    items.push({
      key: seen === 0 ? stableKey : `${stableKey}#${seen}`,
      ...base,
    });
  }
  return { items, continuationKey };
}

export function rangeCovers(
  range: BankCoveredRange,
  from: string | undefined,
  to: string | undefined,
): boolean {
  const fromOk = range.from === null || (from !== undefined && range.from <= from);
  const toOk = range.to === null || (to !== undefined && range.to >= to);
  return fromOk && toOk;
}

export function accountIdentityOf(record: BankConnectionRecord): string {
  const ids = record.accounts
    .map((entry) => entry.stableId)
    .sort()
    .join(",");
  return `bank:${createHash("sha256").update(`${record.psuType}:${ids}`).digest("hex").slice(0, 24)}`;
}

export function effectiveDeadline(record: BankConnectionRecord): number | null {
  return record.validUntil ?? record.maxValidUntil ?? null;
}

export function mergeTransactions(
  existing: readonly BankTransactionItem[] | undefined,
  fetched: readonly BankTransactionItem[],
): BankTransactionItem[] {
  const byKey = new Map<string, BankTransactionItem>();
  // Keep booked history; replace pending rows with the latest snapshot.
  for (const item of existing ?? []) {
    if (item.status !== "PDNG") byKey.set(item.key, item);
  }
  for (const item of fetched) byKey.set(item.key, item);
  return [...byKey.values()].sort((a, b) => {
    const da = a.bookingDate ?? a.valueDate ?? a.transactionDate ?? "";
    const db = b.bookingDate ?? b.valueDate ?? b.transactionDate ?? "";
    return db.localeCompare(da) || a.key.localeCompare(b.key);
  });
}

export function recentReads(timestamps: readonly number[], nowMs: number): number[] {
  const cutoff = nowMs - BANK_DAY_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

export function cacheAge(
  fetchedAt: number | undefined,
  nowMs: number,
): {
  cached_at: string | null;
  cache_age_seconds: number | null;
} {
  if (fetchedAt === undefined) return { cached_at: null, cache_age_seconds: null };
  return {
    cached_at: new Date(fetchedAt).toISOString(),
    cache_age_seconds: Math.max(0, Math.floor((nowMs - fetchedAt) / 1000)),
  };
}
