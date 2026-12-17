import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  BANK_CACHE_TTL_MS,
  BANK_CONSENT_NOTICE_DAYS,
  BANK_DAILY_READ_LIMIT,
  BANK_DATA_FENCE,
  BANK_DATA_KEPT,
  BANK_DEFAULT_REDIRECT_URL,
  BANK_MAX_CONSENT_DAYS,
  type BankAppPrepareResponse,
  type BankAppSaveInput,
  type BankAspsp,
  type BankAspspsResponse,
  type BankLinkFinishInput,
  type BankLinkStartInput,
  type BankLinkStartResponse,
  type BankPsuType,
} from "@shared/bank";
import type { ForgeSignInState } from "@shared/forges";
import {
  type IntegrationClientView,
  type IntegrationView,
  SIGN_IN_WAIT_MS,
} from "@shared/integrations";
import { z } from "zod";
import type {
  IntegrationActionSpec,
  IntegrationAnswer,
  IntegrationBinding,
  IntegrationConnection,
} from "../../binding";
import type { IntegrationKeys } from "../../secrets";
import {
  ENABLE_BANKING_BROKER,
  type EnableBankingBrokerResponse,
  enableBankingSecretBroker,
} from "./broker";
import { generateEnableBankingKeyAndCert } from "./cert";
import {
  type BankAccountCache,
  type BankAccountRecord,
  BankAppStore,
  type BankBalanceItem,
  BankCacheStore,
  type BankConnectionRecord,
  BankConnectionsStore,
  type BankTransactionItem,
} from "./store";

/**
 * Read-only Bank accounts integration over Enable Banking
 * (docs/integrations.md, "Banks"): one row per linked bank, using the person's
 * own Enable Banking application with its RSA private key kept inside Secrets
 * as a hidden entry and used only through the `enable-banking` signIn broker.
 */

// i18n-exempt: the Secrets entry's name, kept with the entry, as Google's is
const KEY_LABEL = "Enable Banking key";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CONSENT_SECONDS = BANK_MAX_CONSENT_DAYS * 24 * 60 * 60;
const NOTICE_WINDOW_MS = BANK_CONSENT_NOTICE_DAYS * DAY_MS;
const MAX_TRANSACTION_PAGES = 25;

// i18n-exempt: served to model and internal refusals stay English
const NO_SECRETS =
  "Bank accounts keep their signing key in Secrets, which this computer does not offer.";
// i18n-exempt: served to model and internal refusals stay English
const SECRETS_LOCKED =
  "Bank accounts wait for Secrets, which is locked, not set up or cannot open now. Unlock or set it up in Settings -> Secrets.";
// i18n-exempt: served to model and internal refusals stay English
const APP_NOT_SET_UP =
  "Set up your Enable Banking application in Settings -> Integrations before linking a bank.";
// i18n-exempt: served to model and internal refusals stay English
const CONSENT_EXPIRED =
  "This bank consent has expired. Sign in again in Settings -> Integrations to renew read-only access.";

export type BankIntegrationOptions = {
  root: string;
  keys: IntegrationKeys;
  baseUrl: string;
  now: () => number;
  changed: () => void;
  fetch?: typeof fetch;
};

type PendingLink = {
  linkId: string;
  bank: string;
  country: string;
  psuType: BankPsuType;
  state: string;
  redirectUrl: string;
  createdAt: number;
  rowId?: string;
};

const accountsInputSchema = z.strictObject({});

