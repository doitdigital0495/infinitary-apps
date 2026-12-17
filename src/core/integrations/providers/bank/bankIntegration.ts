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
import * as m from "@shared/i18n/messages.generated";
import { type IntegrationClientView, SIGN_IN_WAIT_MS } from "@shared/integrations";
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
  type BankCoveredRange,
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
const CACHE_RETENTION_MS = BANK_DATA_KEPT.days * DAY_MS;
const MAX_TRANSACTION_PAGES = 25;
const TIMER_STEP_MS = 2_147_483_647;

// i18n-exempt: refusal served to model stays English
const CONSENT_EXPIRED =
  "This bank consent has expired. Sign in again in Settings -> Integrations to renew read-only access.";

export type BankIntegrationOptions = {
  root: string;
  keys: IntegrationKeys;
  baseUrl: string;
  /** Test-only composition flag permitting a local HTTP loopback stand-in. */
  allowLoopbackBaseUrl?: boolean;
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
  requestedValidUntil: number;
  createdAt: number;
  rowId?: string;
  expectedSessionId?: string;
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

function bankActions(): readonly IntegrationActionSpec[] {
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

function parseTransactionsPage(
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

function rangeCovers(
  range: BankCoveredRange,
  from: string | undefined,
  to: string | undefined,
): boolean {
  const fromOk = range.from === null || (from !== undefined && range.from <= from);
  const toOk = range.to === null || (to !== undefined && range.to >= to);
  return fromOk && toOk;
}

function sameAccountSet(a: readonly BankAccountRecord[], b: readonly BankAccountRecord[]): boolean {
  if (a.length !== b.length) return false;
  const aIds = a.map((entry) => entry.stableId).sort();
  const bIds = b.map((entry) => entry.stableId).sort();
  return aIds.every((id, idx) => id === bIds[idx]);
}

function accountIdentityOf(record: BankConnectionRecord): string {
  const ids = record.accounts
    .map((entry) => entry.stableId)
    .sort()
    .join(",");
  return `bank:${createHash("sha256").update(`${record.psuType}:${ids}`).digest("hex").slice(0, 24)}`;
}

function effectiveDeadline(record: BankConnectionRecord): number | null {
  return record.validUntil ?? record.maxValidUntil ?? null;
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
  finishLink(input: BankLinkFinishInput): Promise<{ id: string; accountsChanged: boolean }>;
  cancelLink(linkId?: string): void;
  clearCache(): void;
  pruneExpiredCache(): Promise<void>;
};

export function bankIntegration(options: BankIntegrationOptions): BankIntegrationBinding {
  const appStore = new BankAppStore(options.root);
  const connectionsStore = new BankConnectionsStore(options.root);
  const cacheStore = new BankCacheStore(options.root);
  const pendingLinks = new Map<string, PendingLink>();
  const inFlightLinks = new Map<string, PendingLink>();
  const cancelledLinks = new Set<string>();
  const renewalSeqByRow = new Map<string, number>();
  const pendingContinuations = new Map<
    string,
    {
      accountId: string;
      dateFrom?: string;
      dateTo?: string;
      occurrenceCounts: Map<string, number>;
      startedFromPage1: boolean;
    }
  >();
  const aspspConsentCap = new Map<string, number>();
  let prepareInFlight: Promise<BankAppPrepareResponse> | undefined;
  let consentTimer: ReturnType<typeof setTimeout> | undefined;
  let cacheGeneration = 0;
  let appLock: Promise<unknown> = Promise.resolve();

  function withAppLock<T>(run: () => Promise<T>): Promise<T> {
    const next = appLock.then(run, run);
    appLock = next.catch(() => undefined);
    return next;
  }

  options.keys.registerBroker(
    enableBankingSecretBroker({
      baseUrl: options.baseUrl,
      ...(options.allowLoopbackBaseUrl ? { allowLoopbackBaseUrl: true } : {}),
      beforeSend: ({ path }) => {
        const match = /^\/accounts\/([^/]+)\//.exec(path);
        if (!match) return undefined;
        const uid = match[1];
        const owner = connectionsStore
          .read()
          .find((rec) => rec.accounts.some((acc) => acc.uid === uid));
        if (!owner) return "This bank connection changed or was removed.";
        const deadline = effectiveDeadline(owner);
        if ((deadline !== null && options.now() >= deadline) || owner.health === "needs_reauth") {
          return CONSENT_EXPIRED;
        }
        return undefined;
      },
      ...(options.fetch ? { fetch: options.fetch } : {}),
      now: options.now,
    }),
  );

  function effectiveHealth(record: BankConnectionRecord): ForgeSignInState {
    const deadline = effectiveDeadline(record);
    if (deadline !== null && options.now() >= deadline) return "needs_reauth";
    return record.health;
  }

  function scheduleConsentTimer(): void {
    if (consentTimer) {
      clearTimeout(consentTimer);
      consentTimer = undefined;
    }
    const nowMs = options.now();
    let earliest: number | undefined;
    for (const record of connectionsStore.read()) {
      const deadline = effectiveDeadline(record);
      if (deadline === null) continue;
      const noticeAt = deadline - NOTICE_WINDOW_MS;
      const candidate = noticeAt > nowMs ? noticeAt : deadline > nowMs ? deadline : undefined;
      if (candidate !== undefined && (earliest === undefined || candidate < earliest)) {
        earliest = candidate;
      }
    }
    if (earliest === undefined) return;
    const delay = Math.max(1, Math.min(earliest - nowMs, TIMER_STEP_MS));
    consentTimer = setTimeout(() => {
      consentTimer = undefined;
      options.changed();
      scheduleConsentTimer();
    }, delay);
    consentTimer.unref?.();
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
    scheduleConsentTimer();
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
    if (!options.keys.shown()) throw new Error(m.integrationsBankErrorNoSecrets());
    const app = appStore.read();
    if (!app?.appId) throw new Error(m.integrationsBankErrorAppNotSetUp());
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
    if (used.state === "unavailable") throw new Error(m.integrationsBankErrorSecretsLocked());
    if (used.state !== "completed" || !used.result) {
      throw new Error(m.integrationsBankErrorRequestFailed({ state: used.state }));
    }
    return used.result as EnableBankingBrokerResponse;
  }

  function recordPendingRevocation(sessionId: string, markKeyForget = false): void {
    const app = appStore.read();
    if (!app) return;
    const nextRevocations = app.pendingRevocations.includes(sessionId)
      ? app.pendingRevocations
      : [...app.pendingRevocations, sessionId];
    const nextForget = app.pendingKeyForget || markKeyForget;
    if (
      nextRevocations.length === app.pendingRevocations.length &&
      nextForget === app.pendingKeyForget
    ) {
      return;
    }
    appStore.write({
      ...app,
      pendingRevocations: nextRevocations,
      pendingKeyForget: nextForget,
    });
  }

  function clearPendingRevocation(sessionId: string): void {
    const app = appStore.read();
    if (!app?.pendingRevocations.includes(sessionId)) return;
    appStore.write({
      ...app,
      pendingRevocations: app.pendingRevocations.filter((id) => id !== sessionId),
    });
  }

  /**
   * End an Enable Banking session; if the network or API refuses, keep the
   * session id in `pendingRevocations` so cleanup stays recoverable instead of
   * silently losing the key or session reference.
   */
  async function retireSession(sessionId: string, reason: string): Promise<boolean> {
    try {
      const response = await callEnableBanking({
        method: "DELETE",
        path: `/sessions/${sessionId}`,
        reason,
      });
      if (response.ok || response.status === 404 || response.status === 410) {
        clearPendingRevocation(sessionId);
        return true;
      }
      recordPendingRevocation(sessionId);
      return false;
    } catch {
      recordPendingRevocation(sessionId);
      return false;
    }
  }

  async function flushPendingCleanup(): Promise<void> {
    return withAppLock(async () => {
      const app = appStore.read();
      if (!app) return;
      if (app.pendingRevocations.length > 0 && app.appId) {
        for (const sessionId of [...app.pendingRevocations]) {
          // i18n-exempt: internal broker reason
          await retireSession(sessionId, "Retry ending Enable Banking session");
        }
      }
      const latestApp = appStore.read();
      if (!latestApp) return;
      if (
        connectionsStore.read().length === 0 &&
        latestApp.pendingRevocations.length === 0 &&
        latestApp.pendingKeyForget
      ) {
        const forgot = await options.keys.forgetHidden(latestApp.keyRef).catch(() => false);
        if (forgot && connectionsStore.read().length === 0) {
          const afterForget = appStore.read();
          if (afterForget?.keyRef === latestApp.keyRef) {
            appStore.remove();
            cacheStore.pruneExpired(options.now(), CACHE_RETENTION_MS);
            options.changed();
          }
        }
      }
    });
  }

  function isConnectionStillCurrent(
    recordId: string,
    sessionId: string,
    stableId: string,
  ): boolean {
    const current = connectionsStore.read().find((r) => r.id === recordId);
    return (
      current !== undefined &&
      current.sessionId === sessionId &&
      current.accounts.some((a) => a.stableId === stableId)
    );
  }

  /** Atomically check and reserve one provider read slot against current cache state. */
  function reserveReadSlot(
    stableId: string,
    nowMs: number,
  ): { reserved: true; used: number[] } | { reserved: false; used: number[] } {
    const current = cacheStore.read();
    const entry: BankAccountCache = current[stableId] ?? { coveredRanges: [], readTimestamps: [] };
    const used = recentReads(entry.readTimestamps, nowMs);
    if (used.length >= BANK_DAILY_READ_LIMIT) return { reserved: false, used };
    const nextUsed = [...used, nowMs];
    current[stableId] = { ...entry, readTimestamps: nextUsed };
    cacheStore.write(current);
    return { reserved: true, used: nextUsed };
  }

  function commitBalanceCache(
    recordId: string,
    sessionId: string,
    stableId: string,
    balances: BankBalanceItem[],
    fetchedAt: number,
    expectedGeneration: number,
  ): number {
    if (
      expectedGeneration !== cacheGeneration ||
      !isConnectionStillCurrent(recordId, sessionId, stableId)
    ) {
      return 0;
    }
    const current = cacheStore.read();
    const entry: BankAccountCache = current[stableId] ?? { coveredRanges: [], readTimestamps: [] };
    const used = recentReads(entry.readTimestamps, fetchedAt);
    current[stableId] = {
      ...entry,
      balances,
      balancesFetchedAt: fetchedAt,
      readTimestamps: used,
    };
    cacheStore.write(current);
    return used.length;
  }

  function commitTransactionCache(
    recordId: string,
    sessionId: string,
    stableId: string,
    fetched: BankTransactionItem[],
    completedRange: BankCoveredRange | null,
    fetchedAt: number,
    expectedGeneration: number,
  ): { transactions: BankTransactionItem[]; usedCount: number } {
    if (
      expectedGeneration !== cacheGeneration ||
      !isConnectionStillCurrent(recordId, sessionId, stableId)
    ) {
      return { transactions: fetched, usedCount: 0 };
    }
    const current = cacheStore.read();
    const entry: BankAccountCache = current[stableId] ?? { coveredRanges: [], readTimestamps: [] };
    const used = recentReads(entry.readTimestamps, fetchedAt);
    const stamped = fetched.map((tx) => ({ ...tx, fetchedAt }));
    const retentionCutoff = fetchedAt - CACHE_RETENTION_MS;
    const recentExisting = (entry.transactions ?? []).filter(
      (tx) => (tx.fetchedAt ?? entry.transactionsFetchedAt ?? 0) > retentionCutoff,
    );
    const merged = mergeTransactions(recentExisting, stamped);
    const activeRanges = (entry.coveredRanges ?? []).filter(
      (r) => fetchedAt - r.fetchedAt < BANK_CACHE_TTL_MS,
    );
    const coveredRanges = completedRange ? [...activeRanges, completedRange] : activeRanges;
    current[stableId] = {
      ...entry,
      transactions: merged,
      transactionsFetchedAt: fetchedAt,
      coveredRanges,
      readTimestamps: used,
    };
    cacheStore.write(current);
    return { transactions: merged, usedCount: used.length };
  }

  scheduleConsentTimer();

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
      consent_valid_until:
        record.validUntil !== null ? new Date(record.validUntil).toISOString() : null,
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
    const gen = cacheGeneration;
    cacheStore.pruneExpired(options.now(), CACHE_RETENTION_MS);
    const deadline = effectiveDeadline(record);
    const targets = selectAccounts(record, input.account);
    const results: Record<string, unknown>[] = [];

    for (const account of targets) {
      const nowMs = options.now();
      const expired = (deadline !== null && nowMs >= deadline) || record.health === "needs_reauth";
      if (!isConnectionStillCurrent(record.id, record.sessionId, account.stableId)) {
        // i18n-exempt: refusal served to model
        return { text: "This bank connection changed or was removed.", refused: "refused" };
      }
      const currentCache = cacheStore.read();
      const entry: BankAccountCache = currentCache[account.stableId] ?? {
        coveredRanges: [],
        readTimestamps: [],
      };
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

      const slot = reserveReadSlot(account.stableId, nowMs);
      if (!slot.reserved) {
        const oldest = Math.min(...slot.used);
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
            reads_used_today: slot.used.length,
            reads_remaining_today: 0,
          });
          continue;
        }
        return {
          // i18n-exempt: application-owned refusal served to model (no bank-supplied text)
          text: `Daily unattended read limit (${BANK_DAILY_READ_LIMIT} per 24 hours) reached for this bank account. Next live read is available after ${nextRefreshAt}.`,
          refused: "refused",
        };
      }

      const response = await callEnableBanking({
        method: "GET",
        path: `/accounts/${account.uid}/balances`,
        // i18n-exempt: internal broker reason
        reason: `Read balances for ${record.bank}`,
      });
      if (!isConnectionStillCurrent(record.id, record.sessionId, account.stableId)) {
        // i18n-exempt: refusal served to model
        return { text: "This bank connection changed or was removed.", refused: "refused" };
      }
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
      const usedCount = commitBalanceCache(
        record.id,
        record.sessionId,
        account.stableId,
        balances,
        nowMs,
        gen,
      );
      results.push({
        account_id: account.stableId,
        name: account.name,
        iban: account.iban ?? null,
        account_type: account.accountType,
        balances,
        from_cache: false,
        ...cacheAge(nowMs, nowMs),
        reads_used_today: usedCount || slot.used.length,
        reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - (usedCount || slot.used.length)),
      });
    }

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
    const gen = cacheGeneration;
    cacheStore.pruneExpired(options.now(), CACHE_RETENTION_MS);
    const deadline = effectiveDeadline(record);
    const targets = selectAccounts(record, input.account);
    if (input.continuation_key && targets.length !== 1) {
      return {
        // i18n-exempt: refusal served to model
        text: "Specify a single account when resuming with continuation_key.",
        refused: "invalid",
      };
    }
    const collected: { account: BankAccountRecord; tx: BankTransactionItem }[] = [];
    const meta: Record<string, unknown>[] = [];
    let anyIncomplete = false;

    for (const account of targets) {
      const nowMs = options.now();
      const expired = (deadline !== null && nowMs >= deadline) || record.health === "needs_reauth";
      if (!isConnectionStillCurrent(record.id, record.sessionId, account.stableId)) {
        // i18n-exempt: refusal served to model
        return { text: "This bank connection changed or was removed.", refused: "refused" };
      }
      let cursorState:
        | {
            accountId: string;
            dateFrom?: string;
            dateTo?: string;
            occurrenceCounts: Map<string, number>;
            startedFromPage1: boolean;
          }
        | undefined;
      if (input.continuation_key) {
        cursorState = pendingContinuations.get(input.continuation_key);
        if (
          cursorState &&
          (cursorState.accountId !== account.stableId ||
            cursorState.dateFrom !== input.date_from ||
            cursorState.dateTo !== input.date_to)
        ) {
          return {
            // i18n-exempt: refusal served to model
            text: "continuation_key does not match the account or date range it was issued for.",
            refused: "invalid",
          };
        }
      }
      const currentCache = cacheStore.read();
      const entry: BankAccountCache = currentCache[account.stableId] ?? {
        coveredRanges: [],
        readTimestamps: [],
      };
      const used = recentReads(entry.readTimestamps, nowMs);
      const matchingRange = (entry.coveredRanges ?? []).find(
        (range) =>
          nowMs - range.fetchedAt < BANK_CACHE_TTL_MS &&
          rangeCovers(range, input.date_from, input.date_to),
      );
      const rangeCoveredEver = (entry.coveredRanges ?? []).some((range) =>
        rangeCovers(range, input.date_from, input.date_to),
      );
      const fresh =
        entry.transactions !== undefined &&
        matchingRange !== undefined &&
        !input.refresh &&
        !input.continuation_key;

      if (fresh) {
        for (const tx of entry.transactions ?? []) collected.push({ account, tx });
        meta.push({
          account_id: account.stableId,
          from_cache: true,
          ...cacheAge(matchingRange.fetchedAt, nowMs),
          reads_used_today: used.length,
          reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - used.length),
        });
        continue;
      }

      if (expired) {
        if (entry.transactions !== undefined) {
          const incomplete = !rangeCoveredEver || Boolean(input.continuation_key);
          if (incomplete) anyIncomplete = true;
          for (const tx of entry.transactions) collected.push({ account, tx });
          meta.push({
            account_id: account.stableId,
            from_cache: true,
            stale: true,
            ...(incomplete ? { incomplete: true } : {}),
            note: CONSENT_EXPIRED,
            ...cacheAge(entry.transactionsFetchedAt, nowMs),
            reads_used_today: used.length,
            reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - used.length),
          });
          continue;
        }
        return { text: CONSENT_EXPIRED, refused: "refused" };
      }

      const firstSlot = reserveReadSlot(account.stableId, nowMs);
      if (!firstSlot.reserved) {
        const oldest = Math.min(...firstSlot.used);
        const nextRefreshAt = new Date(oldest + DAY_MS).toISOString();
        if (entry.transactions !== undefined) {
          const incomplete = !rangeCoveredEver || Boolean(input.continuation_key);
          if (incomplete) anyIncomplete = true;
          for (const tx of entry.transactions) collected.push({ account, tx });
          meta.push({
            account_id: account.stableId,
            from_cache: true,
            stale: true,
            ...(incomplete ? { incomplete: true } : {}),
            budget_exhausted: true,
            next_refresh_at: nextRefreshAt,
            ...cacheAge(entry.transactionsFetchedAt, nowMs),
            reads_used_today: firstSlot.used.length,
            reads_remaining_today: 0,
          });
          continue;
        }
        return {
          // i18n-exempt: application-owned refusal served to model (no bank-supplied text)
          text: `Daily unattended read limit (${BANK_DAILY_READ_LIMIT} per 24 hours) reached for this bank account. Next live read is available after ${nextRefreshAt}.`,
          refused: "refused",
        };
      }

      const fetched: BankTransactionItem[] = [];
      const occurrenceCounts = cursorState
        ? new Map(cursorState.occurrenceCounts)
        : new Map<string, number>();
      const startedFromPage1 = input.continuation_key
        ? (cursorState?.startedFromPage1 ?? false)
        : true;
      const seenKeys = new Set<string>();
      let continuationKey: string | null = input.continuation_key ?? null;
      if (continuationKey) {
        seenKeys.add(continuationKey);
        pendingContinuations.delete(continuationKey);
      }
      let truncatedReason: "page_limit" | "daily_read_limit" | undefined;
      let latestUsedCount = firstSlot.used.length;

      for (let pageIndex = 0; pageIndex < MAX_TRANSACTION_PAGES; pageIndex++) {
        const stepNow = options.now();
        if (
          !isConnectionStillCurrent(record.id, record.sessionId, account.stableId) ||
          (deadline !== null && stepNow >= deadline)
        ) {
          // i18n-exempt: refusal served to model
          return { text: CONSENT_EXPIRED, refused: "refused" };
        }
        if (pageIndex > 0) {
          const nextSlot = reserveReadSlot(account.stableId, stepNow);
          if (!nextSlot.reserved) {
            truncatedReason = "daily_read_limit";
            latestUsedCount = nextSlot.used.length;
            break;
          }
          latestUsedCount = nextSlot.used.length;
        }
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
        if (!isConnectionStillCurrent(record.id, record.sessionId, account.stableId)) {
          // i18n-exempt: refusal served to model
          return { text: "This bank connection changed or was removed.", refused: "refused" };
        }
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
        const parsed = parseTransactionsPage(response.body, occurrenceCounts);
        fetched.push(...parsed.items);
        if (!parsed.continuationKey) {
          continuationKey = null;
          break;
        }
        if (seenKeys.has(parsed.continuationKey)) {
          throw new Error("Enable Banking returned a repeating continuation key.");
        }
        seenKeys.add(parsed.continuationKey);
        continuationKey = parsed.continuationKey;
        if (pageIndex === MAX_TRANSACTION_PAGES - 1) {
          truncatedReason = "page_limit";
        }
      }

      if (continuationKey) {
        pendingContinuations.set(continuationKey, {
          accountId: account.stableId,
          ...(input.date_from ? { dateFrom: input.date_from } : {}),
          ...(input.date_to ? { dateTo: input.date_to } : {}),
          occurrenceCounts: new Map(occurrenceCounts),
          startedFromPage1,
        });
      }
      const complete =
        continuationKey === null && truncatedReason === undefined && startedFromPage1;
      if (!complete) anyIncomplete = true;
      const completedRange: BankCoveredRange | null = complete
        ? {
            from: input.date_from ?? null,
            to: input.date_to ?? null,
            fetchedAt: nowMs,
          }
        : null;
      const committed = commitTransactionCache(
        record.id,
        record.sessionId,
        account.stableId,
        fetched,
        completedRange,
        nowMs,
        gen,
      );
      const effectiveUsed = committed.usedCount || latestUsedCount;
      for (const tx of committed.transactions) collected.push({ account, tx });
      meta.push({
        account_id: account.stableId,
        from_cache: false,
        ...(!complete
          ? {
              incomplete: true,
              ...(truncatedReason ? { truncated_reason: truncatedReason } : {}),
              ...(continuationKey ? { next_continuation_key: continuationKey } : {}),
            }
          : {}),
        ...(truncatedReason === "daily_read_limit" ? { budget_exhausted: true } : {}),
        ...cacheAge(nowMs, nowMs),
        reads_used_today: effectiveUsed,
        reads_remaining_today: Math.max(0, BANK_DAILY_READ_LIMIT - effectiveUsed),
      });
    }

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
          has_more: start + slice.length < total || anyIncomplete,
          ...(anyIncomplete ? { incomplete: true } : {}),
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
      const actions = bankActions();
      return connectionsStore.read().map((record) => {
        const deadline = effectiveDeadline(record);
        const renewingSoon =
          deadline !== null && deadline > nowMs && deadline - nowMs <= NOTICE_WINDOW_MS;
        const typeLabel =
          record.psuType === "business"
            ? m.integrationsBankTypeBusiness()
            : m.integrationsBankTypePersonal();
        const account =
          record.accounts.length === 1
            ? m.integrationsBankRowSummaryOne({ type: typeLabel })
            : m.integrationsBankRowSummaryMany({
                type: typeLabel,
                count: String(record.accounts.length),
              });
        return {
          id: record.id,
          name: record.bank,
          account,
          accountIdentity: accountIdentityOf(record),
          health: effectiveHealth(record),
          signIn: true,
          bank: {
            bank: record.bank,
            country: record.country,
            psuType: record.psuType,
            validUntil: record.validUntil,
            ...(renewingSoon ? { renewingSoon: true } : {}),
          },
          actions,
        };
      });
    },

    clearCache(): void {
      cacheGeneration += 1;
      cacheStore.clearCachedData();
    },

    pruneExpiredCache(): Promise<void> {
      cacheStore.pruneExpired(options.now(), CACHE_RETENTION_MS);
      return flushPendingCleanup();
    },

    async prepareApp(): Promise<BankAppPrepareResponse> {
      if (!options.keys.shown() || !options.keys.keepGeneratedHidden) {
        throw new Error(m.integrationsBankErrorNoSecrets());
      }
      if (prepareInFlight) return prepareInFlight;
      const run = withAppLock(async (): Promise<BankAppPrepareResponse> => {
        const currentApp = appStore.read();
        if (currentApp && currentApp.pendingRevocations.length > 0 && currentApp.appId) {
          for (const sessionId of [...currentApp.pendingRevocations]) {
            // i18n-exempt: internal broker reason
            await retireSession(sessionId, "Retry ending Enable Banking session");
          }
        }
        const existing = appStore.read();
        if (existing) {
          if (existing.pendingKeyForget) {
            appStore.write({ ...existing, pendingKeyForget: false });
          }
          return {
            certificate: existing.certificatePem,
            redirectUrl: existing.redirectUrl,
            ...(existing.appId ? { appId: existing.appId } : {}),
          };
        }
        const generated = await options.keys.keepGeneratedHidden?.({
          label: KEY_LABEL,
          generate: () => {
            const { privateKeyDer, certificatePem } = generateEnableBankingKeyAndCert(options.now);
            return { value: privateKeyDer, publicData: certificatePem };
          },
        });
        if (!generated) throw new Error(m.integrationsBankErrorSecretsLocked());
        appStore.write({
          keyRef: generated.ref,
          certificatePem: generated.publicData,
          redirectUrl: BANK_DEFAULT_REDIRECT_URL,
          pendingRevocations: [],
          pendingKeyForget: false,
        });
        options.changed();
        return {
          certificate: generated.publicData,
          redirectUrl: BANK_DEFAULT_REDIRECT_URL,
        };
      });
      prepareInFlight = run;
      try {
        return await run;
      } finally {
        if (prepareInFlight === run) prepareInFlight = undefined;
      }
    },

    async saveApp(input: BankAppSaveInput): Promise<void> {
      if (!options.keys.shown()) throw new Error(m.integrationsBankErrorNoSecrets());
      await withAppLock(async () => {
        const existing = appStore.read();
        if (!existing) {
          throw new Error(m.integrationsBankErrorAppNotSetUp());
        }
        const redirectUrl =
          input.redirectUrl?.trim() || existing.redirectUrl || BANK_DEFAULT_REDIRECT_URL;
        if (!isValidHttpsUrl(redirectUrl)) {
          throw new Error(m.integrationsBankErrorWrongRedirect());
        }
        appStore.write({
          ...existing,
          appId: input.appId.trim(),
          redirectUrl,
          pendingKeyForget: false,
        });
        options.changed();
      });
      await flushPendingCleanup();
    },

    async listAspsps(country = "NL"): Promise<BankAspspsResponse> {
      await flushPendingCleanup();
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
        if (response.status === 403) {
          throw new Error(m.integrationsBankErrorInactiveApp());
        }
        throw new Error(m.integrationsBankErrorListingFailed({ status: String(response.status) }));
      }
      const rawList =
        response.body && typeof response.body === "object" && !Array.isArray(response.body)
          ? (response.body as Record<string, unknown>).aspsps
          : undefined;
      if (!Array.isArray(rawList)) {
        throw new Error(m.integrationsBankErrorListingFailed({ status: String(response.status) }));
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
      await flushPendingCleanup();
      const app = appStore.read();
      if (!app?.appId) throw new Error(m.integrationsBankErrorAppNotSetUp());
      let expectedSessionId: string | undefined;
      let renewalSeq: number | undefined;
      let previousCapSeconds: number | undefined;
      if (input.rowId) {
        const existing = connectionsStore.read().find((r) => r.id === input.rowId);
        if (!existing || existing.bank !== input.bank || existing.country !== input.country) {
          throw new Error(m.integrationsBankErrorUnknownRow());
        }
        expectedSessionId = existing.sessionId;
        renewalSeq = (renewalSeqByRow.get(input.rowId) ?? 0) + 1;
        renewalSeqByRow.set(input.rowId, renewalSeq);
        const priorEnd = existing.maxValidUntil ?? existing.validUntil;
        if (priorEnd !== null && priorEnd > existing.linkedAt) {
          previousCapSeconds = Math.max(
            60,
            Math.min(MAX_CONSENT_SECONDS, Math.floor((priorEnd - existing.linkedAt) / 1000)),
          );
        }
        // Supersede any pending or in-flight renewal for this same row.
        for (const [id, item] of pendingLinks) {
          if (item.rowId === input.rowId) pendingLinks.delete(id);
        }
        for (const [id, item] of inFlightLinks) {
          if (item.rowId === input.rowId) cancelledLinks.add(id);
        }
        // On a fresh process, look up the bank's maximum_consent_validity if not cached yet.
        if (!aspspConsentCap.has(`${input.country}:${input.bank}`)) {
          await this.listAspsps(input.country).catch(() => undefined);
        }
      }
      const capSeconds = Math.min(
        aspspConsentCap.get(`${input.country}:${input.bank}`) ??
          previousCapSeconds ??
          MAX_CONSENT_SECONDS,
        MAX_CONSENT_SECONDS,
      );
      const requestedValidUntil = options.now() + capSeconds * 1000;
      const validUntilIso = new Date(requestedValidUntil).toISOString();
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
      if (input.rowId && renewalSeqByRow.get(input.rowId) !== renewalSeq) {
        throw new Error(m.integrationsBankErrorLinkExpired());
      }
      if (!response.ok) {
        if (response.status === 403) {
          throw new Error(m.integrationsBankErrorInactiveApp());
        }
        throw new Error(m.integrationsBankErrorAuthFailed({ status: String(response.status) }));
      }
      const url =
        response.body && typeof response.body === "object" && !Array.isArray(response.body)
          ? extractString((response.body as Record<string, unknown>).url)
          : undefined;
      if (!url)
        throw new Error(m.integrationsBankErrorAuthFailed({ status: String(response.status) }));
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(m.integrationsBankErrorAuthFailed({ status: String(response.status) }));
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error(m.integrationsBankErrorAuthFailed({ status: String(response.status) }));
      }

      pendingLinks.set(linkId, {
        linkId,
        bank: input.bank,
        country: input.country,
        psuType: input.psuType,
        state,
        redirectUrl: app.redirectUrl,
        requestedValidUntil,
        createdAt: options.now(),
        ...(input.rowId ? { rowId: input.rowId } : {}),
        ...(expectedSessionId ? { expectedSessionId } : {}),
      });
      return { linkId, url, redirectUrl: app.redirectUrl };
    },

    async finishLink(
      input: BankLinkFinishInput,
    ): Promise<{ id: string; accountsChanged: boolean }> {
      pruneExpiredPending();
      const pending = pendingLinks.get(input.linkId);
      if (!pending) {
        throw new Error(m.integrationsBankErrorLinkExpired());
      }
      let returned: URL;
      let expected: URL;
      try {
        returned = new URL(input.address.trim());
        expected = new URL(pending.redirectUrl);
      } catch {
        throw new Error(m.integrationsBankErrorBadAddress());
      }
      if (returned.origin !== expected.origin || returned.pathname !== expected.pathname) {
        throw new Error(m.integrationsBankErrorWrongRedirect());
      }
      const errors = returned.searchParams.getAll("error");
      if (errors.length > 0) {
        pendingLinks.delete(input.linkId);
        throw new Error(m.integrationsBankErrorBankDeclined());
      }
      const states = returned.searchParams.getAll("state");
      if (states.length !== 1 || states[0] !== pending.state) {
        throw new Error(m.integrationsBankErrorWrongState());
      }
      const codes = returned.searchParams.getAll("code").filter((c) => c.trim().length > 0);
      if (codes.length !== 1) {
        throw new Error(m.integrationsBankErrorMissingCode());
      }
      const code = codes[0] as string;

      // Move atomically from pending to in-flight before awaiting the network exchange
      // so duplicate finishes are refused while Cancel or Start again stays effective.
      pendingLinks.delete(input.linkId);
      inFlightLinks.set(input.linkId, pending);

      let response: EnableBankingBrokerResponse;
      try {
        response = await callEnableBanking({
          method: "POST",
          path: "/sessions",
          body: { code },
          reason: `Finish read-only bank link for ${pending.bank}`,
        });
      } finally {
        inFlightLinks.delete(input.linkId);
      }

      if (!response.ok) {
        cancelledLinks.delete(input.linkId);
        throw new Error(m.integrationsBankErrorSessionFailed({ status: String(response.status) }));
      }
      if (!response.body || typeof response.body !== "object" || Array.isArray(response.body)) {
        cancelledLinks.delete(input.linkId);
        throw new Error(m.integrationsBankErrorSessionFailed({ status: String(response.status) }));
      }
      const body = response.body as Record<string, unknown>;
      const sessionId = extractString(body.session_id);
      if (!sessionId) {
        cancelledLinks.delete(input.linkId);
        throw new Error(m.integrationsBankErrorSessionFailed({ status: String(response.status) }));
      }

      // If Cancel or a superseding link happened during the exchange, retire this late session.
      if (cancelledLinks.delete(input.linkId)) {
        recordPendingRevocation(sessionId);
        // i18n-exempt: internal broker reason
        await retireSession(sessionId, "End cancelled Enable Banking session");
        throw new Error(m.integrationsBankErrorLinkExpired());
      }

      const returnedAspsp =
        body.aspsp && typeof body.aspsp === "object" && !Array.isArray(body.aspsp)
          ? (body.aspsp as Record<string, unknown>)
          : undefined;
      const returnedBank = extractString(returnedAspsp?.name);
      const returnedCountry = extractString(returnedAspsp?.country)?.toUpperCase();
      const returnedPsuType = extractString(body.psu_type);
      if (
        returnedBank !== pending.bank ||
        returnedCountry !== pending.country ||
        (returnedPsuType !== undefined && returnedPsuType !== pending.psuType)
      ) {
        recordPendingRevocation(sessionId);
        // i18n-exempt: internal broker reason
        await retireSession(sessionId, "End mismatched Enable Banking session");
        throw new Error(m.integrationsBankErrorWrongBank());
      }

      const accounts = parseSessionAccounts(body.accounts, pending.psuType);
      if (accounts.length === 0) {
        recordPendingRevocation(sessionId);
        // i18n-exempt: internal broker reason
        await retireSession(sessionId, "End empty Enable Banking session");
        throw new Error(m.integrationsBankErrorNoAccounts());
      }

      const accessObj =
        body.access && typeof body.access === "object" && !Array.isArray(body.access)
          ? (body.access as Record<string, unknown>)
          : undefined;
      const parsedValidUntil =
        typeof accessObj?.valid_until === "string" ? Date.parse(accessObj.valid_until) : Number.NaN;
      const validUntil = Number.isFinite(parsedValidUntil)
        ? Math.min(parsedValidUntil, pending.requestedValidUntil)
        : null;

      const all = connectionsStore.read();
      let id: string;
      let accountsChanged = false;
      let supersededSessionId: string | undefined;

      if (pending.rowId) {
        const existingIndex = all.findIndex((r) => r.id === pending.rowId);
        const previous =
          existingIndex !== -1 ? (all[existingIndex] as BankConnectionRecord) : undefined;
        if (
          !previous ||
          (pending.expectedSessionId && previous.sessionId !== pending.expectedSessionId)
        ) {
          recordPendingRevocation(sessionId);
          // i18n-exempt: internal broker reason
          await retireSession(
            sessionId,
            "End Enable Banking session for superseded or removed row",
          );
          throw new Error(m.integrationsBankErrorUnknownRow());
        }
        id = previous.id;
        supersededSessionId = previous.sessionId;
        accountsChanged =
          !sameAccountSet(previous.accounts, accounts) || previous.psuType !== pending.psuType;
        // Record revocation intent BEFORE overwriting the active row's sessionId.
        if (supersededSessionId !== sessionId) {
          recordPendingRevocation(supersededSessionId);
        }
        all[existingIndex] = {
          ...previous,
          psuType: pending.psuType,
          sessionId,
          validUntil,
          maxValidUntil: pending.requestedValidUntil,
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
          maxValidUntil: pending.requestedValidUntil,
          health: "ok",
          linkedAt: options.now(),
          accounts,
        });
      }
      connectionsStore.write(all);
      // Notify listeners immediately so connectionRows reconciles any changed accountIdentity
      // BEFORE awaiting remote revocation of the superseded session.
      scheduleConsentTimer();
      options.changed();
      if (supersededSessionId && supersededSessionId !== sessionId) {
        // i18n-exempt: internal broker reason
        await retireSession(supersededSessionId, `End superseded session for ${pending.bank}`);
      }
      return { id, accountsChanged };
    },

    cancelLink(linkId?: string): void {
      if (linkId) {
        pendingLinks.delete(linkId);
        if (inFlightLinks.has(linkId)) cancelledLinks.add(linkId);
      } else {
        pendingLinks.clear();
        for (const id of inFlightLinks.keys()) cancelledLinks.add(id);
      }
    },

    async check(id: string): Promise<void> {
      await flushPendingCleanup();
      const record = connectionsStore.read().find((r) => r.id === id);
      if (!record) return;
      const checkedSessionId = record.sessionId;
      const deadline = effectiveDeadline(record);
      if (deadline !== null && options.now() >= deadline) {
        updateRecord(id, (r) =>
          r.sessionId === checkedSessionId ? { ...r, health: "needs_reauth" } : r,
        );
        return;
      }
      try {
        const response = await callEnableBanking({
          method: "GET",
          path: `/sessions/${checkedSessionId}`,
          // i18n-exempt: internal broker reason
          reason: `Check bank session health for ${record.bank}`,
        });
        const nextHealth: ForgeSignInState = response.ok
          ? "ok"
          : response.status === 401 || response.status === 403 || response.status === 404
            ? "needs_reauth"
            : "unavailable";
        updateRecord(id, (r) =>
          r.sessionId === checkedSessionId ? { ...r, health: nextHealth } : r,
        );
      } catch {
        updateRecord(id, (r) =>
          r.sessionId === checkedSessionId ? { ...r, health: "unavailable" } : r,
        );
      }
    },

    async remove(id: string): Promise<void> {
      const current = connectionsStore.read();
      const target = current.find((r) => r.id === id);
      if (!target) {
        await flushPendingCleanup();
        return;
      }
      cacheGeneration += 1;
      const remainingBeforeHttp = current.filter((r) => r.id !== id);
      // Record BOTH revocation intent AND key-forget intent (when removing the last row)
      // BEFORE removing the active row so a crash or restart still finishes cleanup.
      recordPendingRevocation(target.sessionId, remainingBeforeHttp.length === 0);

      // Remove the row against current state before awaiting HTTP so a concurrent
      // link of another bank is never overwritten by a stale snapshot.
      if (remainingBeforeHttp.length > 0) {
        connectionsStore.write(remainingBeforeHttp);
      } else {
        connectionsStore.remove();
      }
      // Clear cached balances/transactions while preserving 24h readTimestamps.
      cacheStore.deleteAccounts(target.accounts.map((a) => a.stableId));
      scheduleConsentTimer();
      options.changed();

      // Serialized revocation + key-forget cleanup so ticker, setup, and Remove never race.
      await withAppLock(async () => {
        // i18n-exempt: internal broker reason
        await retireSession(target.sessionId, `End Enable Banking session for ${target.bank}`);
        const remainingNow = connectionsStore.read();
        const app = appStore.read();
        if (remainingNow.length === 0 && app && app.pendingRevocations.length === 0) {
          const forgot = await options.keys.forgetHidden(app.keyRef).catch(() => false);
          if (forgot && connectionsStore.read().length === 0) {
            const latest = appStore.read();
            if (latest?.keyRef === app.keyRef) {
              appStore.remove();
              cacheStore.pruneExpired(options.now(), CACHE_RETENTION_MS);
            }
          }
        }
      });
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
              consent_valid_until:
                record.validUntil !== null ? new Date(record.validUntil).toISOString() : null,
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