const balancesInputSchema = z.strictObject({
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

const transactionsInputSchema = z.strictObject({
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
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Force a live fetch when the short cache is still fresh (counts against the 4/day budget).",
    ),
});

// i18n-exempt: action labels and descriptions served to models stay English
const BANK_ACTIONS: readonly IntegrationActionSpec[] = [
  {
    name: "accounts",
    label: "List linked bank accounts",
    effect: "reads",
    description:
      "List the accounts linked on this bank connection, with account type (personal or business), currency, IBAN, consent expiry, and cache status.",
    input: accountsInputSchema,
  },
  {
    name: "balances",
    label: "Read bank balances",
    effect: "reads",
    description:
      "Read account balances from the short local cache or fetch live within the 4-reads-per-day per-account budget, stating cache age.",
    input: balancesInputSchema,
  },
  {
    name: "transactions",
    label: "Read bank transactions",
    effect: "reads",
    description:
      "Read account transactions with optional date range, status filter and paging from the local cache or live within the 4-reads-per-day per-account budget, stating cache age.",
    input: transactionsInputSchema,
  },
];

function slugifyBank(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "account";
}

function nextBankRowId(bank: string, existing: readonly BankConnectionRecord[]): string {
  const taken = new Set(existing.map((r) => r.id));
  const base = `bank-${slugifyBank(bank)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base.slice(0, 42)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `bank-${randomBytes(4).toString("hex")}`;
}

function isValidHttpsUrl(raw: string): boolean {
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

function extractString(value: unknown): string | undefined {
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

function parseSessionAccounts(raw: unknown, fallbackPsuType: BankPsuType): BankAccountRecord[] {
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

function parseBalances(body: unknown): BankBalanceItem[] {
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

function parseTransactionsPage(body: unknown): {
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
    items.push({
      key: entryReference ? `ref:${entryReference}` : transactionFingerprint(base),
      ...base,
    });
  }
  return { items, continuationKey };
}

function mergeTransactions(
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

function recentReads(timestamps: readonly number[], nowMs: number): number[] {
  const cutoff = nowMs - DAY_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

function cacheAge(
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

export type BankIntegrationBinding = IntegrationBinding & {
  prepareApp(): Promise<BankAppPrepareResponse>;
  saveApp(input: BankAppSaveInput): Promise<void>;
  listAspsps(country?: string): Promise<BankAspspsResponse>;
  startLink(input: BankLinkStartInput): Promise<BankLinkStartResponse>;
  finishLink(input: BankLinkFinishInput): Promise<{ id: string }>;
  cancelLink(linkId?: string): void;
  rowViewOf(id: string): IntegrationView["bank"];
};

export function bankIntegration(options: BankIntegrationOptions): BankIntegrationBinding {
  const appStore = new BankAppStore(options.root);
  const connectionsStore = new BankConnectionsStore(options.root);
  const cacheStore = new BankCacheStore(options.root);
  const pendingLinks = new Map<string, PendingLink>();
  const aspspConsentCap = new Map<string, number>();

  options.keys.registerBroker(
    enableBankingSecretBroker({
      baseUrl: options.baseUrl,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      now: options.now,
    }),
  );

  function effectiveHealth(record: BankConnectionRecord): ForgeSignInState {
    if (options.now() >= record.validUntil) return "needs_reauth";
    return record.health;
  }

  function updateRecord(
    id: string,
    mutate: (record: BankConnectionRecord) => BankConnectionRecord,
  ): BankConnectionRecord | undefined {
    const all = connectionsStore.read();
    const idx = all.findIndex((r) => r.id === id);
    if (idx === -1) return undefined;
    const updated = mutate(all[idx] as BankConnectionRecord);
    all[idx] = updated;
    connectionsStore.write(all);
    options.changed();
    return updated;
  }

  async function callEnableBanking(input: {
    method: "GET" | "POST" | "DELETE";
    path: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
    reason: string;
  }): Promise<EnableBankingBrokerResponse> {
    if (!options.keys.shown()) throw new Error(NO_SECRETS);
    const app = appStore.read();
    if (!app?.appId) throw new Error(APP_NOT_SET_UP);
    const used = await options.keys.use({
      id: randomUUID(),
      broker: ENABLE_BANKING_BROKER,
      reason: input.reason,
      input: {
        keyRef: app.keyRef,
        appId: app.appId,
        method: input.method,
        path: input.path,
        ...(input.query ? { query: input.query } : {}),
        ...(input.body ? { body: input.body as Record<string, string> } : {}),
      },
    });
    if (used.state === "unavailable") throw new Error(SECRETS_LOCKED);
    if (used.state !== "completed" || !used.result) {
      throw new Error(`Enable Banking request could not run (${used.state}).`);
    }
    return used.result as EnableBankingBrokerResponse;
  }

  function pruneExpiredPending(): void {
    const cutoff = options.now() - SIGN_IN_WAIT_MS;
    for (const [id, item] of pendingLinks) {
      if (item.createdAt < cutoff) pendingLinks.delete(id);
    }
  }

  function accountSummary(
    record: BankConnectionRecord,
    account: BankAccountRecord,
    cache: BankAccountCache | undefined,
  ) {
    const nowMs = options.now();
    const used = recentReads(cache?.readTimestamps ?? [], nowMs);
    const newestFetch = Math.max(cache?.balancesFetchedAt ?? 0, cache?.transactionsFetchedAt ?? 0);
    return {
      id: account.stableId,
      name: account.name,
      iban: account.iban ?? null,
      currency: account.currency,
      account_type: account.accountType,
      cash_account_type: account.cashAccountType ?? null,
      consent_valid_until: new Date(record.validUntil).toISOString(),
      ...cacheAge(newestFetch > 0 ? newestFetch : undefined, nowMs),
      reads_used_today: used.length,
      reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - used.length),
    };
  }

  function selectAccounts(record: BankConnectionRecord, selector?: string): BankAccountRecord[] {
    if (!selector) return record.accounts;
    const match = record.accounts.find(
      (a) => a.stableId === selector || a.uid === selector || a.iban === selector,
    );
    if (!match) {
      throw new Error(
        `No linked account matched "${selector}". Run accounts to list linked accounts.`,
      );
    }
    return [match];
  }

  function markReauthIfAuthError(recordId: string, status: number): void {
    if (status === 401 || status === 403) {
      updateRecord(recordId, (r) => ({ ...r, health: "needs_reauth" }));
    }
  }

  async function readBalances(
    record: BankConnectionRecord,
    input: z.infer<typeof balancesInputSchema>,
  ): Promise<IntegrationAnswer> {
    const nowMs = options.now();
    const expired = nowMs >= record.validUntil || record.health === "needs_reauth";
    const targets = selectAccounts(record, input.account);
    const cacheMap = cacheStore.read();
    const results: Record<string, unknown>[] = [];
    let cacheDirty = false;

    for (const account of targets) {
      const entry: BankAccountCache = cacheMap[account.stableId] ?? { readTimestamps: [] };
      const used = recentReads(entry.readTimestamps, nowMs);
      const fresh =
        entry.balances !== undefined &&
        entry.balancesFetchedAt !== undefined &&
        nowMs - entry.balancesFetchedAt < BANK_CACHE_TTL_MS &&
        !input.refresh;

      if (fresh) {
        results.push({
          account_id: account.stableId,
          name: account.name,
          iban: account.iban ?? null,
          account_type: account.accountType,
          balances: entry.balances,
          from_cache: true,
          ...cacheAge(entry.balancesFetchedAt, nowMs),
          reads_used_today: used.length,
          reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - used.length),
        });
        continue;
      }

      if (expired) {
        if (entry.balances !== undefined) {
          results.push({
            account_id: account.stableId,
            name: account.name,
            iban: account.iban ?? null,
            account_type: account.accountType,
            balances: entry.balances,
            from_cache: true,
            stale: true,
            note: CONSENT_EXPIRED,
            ...cacheAge(entry.balancesFetchedAt, nowMs),
            reads_used_today: used.length,
            reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - used.length),
          });
          continue;
        }
        return { text: CONSENT_EXPIRED, refused: "refused" };
      }

      if (used.length >= BANK_DAILY_READ_LIMIT) {
        const oldest = Math.min(...used);
        const nextRefreshAt = new Date(oldest + DAY_MS).toISOString();
        if (entry.balances !== undefined) {
          results.push({
            account_id: account.stableId,
            name: account.name,
            iban: account.iban ?? null,
            account_type: account.accountType,
            balances: entry.balances,
            from_cache: true,
            stale: true,
            budget_exhausted: true,
            next_refresh_at: nextRefreshAt,
            ...cacheAge(entry.balancesFetchedAt, nowMs),
            reads_used_today: used.length,
            reads_remaining_today: 0,
          });
          continue;
        }
        return {
          // i18n-exempt: refusal served to model
          text: `Daily unattended read limit (${BANK_DAILY_READ_LIMIT} per 24 hours) reached for ${account.name}. Next live read is available after ${nextRefreshAt}.`,
          refused: "refused",
        };
      }

      // Reserve the daily read slot before calling Enable Banking.
      entry.readTimestamps = [...used, nowMs];
      cacheMap[account.stableId] = entry;
      cacheStore.write(cacheMap);

      const response = await callEnableBanking({
        method: "GET",
        path: `/accounts/${account.uid}/balances`,
        // i18n-exempt: internal broker reason
        reason: `Read balances for ${record.bank}`,
      });
      if (!response.ok) {
        markReauthIfAuthError(record.id, response.status);
        return {
          text:
            response.status === 401 || response.status === 403
              ? CONSENT_EXPIRED
              : // i18n-exempt: refusal served to model
                `Enable Banking refused balances (status ${response.status}).`,
          refused: "refused",
        };
      }
      const balances = parseBalances(response.body);
      entry.balances = balances;
      entry.balancesFetchedAt = nowMs;
      cacheMap[account.stableId] = entry;
      cacheDirty = true;
      results.push({
        account_id: account.stableId,
        name: account.name,
        iban: account.iban ?? null,
        account_type: account.accountType,
        balances,
        from_cache: false,
        ...cacheAge(nowMs, nowMs),
        reads_used_today: entry.readTimestamps.length,
        reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - entry.readTimestamps.length),
      });
    }

    if (cacheDirty) cacheStore.write(cacheMap);
    return {
      text: JSON.stringify(
        { bank: record.bank, country: record.country, accounts: results },
        null,
        2,
      ),
    };
  }

  async function readTransactions(
    record: BankConnectionRecord,
    input: z.infer<typeof transactionsInputSchema>,
  ): Promise<IntegrationAnswer> {
    const nowMs = options.now();
    const expired = nowMs >= record.validUntil || record.health === "needs_reauth";
    const targets = selectAccounts(record, input.account);
    const cacheMap = cacheStore.read();
    const collected: { account: BankAccountRecord; tx: BankTransactionItem }[] = [];
    const meta: Record<string, unknown>[] = [];
    let cacheDirty = false;

    for (const account of targets) {
      const entry: BankAccountCache = cacheMap[account.stableId] ?? { readTimestamps: [] };
      const used = recentReads(entry.readTimestamps, nowMs);
      const fresh =
        entry.transactions !== undefined &&
        entry.transactionsFetchedAt !== undefined &&
        nowMs - entry.transactionsFetchedAt < BANK_CACHE_TTL_MS &&
        !input.refresh;

      if (fresh) {
        for (const tx of entry.transactions ?? []) collected.push({ account, tx });
        meta.push({
          account_id: account.stableId,
          from_cache: true,
          ...cacheAge(entry.transactionsFetchedAt, nowMs),
          reads_used_today: used.length,
          reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - used.length),
        });
        continue;
      }

      if (expired) {
        if (entry.transactions !== undefined) {
          for (const tx of entry.transactions) collected.push({ account, tx });
          meta.push({
            account_id: account.stableId,
            from_cache: true,
            stale: true,
            note: CONSENT_EXPIRED,
            ...cacheAge(entry.transactionsFetchedAt, nowMs),
            reads_used_today: used.length,
            reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - used.length),
          });
          continue;
        }
        return { text: CONSENT_EXPIRED, refused: "refused" };
      }

      if (used.length >= BANK_DAILY_READ_LIMIT) {
        const oldest = Math.min(...used);
        const nextRefreshAt = new Date(oldest + DAY_MS).toISOString();
        if (entry.transactions !== undefined) {
          for (const tx of entry.transactions) collected.push({ account, tx });
          meta.push({
            account_id: account.stableId,
            from_cache: true,
            stale: true,
            budget_exhausted: true,
            next_refresh_at: nextRefreshAt,
            ...cacheAge(entry.transactionsFetchedAt, nowMs),
            reads_used_today: used.length,
            reads_remaining_today: 0,
          });
          continue;
        }
        return {
          // i18n-exempt: refusal served to model
          text: `Daily unattended read limit (${BANK_DAILY_READ_LIMIT} per 24 hours) reached for ${account.name}. Next live read is available after ${nextRefreshAt}.`,
          refused: "refused",
        };
      }

      entry.readTimestamps = [...used, nowMs];
      cacheMap[account.stableId] = entry;
      cacheStore.write(cacheMap);

      const fetched: BankTransactionItem[] = [];
      const seenKeys = new Set<string>();
      let continuationKey: string | null = null;
      for (let pageIndex = 0; pageIndex < MAX_TRANSACTION_PAGES; pageIndex++) {
        const query: Record<string, string> = {};
        if (input.date_from) query.date_from = input.date_from;
        if (input.date_to) query.date_to = input.date_to;
        if (continuationKey) query.continuation_key = continuationKey;
        else if (!entry.transactions?.length && !input.date_from) query.strategy = "longest";
        const response = await callEnableBanking({
          method: "GET",
          path: `/accounts/${account.uid}/transactions`,
          query,
          // i18n-exempt: internal broker reason
          reason: `Read transactions for ${record.bank}`,
        });
        if (!response.ok) {
          markReauthIfAuthError(record.id, response.status);
          return {
            text:
              response.status === 401 || response.status === 403
                ? CONSENT_EXPIRED
                : // i18n-exempt: refusal served to model
                  `Enable Banking refused transactions (status ${response.status}).`,
            refused: "refused",
          };
        }
        const parsed = parseTransactionsPage(response.body);
        fetched.push(...parsed.items);
        if (!parsed.continuationKey) break;
        if (seenKeys.has(parsed.continuationKey)) {
          throw new Error("Enable Banking returned a repeating continuation key.");
        }
        seenKeys.add(parsed.continuationKey);
        continuationKey = parsed.continuationKey;
      }

      entry.transactions = mergeTransactions(entry.transactions, fetched);
      entry.transactionsFetchedAt = nowMs;
      cacheMap[account.stableId] = entry;
      cacheDirty = true;
      for (const tx of entry.transactions) collected.push({ account, tx });
      meta.push({
        account_id: account.stableId,
        from_cache: false,
        ...cacheAge(nowMs, nowMs),
        reads_used_today: entry.readTimestamps.length,
        reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - entry.readTimestamps.length),
      });
    }

    if (cacheDirty) cacheStore.write(cacheMap);

    const filtered = collected
      .filter(({ tx }) => {
        const date = tx.bookingDate ?? tx.valueDate ?? tx.transactionDate ?? "";
        if (input.date_from && date && date < input.date_from) return false;
        if (input.date_to && date && date > input.date_to) return false;
        if (input.status && tx.status.toUpperCase() !== input.status.toUpperCase()) return false;
        return true;
      })
      .sort((a, b) => {
        const da = a.tx.bookingDate ?? a.tx.valueDate ?? a.tx.transactionDate ?? "";
        const db = b.tx.bookingDate ?? b.tx.valueDate ?? b.tx.transactionDate ?? "";
        return db.localeCompare(da) || a.tx.key.localeCompare(b.tx.key);
      });

    const total = filtered.length;
    const start = (input.page - 1) * input.page_size;
    const slice = filtered.slice(start, start + input.page_size).map(({ account, tx }) => ({
      account_id: account.stableId,
      account_name: account.name,
      booking_date: tx.bookingDate ?? null,
      value_date: tx.valueDate ?? null,
      transaction_date: tx.transactionDate ?? null,
      status: tx.status,
      credit_debit_indicator: tx.creditDebitIndicator,
      amount: tx.amount,
      currency: tx.currency,
      entry_reference: tx.entryReference ?? null,
      reference_number: tx.referenceNumber ?? null,
      counterparty_name: tx.counterpartyName ?? null,
      counterparty_iban: tx.counterpartyIban ?? null,
      remittance_information: tx.remittanceInformation,
      bank_transaction_code: tx.bankTransactionCode ?? null,
    }));

    return {
      text: JSON.stringify(
        {
          bank: record.bank,
          country: record.country,
          total,
          page: input.page,
          page_size: input.page_size,
          has_more: start + slice.length < total,
          accounts: meta,
          transactions: slice,
        },
        null,
        2,
      ),
    };
  }

  return {
    kind: "bank",
    many: true,
    fence: BANK_DATA_FENCE,
    kept: BANK_DATA_KEPT,

    client(): IntegrationClientView {
      const app = appStore.read();
      return { kept: Boolean(app?.appId) };
    },

    saved(): boolean {
      return connectionsStore.present();
    },

    connections(): IntegrationConnection[] {
      const nowMs = options.now();
      return connectionsStore.read().map((record) => {
        const renewingSoon =
          record.validUntil > nowMs && record.validUntil - nowMs <= NOTICE_WINDOW_MS;
        return {
          id: record.id,
          name: record.bank,
          account: `${record.psuType} · ${record.accounts.length} ${record.accounts.length === 1 ? "account" : "accounts"}`,
          health: effectiveHealth(record),
          signIn: true,
          bank: {
            bank: record.bank,
            country: record.country,
            psuType: record.psuType,
            validUntil: record.validUntil,
            ...(renewingSoon ? { renewingSoon: true } : {}),
          },
          actions: BANK_ACTIONS,
        };
      });
    },

    rowViewOf(id: string): IntegrationView["bank"] {
      const record = connectionsStore.read().find((r) => r.id === id);
      if (!record) return undefined;
      const nowMs = options.now();
      const renewingSoon =
        record.validUntil > nowMs && record.validUntil - nowMs <= NOTICE_WINDOW_MS;
      return {
        bank: record.bank,
        country: record.country,
        psuType: record.psuType,
        validUntil: record.validUntil,
        ...(renewingSoon ? { renewingSoon: true } : {}),
      };
    },

    async prepareApp(): Promise<BankAppPrepareResponse> {
      if (!options.keys.shown()) throw new Error(NO_SECRETS);
      const existing = appStore.read();
      if (existing) {
        return {
          certificate: existing.certificatePem,
          redirectUrl: existing.redirectUrl,
          ...(existing.appId ? { appId: existing.appId } : {}),
        };
      }
      const { privateKeyPem, certificatePem } = generateEnableBankingKeyAndCert(options.now);
      const keyRef = await options.keys.keepHidden({
        label: KEY_LABEL,
        value: privateKeyPem,
      });
      if (!keyRef) throw new Error(SECRETS_LOCKED);
      appStore.write({
        keyRef,
        certificatePem,
        redirectUrl: BANK_DEFAULT_REDIRECT_URL,
      });
      options.changed();
      return {
        certificate: certificatePem,
        redirectUrl: BANK_DEFAULT_REDIRECT_URL,
      };
    },

    async saveApp(input: BankAppSaveInput): Promise<void> {
      if (!options.keys.shown()) throw new Error(NO_SECRETS);
      const existing = appStore.read();
      if (!existing) {
        throw new Error("Generate the Enable Banking key in Settings first.");
      }
      const redirectUrl =
        input.redirectUrl?.trim() || existing.redirectUrl || BANK_DEFAULT_REDIRECT_URL;
      if (!isValidHttpsUrl(redirectUrl)) {
        throw new Error("The Enable Banking redirect address must be an https:// address.");
      }
      appStore.write({
        ...existing,
        appId: input.appId.trim(),
        redirectUrl,
      });
      options.changed();
    },

    async listAspsps(country = "NL"): Promise<BankAspspsResponse> {
      const normalized = country.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(normalized)) {
        throw new Error("Country must be a two-letter ISO code such as NL.");
      }
      const response = await callEnableBanking({
        method: "GET",
        path: "/aspsps",
        query: { country: normalized },
        // i18n-exempt: internal broker reason
        reason: `List banks available in ${normalized} on Enable Banking`,
      });
      if (!response.ok) {
        throw new Error(`Enable Banking refused bank listing (status ${response.status}).`);
      }
      const rawList =
        response.body && typeof response.body === "object" && !Array.isArray(response.body)
          ? (response.body as Record<string, unknown>).aspsps
          : undefined;
      if (!Array.isArray(rawList)) {
        throw new Error("Enable Banking returned an unreadable bank list.");
      }
      const banks: BankAspsp[] = [];
      for (const entry of rawList) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const obj = entry as Record<string, unknown>;
        const name = extractString(obj.name);
        const entryCountry = extractString(obj.country)?.toUpperCase();
        if (!name || !entryCountry || !/^[A-Z]{2}$/.test(entryCountry)) continue;
        const rawTypes = Array.isArray(obj.psu_types) ? obj.psu_types : [];
        const psuTypes = rawTypes.filter(
          (t): t is BankPsuType => t === "personal" || t === "business",
        );
        if (psuTypes.length === 0) continue;
        const rawMax =
          typeof obj.maximum_consent_validity === "number" &&
          Number.isFinite(obj.maximum_consent_validity) &&
          obj.maximum_consent_validity > 0
            ? Math.floor(obj.maximum_consent_validity)
            : MAX_CONSENT_SECONDS;
        const maxConsentValidity = Math.min(rawMax, MAX_CONSENT_SECONDS);
        const bic = extractString(obj.bic);
        aspspConsentCap.set(`${entryCountry}:${name}`, maxConsentValidity);
        banks.push({
          name,
          country: entryCountry,
          ...(bic ? { bic } : {}),
          psuTypes,
          maxConsentValidity,
        });
      }
      banks.sort((a, b) => a.name.localeCompare(b.name));
      return { banks };
    },

    async startLink(input: BankLinkStartInput): Promise<BankLinkStartResponse> {
      pruneExpiredPending();
      const app = appStore.read();
      if (!app?.appId) throw new Error(APP_NOT_SET_UP);
      const capSeconds = Math.min(
        aspspConsentCap.get(`${input.country}:${input.bank}`) ?? MAX_CONSENT_SECONDS,
        MAX_CONSENT_SECONDS,
      );
      const validUntilIso = new Date(options.now() + capSeconds * 1000).toISOString();
      const state = randomBytes(24).toString("base64url");
      const linkId = randomBytes(16).toString("base64url");

      const response = await callEnableBanking({
        method: "POST",
        path: "/auth",
        body: {
          access: { valid_until: validUntilIso },
          aspsp: { name: input.bank, country: input.country },
          state,
          redirect_url: app.redirectUrl,
          psu_type: input.psuType,
        },
        reason: `Start read-only bank link for ${input.bank}`,
      });
      if (!response.ok) {
        throw new Error(`Enable Banking refused bank authorization (status ${response.status}).`);
      }
      const url =
        response.body && typeof response.body === "object" && !Array.isArray(response.body)
          ? extractString((response.body as Record<string, unknown>).url)
          : undefined;
      if (!url) throw new Error("Enable Banking returned no authorization address.");
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error("Enable Banking returned an invalid authorization address.");
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Enable Banking returned an unsupported authorization address.");
      }

      pendingLinks.set(linkId, {
        linkId,
        bank: input.bank,
        country: input.country,
        psuType: input.psuType,
        state,
        redirectUrl: app.redirectUrl,
        createdAt: options.now(),
        ...(input.rowId ? { rowId: input.rowId } : {}),
      });
      return { linkId, url, redirectUrl: app.redirectUrl };
    },

    async finishLink(input: BankLinkFinishInput): Promise<{ id: string }> {
      pruneExpiredPending();
      const pending = pendingLinks.get(input.linkId);
      if (!pending) {
        throw new Error("That bank link is no longer waiting. Start linking again.");
      }
      let returned: URL;
      let expected: URL;
      try {
        returned = new URL(input.address.trim());
        expected = new URL(pending.redirectUrl);
      } catch {
        throw new Error(
          "That is not the address your browser ended on. Copy the whole address from the address bar.",
        );
      }
      if (returned.origin !== expected.origin || returned.pathname !== expected.pathname) {
        throw new Error(
          "The pasted address does not match your registered Enable Banking redirect address.",
        );
      }
      const errors = returned.searchParams.getAll("error");
      if (errors.length > 0) {
        pendingLinks.delete(input.linkId);
        throw new Error("The bank returned an error and did not approve access.");
      }
      const states = returned.searchParams.getAll("state");
      if (states.length !== 1 || states[0] !== pending.state) {
        throw new Error("The pasted address does not match this linking attempt.");
      }
      const codes = returned.searchParams.getAll("code").filter((c) => c.trim().length > 0);
      if (codes.length !== 1) {
        throw new Error("The pasted address is missing the bank authorization code.");
      }
      const code = codes[0] as string;

      const response = await callEnableBanking({
        method: "POST",
        path: "/sessions",
        body: { code },
        reason: `Finish read-only bank link for ${pending.bank}`,
      });
      pendingLinks.delete(input.linkId);
      if (!response.ok) {
        throw new Error(`Enable Banking refused the bank session (status ${response.status}).`);
      }
      if (!response.body || typeof response.body !== "object" || Array.isArray(response.body)) {
        throw new Error("Enable Banking returned an unreadable session response.");
      }
      const body = response.body as Record<string, unknown>;
      const sessionId = extractString(body.session_id);
      if (!sessionId) throw new Error("Enable Banking returned no session id.");

      const returnedAspsp =
        body.aspsp && typeof body.aspsp === "object" && !Array.isArray(body.aspsp)
          ? (body.aspsp as Record<string, unknown>)
          : undefined;
      const returnedBank = extractString(returnedAspsp?.name);
      const returnedCountry = extractString(returnedAspsp?.country)?.toUpperCase();
      if (
        (returnedBank && returnedBank !== pending.bank) ||
        (returnedCountry && returnedCountry !== pending.country)
      ) {
        // Best-effort cleanup of mismatched session before refusing.
        await callEnableBanking({
          method: "DELETE",
          path: `/sessions/${sessionId}`,
          // i18n-exempt: internal broker reason
          reason: "End mismatched Enable Banking session",
        }).catch(() => undefined);
        throw new Error("The returned bank session did not match the bank you selected.");
      }

      const accounts = parseSessionAccounts(body.accounts, pending.psuType);
      if (accounts.length === 0) {
        await callEnableBanking({
          method: "DELETE",
          path: `/sessions/${sessionId}`,
          // i18n-exempt: internal broker reason
          reason: "End empty Enable Banking session",
        }).catch(() => undefined);
        throw new Error(
          "The bank session returned no accounts. In Enable Banking's free restricted mode, make sure the account is linked to your application in the Enable Banking Control Panel.",
        );
      }

      const accessObj =
        body.access && typeof body.access === "object" && !Array.isArray(body.access)
          ? (body.access as Record<string, unknown>)
          : undefined;
      const parsedValidUntil =
        typeof accessObj?.valid_until === "string" ? Date.parse(accessObj.valid_until) : Number.NaN;
      const maxValidUntil = options.now() + MAX_CONSENT_SECONDS * 1000;
      const validUntil = Number.isFinite(parsedValidUntil)
        ? Math.min(parsedValidUntil, maxValidUntil)
        : maxValidUntil;

      const all = connectionsStore.read();
      const existingIndex = pending.rowId ? all.findIndex((r) => r.id === pending.rowId) : -1;
      let id: string;
      if (existingIndex !== -1) {
        const previous = all[existingIndex] as BankConnectionRecord;
        id = previous.id;
        all[existingIndex] = {
          ...previous,
          sessionId,
          validUntil,
          health: "ok",
          linkedAt: options.now(),
          accounts,
        };
      } else {
        id = nextBankRowId(pending.bank, all);
        all.push({
          id,
          bank: pending.bank,
          country: pending.country,
          psuType: pending.psuType,
          sessionId,
          validUntil,
          health: "ok",
          linkedAt: options.now(),
          accounts,
        });
      }
      connectionsStore.write(all);
      options.changed();
      return { id };
    },

    cancelLink(linkId?: string): void {
      if (linkId) pendingLinks.delete(linkId);
      else pendingLinks.clear();
    },

    async check(id: string): Promise<void> {
      const record = connectionsStore.read().find((r) => r.id === id);
      if (!record) return;
      if (options.now() >= record.validUntil) {
        updateRecord(id, (r) => ({ ...r, health: "needs_reauth" }));
        return;
      }
      try {
        const response = await callEnableBanking({
          method: "GET",
          path: `/sessions/${record.sessionId}`,
          // i18n-exempt: internal broker reason
          reason: `Check bank session health for ${record.bank}`,
        });
        const nextHealth: ForgeSignInState = response.ok
          ? "ok"
          : response.status === 401 || response.status === 403 || response.status === 404
            ? "needs_reauth"
            : "unavailable";
        updateRecord(id, (r) => ({ ...r, health: nextHealth }));
      } catch {
        updateRecord(id, (r) => ({ ...r, health: "unavailable" }));
      }
    },

    async remove(id: string): Promise<void> {
      const all = connectionsStore.read();
      const target = all.find((r) => r.id === id);
      if (!target) return;
      // Best-effort end of the Enable Banking session before removing locally.
      await callEnableBanking({
        method: "DELETE",
        path: `/sessions/${target.sessionId}`,
        // i18n-exempt: internal broker reason
        reason: `End Enable Banking session for ${target.bank}`,
      }).catch(() => undefined);

      const remaining = all.filter((r) => r.id !== id);
      if (remaining.length > 0) {
        connectionsStore.write(remaining);
      } else {
        connectionsStore.remove();
      }
      cacheStore.deleteAccounts(target.accounts.map((a) => a.stableId));

      // When no bank rows remain, forget the hidden RSA key in Secrets and app metadata.
      if (remaining.length === 0) {
        const app = appStore.read();
        if (app?.keyRef) {
          await options.keys.forgetHidden(app.keyRef).catch(() => false);
        }
        appStore.remove();
        cacheStore.remove();
      }
      options.changed();
    },

    async call(id: string, action: string, input: unknown): Promise<IntegrationAnswer> {
      const record = connectionsStore.read().find((r) => r.id === id);
      if (!record) {
        // i18n-exempt: refusal served to model
        return { text: "This bank connection no longer exists.", refused: "refused" };
      }
      if (action === "accounts") {
        const cacheMap = cacheStore.read();
        return {
          text: JSON.stringify(
            {
              bank: record.bank,
              country: record.country,
              consent_valid_until: new Date(record.validUntil).toISOString(),
              health: effectiveHealth(record),
              accounts: record.accounts.map((account) =>
                accountSummary(record, account, cacheMap[account.stableId]),
              ),
            },
            null,
            2,
          ),
        };
      }
      if (action === "balances") {
        return readBalances(record, balancesInputSchema.parse(input));
      }
      if (action === "transactions") {
        return readTransactions(record, transactionsInputSchema.parse(input));
      }
      // i18n-exempt: refusal served to model
      return { text: `Unknown bank action: ${action}`, refused: "invalid" };
    },
  };
}
