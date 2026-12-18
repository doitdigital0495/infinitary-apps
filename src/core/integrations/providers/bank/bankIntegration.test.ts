import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BANK_DATA_FENCE, BANK_DATA_KEPT, BANK_DEFAULT_REDIRECT_URL } from "@shared/bank";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { appPathsFor } from "../../../paths";
import { OutsideReads } from "../../outsideReads";
import { SavedOutsideData } from "../../savedOutsideData";
import { IntegrationsService } from "../../service";
import { IntegrationSettingsStore } from "../../store";
import { bankIntegration } from "./bankIntegration";
import { BankAppStore, BankConnectionsStore } from "./store";

/**
 * End-to-end core tests for the read-only Bank accounts integration (INA-105)
 * using real ProtectedSecrets custody (`tests/helpers/integrationKeys.ts`)
 * against a local stand-in Enable Banking server built from PA-80's recorded
 * value-free shapes (/aspsps, /auth, /sessions, /balances, /transactions).
 */

type StandInState = {
  deletedSessions: string[];
  providerAccountCalls: number;
  balanceCalls: number;
  transactionCalls: number;
  aspspsStatusOverride?: number;
  extraAspsps?: Record<string, unknown>[];
  deleteStatusOverride?: number;
  nextSessionBank?: string;
  nextSessionId?: string;
  nextSessionAccounts?: Record<string, unknown>[];
  balancesByUid?: Record<string, Record<string, unknown>[]>;
  transactionsByUid?: Record<string, Record<string, unknown>[]>;
  omitValidUntil?: boolean;
  omitAspspMaxConsent?: boolean;
  raboMaxConsentSeconds?: number;
  page2NextCursor?: string;
  extraDuplicateBookings?: boolean;
  holdBalanceResponse?: () => Promise<void>;
  holdTransactionsResponse?: (uid: string) => Promise<void>;
  holdDeleteResponse?: () => Promise<void>;
  holdSessionExchange?: () => Promise<void>;
  beforeSecretsUse?: (path: string) => Promise<void>;
};

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return chunks.length
    ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
    : {};
}

describe("BankIntegration over PA-80 stand-in Enable Banking with real Secrets custody", () => {
  let root: string;
  let server: ReturnType<typeof createServer>;
  let baseUrl: string;
  let clock: number;
  let standIn: StandInState;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "inf-bank-"));
    clock = Date.UTC(2026, 11, 17, 10, 0, 0);
    standIn = {
      deletedSessions: [],
      providerAccountCalls: 0,
      balanceCalls: 0,
      transactionCalls: 0,
    };

    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/aspsps") {
        if (standIn.aspspsStatusOverride) {
          res.writeHead(standIn.aspspsStatusOverride, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Application not activated" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            aspsps: [
              {
                name: "Rabobank",
                country: "NL",
                bic: "RABONL2U",
                beta: false,
                ...(standIn.omitAspspMaxConsent
                  ? {}
                  : { maximum_consent_validity: standIn.raboMaxConsentSeconds ?? 15552000 }),
                psu_types: ["personal", "business"],
              },
              {
                name: "Knab",
                country: "NL",
                bic: "KNABNL2H",
                beta: false,
                maximum_consent_validity: 15552000,
                psu_types: ["personal", "business"],
              },
              ...(standIn.extraAspsps ?? []),
            ],
          }),
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/auth") {
        const body = await readJsonBody(req);
        const aspsp = body.aspsp as { name: string; country: string };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            url: `https://bank.example/authorize?bank=${encodeURIComponent(aspsp.name)}&state=${encodeURIComponent(String(body.state ?? ""))}`,
          }),
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/sessions") {
        const body = await readJsonBody(req);
        if (standIn.holdSessionExchange) await standIn.holdSessionExchange();
        const code = String(body.code ?? "");
        const isKnab = code.includes("knab");
        const validUntil = new Date(clock + 180 * 24 * 60 * 60 * 1000).toISOString();
        const sessionId = standIn.nextSessionId ?? (isKnab ? "sess-knab-1" : "sess-rabo-1");
        const accounts =
          standIn.nextSessionAccounts ??
          (isKnab
            ? [
                {
                  uid: "uid-knab-1",
                  account_id: { iban: "NL02KNAB0123456789", other: null },
                  currency: "EUR",
                  name: "Knab Zakelijk",
                  cash_account_type: "CACC",
                  identification_hash: "hash-knab-1",
                  usage: "ORGA",
                },
              ]
            : [
                {
                  uid: "uid-rabo-1",
                  account_id: { iban: "NL01RABO0123456789", other: null },
                  currency: "EUR",
                  name: "Rabobank Betaalrekening",
                  cash_account_type: "CACC",
                  identification_hash: "hash-rabo-1",
                  usage: "PRIV",
                },
              ]);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            session_id: sessionId,
            aspsp: {
              name: standIn.nextSessionBank ?? (isKnab ? "Knab" : "Rabobank"),
              country: "NL",
            },
            psu_type: isKnab ? "business" : "personal",
            access: {
              ...(standIn.omitValidUntil ? {} : { valid_until: validUntil }),
              balances: true,
              transactions: true,
              accounts: null,
            },
            accounts,
          }),
        );
        return;
      }
      if (req.method === "DELETE" && url.pathname.startsWith("/sessions/")) {
        const sid = url.pathname.slice("/sessions/".length);
        if (standIn.holdDeleteResponse) await standIn.holdDeleteResponse();
        if (standIn.deleteStatusOverride) {
          res.writeHead(standIn.deleteStatusOverride, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Temporary upstream failure" }));
          return;
        }
        standIn.deletedSessions.push(sid);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "OK" }));
        return;
      }
      if (req.method === "GET" && /^\/accounts\/[^/]+\/balances$/.test(url.pathname)) {
        const uid = url.pathname.split("/")[2] ?? "";
        standIn.providerAccountCalls += 1;
        standIn.balanceCalls += 1;
        if (standIn.holdBalanceResponse) await standIn.holdBalanceResponse();
        const customBalances = standIn.balancesByUid?.[uid];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            balances: customBalances ?? [
              {
                name: "Closing booked",
                balance_amount: { amount: "1234.56", currency: "EUR" },
                balance_type: "CLBD",
                reference_date: "2026-12-17",
              },
            ],
          }),
        );
        return;
      }
      if (req.method === "GET" && /^\/accounts\/[^/]+\/transactions$/.test(url.pathname)) {
        const uid = url.pathname.split("/")[2] ?? "";
        standIn.providerAccountCalls += 1;
        standIn.transactionCalls += 1;
        if (standIn.holdTransactionsResponse) await standIn.holdTransactionsResponse(uid);
        const customTxs = standIn.transactionsByUid?.[uid];
        if (customTxs !== undefined) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ transactions: customTxs }));
          return;
        }
        const cont = url.searchParams.get("continuation_key");
        res.writeHead(200, { "Content-Type": "application/json" });
        if (!cont) {
          const txs: Record<string, unknown>[] = [
            {
              entry_reference: "tx-1",
              booking_date: "2026-12-15",
              value_date: "2026-12-15",
              status: "BOOK",
              credit_debit_indicator: "DBIT",
              transaction_amount: { amount: "42.50", currency: "EUR" },
              creditor: { name: "Albert Heijn" },
              remittance_information: ["Groceries"],
            },
          ];
          if (standIn.extraDuplicateBookings) {
            // Two identical coffee bookings on the same day without entry_reference
            txs.push(
              {
                booking_date: "2026-12-16",
                value_date: "2026-12-16",
                status: "BOOK",
                credit_debit_indicator: "DBIT",
                transaction_amount: { amount: "5.00", currency: "EUR" },
                creditor: { name: "Coffee Bar" },
                remittance_information: ["Espresso"],
              },
              {
                booking_date: "2026-12-16",
                value_date: "2026-12-16",
                status: "BOOK",
                credit_debit_indicator: "DBIT",
                transaction_amount: { amount: "5.00", currency: "EUR" },
                creditor: { name: "Coffee Bar" },
                remittance_information: ["Espresso"],
              },
            );
          }
          res.end(
            JSON.stringify({
              transactions: txs,
              continuation_key: "page-2",
            }),
          );
          return;
        }
        const page2Txs: Record<string, unknown>[] = [
          {
            entry_reference: "tx-2",
            booking_date: "2026-12-10",
            value_date: "2026-12-10",
            status: "BOOK",
            credit_debit_indicator: "CRDT",
            transaction_amount: { amount: "1500.00", currency: "EUR" },
            debtor: { name: "Client BV" },
            remittance_information: ["Invoice 2026-12"],
          },
        ];
        if (standIn.extraDuplicateBookings) {
          page2Txs.push({
            booking_date: "2026-12-16",
            value_date: "2026-12-16",
            status: "BOOK",
            credit_debit_indicator: "DBIT",
            transaction_amount: { amount: "5.00", currency: "EUR" },
            creditor: { name: "Coffee Bar" },
            remittance_information: ["Espresso"],
          });
        }
        res.end(
          JSON.stringify({
            transactions: page2Txs,
            continuation_key: cont === "page-2" ? (standIn.page2NextCursor ?? null) : null,
          }),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Not found" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    rmSync(root, { recursive: true, force: true });
  });

  function setupService(
    existingSecrets?: ReturnType<typeof integrationKeys>,
    asks?: ConstructorParameters<typeof IntegrationsService>[0]["asks"],
  ) {
    const secrets = existingSecrets ?? integrationKeys();
    const rawKeys = secrets.keys;
    const keys: typeof rawKeys = Object.assign(
      Object.create(Object.getPrototypeOf(rawKeys)),
      rawKeys,
      {
        use: async (req: Parameters<typeof rawKeys.use>[0]) => {
          const path =
            req.input && typeof req.input === "object" && !Array.isArray(req.input)
              ? String((req.input as Record<string, unknown>).path ?? "")
              : "";
          if (standIn.beforeSecretsUse) await standIn.beforeSecretsUse(path);
          return rawKeys.use(req);
        },
      },
    );
    const binding = bankIntegration({
      root,
      keys,
      baseUrl,
      allowLoopbackBaseUrl: true,
      now: () => clock,
      changed: () => {},
    });
    const service = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(root),
      now: () => clock,
      ...(asks ? { asks } : {}),
    });
    const paths = appPathsFor(join(root, "userData"));
    const savedOutsideData = new SavedOutsideData({
      paths,
      reads: new OutsideReads(root),
      kept: () => service.kept(),
      legacy: () => [],
      tasks: () => [],
      task: () => undefined,
      runs: { rewrite: () => 0 },
      inbox: { rewrite: () => 0 },
      conversations: {
        busy: () => false,
        held: () => false,
        release: async () => true,
      },
      claudeConfigDirs: () => [],
      firstmateClaudeSessions: () => [],
      placed: async () => "gone",
      onDelete: (label) => {
        if (!label) service.bank.clearCache();
      },
      now: () => clock,
      log: () => {},
    });
    return { secrets, binding, service, savedOutsideData };
  }

  it("generates RSA key inside real Secrets custody, links Rabobank and Knab, refuses bad/duplicate callbacks, and surfaces 403 inactive-app guidance", async () => {
    const { secrets, service } = setupService();

    const prepared = await service.bank.prepare();
    expect(prepared.redirectUrl).toBe(BANK_DEFAULT_REDIRECT_URL);
    expect(new X509Certificate(prepared.certificate).subject).toContain(
      "Infinitary Enable Banking",
    );

    // Private key is inside real ProtectedSecrets as a hidden non-discoverable entry.
    const entries = await secrets.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.discoverable).toBe(false);

    // Private key must never appear in bank-app.json.
    const appJson = readFileSync(join(root, "bank-app.json"), "utf8");
    expect(appJson).not.toContain("PRIVATE KEY");

    await service.bank.saveApp({ appId: "eb-app-1" });

    // 403 on /aspsps surfaces specific restricted-mode activation recovery guidance.
    standIn.aspspsStatusOverride = 403;
    await expect(service.bank.aspsps("NL")).rejects.toThrow(/Control Panel/i);
    standIn.aspspsStatusOverride = undefined;

    const { banks } = await service.bank.aspsps("NL");
    expect(banks.map((b) => b.name)).toEqual(["Knab", "Rabobank"]);

    // Link Rabobank (personal)
    const raboStart = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const raboState = new URL(raboStart.url).searchParams.get("state") ?? "";

    // Wrong state is refused.
    await expect(
      service.bank.linkFinish({
        linkId: raboStart.linkId,
        address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=wrong-state`,
      }),
    ).rejects.toThrow(/does not match/);

    const raboDone = await service.bank.linkFinish({
      linkId: raboStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(raboState)}`,
    });
    expect(raboDone.id).toBe("bank-rabobank");

    // Duplicate callback attempt with the same linkId is refused.
    await expect(
      service.bank.linkFinish({
        linkId: raboStart.linkId,
        address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(raboState)}`,
      }),
    ).rejects.toThrow(/no longer waiting/i);

    // Mismatched bank returned by Enable Banking is refused and retires the session.
    standIn.nextSessionBank = "ING";
    standIn.nextSessionId = "sess-wrong-bank";
    const badStart = await service.bank.linkStart({
      bank: "Knab",
      country: "NL",
      psuType: "business",
    });
    const badState = new URL(badStart.url).searchParams.get("state") ?? "";
    await expect(
      service.bank.linkFinish({
        linkId: badStart.linkId,
        address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-knab&state=${encodeURIComponent(badState)}`,
      }),
    ).rejects.toThrow(/did not match/i);
    expect(standIn.deletedSessions).toContain("sess-wrong-bank");
    standIn.nextSessionBank = undefined;
    standIn.nextSessionId = undefined;

    // Link Knab (business)
    const knabStart = await service.bank.linkStart({
      bank: "Knab",
      country: "NL",
      psuType: "business",
    });
    const knabState = new URL(knabStart.url).searchParams.get("state") ?? "";
    const knabDone = await service.bank.linkFinish({
      linkId: knabStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-knab&state=${encodeURIComponent(knabState)}`,
    });
    expect(knabDone.id).toBe("bank-knab");

    const view = service.view();
    expect(view.integrations).toHaveLength(2);
    expect(view.integrations.map((r) => r.name)).toEqual(["Rabobank", "Knab"]);
    for (const row of view.integrations) {
      expect(row.actions.map((a) => [a.name, a.effect, a.rule])).toEqual([
        ["accounts", "reads", "ask"],
        ["balances", "reads", "ask"],
        ["transactions", "reads", "ask"],
      ]);
    }
  });

  it("enforces 4 provider HTTP requests per 24h across balances and paginated transactions, preserves duplicate bookings, tracks range coverage, and keeps refusals free of bank text", async () => {
    const { service } = setupService();
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });
    const started = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const state = new URL(started.url).searchParams.get("state") ?? "";
    const { id } = await service.bank.linkFinish({
      linkId: started.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(state)}`,
    });

    service.setRule(id, "accounts", true);
    service.setRule(id, "balances", true);
    service.setRule(id, "transactions", true);

    expect(service.kept()).toEqual([{ label: BANK_DATA_FENCE, ...BANK_DATA_KEPT }]);

    // Provider call #1: balances
    const b1 = await service.call({ kind: "firstmate" }, "Rabobank", "balances", {});
    const b1Spans = fencedSpans(b1.text);
    expect(b1Spans).toHaveLength(1);
    expect(b1Spans[0]?.label).toBe(BANK_DATA_FENCE);
    const b1Data = JSON.parse(b1Spans[0]?.words ?? "{}");
    expect(b1Data.accounts[0].from_cache).toBe(false);
    expect(b1Data.accounts[0].reads_used_today).toBe(1);
    expect(standIn.providerAccountCalls).toBe(1);

    // 5 minutes later: served from short cache without calling Enable Banking.
    clock += 5 * 60 * 1000;
    const b2 = await service.call({ kind: "firstmate" }, "Rabobank", "balances", {});
    const b2Data = JSON.parse(fencedSpans(b2.text)[0]?.words ?? "{}");
    expect(b2Data.accounts[0].from_cache).toBe(true);
    expect(b2Data.accounts[0].cache_age_seconds).toBe(300);
    expect(standIn.providerAccountCalls).toBe(1);

    // Provider calls #2 and #3: transactions (2 pages via continuation_key) with duplicate identical bookings preserved.
    standIn.extraDuplicateBookings = true;
    const tx1 = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      date_from: "2026-12-12",
      page: 1,
      page_size: 10,
    });
    const tx1Data = JSON.parse(fencedSpans(tx1.text)[0]?.words ?? "{}");
    expect(
      tx1Data.transactions.filter(
        (t: { counterparty_name: string }) => t.counterparty_name === "Coffee Bar",
      ),
    ).toHaveLength(3);
    expect(standIn.providerAccountCalls).toBe(3);

    // Querying an earlier range NOT covered by 2026-12-12 must NOT be treated as fresh cache:
    // it consumes provider call #4 (page 1), then stops before page 2 because the 4/day budget is reached,
    // signaling incomplete: true and budget_exhausted: true while staying at <= 4 total provider HTTP calls!
    const txOlder = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      date_from: "2026-01-01",
      page: 1,
      page_size: 10,
    });
    const txOlderData = JSON.parse(fencedSpans(txOlder.text)[0]?.words ?? "{}");
    expect(txOlderData.incomplete).toBe(true);
    expect(txOlderData.accounts[0].budget_exhausted).toBe(true);
    expect(standIn.providerAccountCalls).toBe(4);

    // 5th live read must NOT call Enable Banking.
    const b5 = await service.call({ kind: "firstmate" }, "Rabobank", "balances", { refresh: true });
    const b5Data = JSON.parse(fencedSpans(b5.text)[0]?.words ?? "{}");
    expect(b5Data.accounts[0].budget_exhausted).toBe(true);
    expect(standIn.providerAccountCalls).toBe(4);

    // Clearing cached data (as Settings -> Integrations -> Data Delete does) wipes balances,
    // transactions and coveredRanges on disk while preserving readTimestamps so the 4/day budget holds.
    service.bank.clearCache();
    const afterClear = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    expect(afterClear["hash-rabo-1"].balances).toBeUndefined();
    expect(afterClear["hash-rabo-1"].transactions).toBeUndefined();
    expect(afterClear["hash-rabo-1"].coveredRanges).toEqual([]);
    expect(afterClear["hash-rabo-1"].readTimestamps).toHaveLength(4);

    // Budget refusal when cache is empty must NOT interpolate bank-supplied account name.
    const refused = await service.call({ kind: "firstmate" }, "Rabobank", "balances", {});
    expect(refused.refused).toBe("refused");
    expect(refused.text).not.toContain("Rabobank Betaalrekening");

    // 25 hours later (budget rolled), fetch fresh balances + transactions, then advance 31 days
    // and verify bounded 30-day retention prunes expired history from bank-cache.json.
    clock += 25 * 60 * 60 * 1000;
    await service.call({ kind: "firstmate" }, "Rabobank", "balances", {});
    const beforeExpiry = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    expect(beforeExpiry["hash-rabo-1"].balances).toHaveLength(1);
    clock += 31 * 24 * 60 * 60 * 1000;
    service.bank.pruneExpiredCache();
    const afterExpiry = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    expect(afterExpiry["hash-rabo-1"]).toBeUndefined();
  });

  it("keeps approvals on same-account renewal, invalidates approvals on changed-account renewal, handles unknown valid_until, and recovers from failed session revocation", async () => {
    const { secrets, service } = setupService();
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });

    // Initial link with missing valid_until -> honest null (not fabricated 180 days).
    standIn.omitValidUntil = true;
    const start1 = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const state1 = new URL(start1.url).searchParams.get("state") ?? "";
    const { id } = await service.bank.linkFinish({
      linkId: start1.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(state1)}`,
    });
    expect(service.view().integrations.find((r) => r.id === id)?.bank?.validUntil).toBeNull();
    standIn.omitValidUntil = false;

    // Grant Always allow on balances.
    service.setRule(id, "balances", true);
    expect(
      service
        .view()
        .integrations.find((r) => r.id === id)
        ?.actions.find((a) => a.name === "balances")?.rule,
    ).toBe("allow");

    // Renewal returning the SAME account set keeps Always allow and retires superseded session.
    standIn.nextSessionId = "sess-rabo-2";
    const renewSame = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
      rowId: id,
    });
    const renewSameState = new URL(renewSame.url).searchParams.get("state") ?? "";
    await service.bank.linkFinish({
      linkId: renewSame.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(renewSameState)}`,
    });
    expect(standIn.deletedSessions).toContain("sess-rabo-1");
    expect(
      service
        .view()
        .integrations.find((r) => r.id === id)
        ?.actions.find((a) => a.name === "balances")?.rule,
    ).toBe("allow");

    // Renewal returning a DIFFERENT account set invalidates Always allow back to ask.
    standIn.nextSessionId = "sess-rabo-3";
    standIn.nextSessionAccounts = [
      {
        uid: "uid-rabo-new",
        account_id: { iban: "NL99RABO9999999999", other: null },
        currency: "EUR",
        name: "Rabobank Spaarrekening",
        cash_account_type: "SVGS",
        identification_hash: "hash-rabo-different",
        usage: "PRIV",
      },
    ];
    const renewDiff = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
      rowId: id,
    });
    const renewDiffState = new URL(renewDiff.url).searchParams.get("state") ?? "";
    await service.bank.linkFinish({
      linkId: renewDiff.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(renewDiffState)}`,
    });
    expect(standIn.deletedSessions).toContain("sess-rabo-2");
    expect(
      service
        .view()
        .integrations.find((r) => r.id === id)
        ?.actions.find((a) => a.name === "balances")?.rule,
    ).toBe("ask");

    // Remove when DELETE /sessions fails: retains pending revocation and Secrets key for recovery.
    standIn.deleteStatusOverride = 503;
    await service.remove(id);
    expect(service.view().integrations).toHaveLength(0);
    expect(await secrets.entries()).toHaveLength(1);
    const pendingApp = JSON.parse(readFileSync(join(root, "bank-app.json"), "utf8"));
    expect(pendingApp.pendingRevocations).toEqual(["sess-rabo-3"]);
    expect(pendingApp.pendingKeyForget).toBe(true);

    // Once Enable Banking recovers, retrying cleanup finishes DELETE and forgets the Secrets key.
    standIn.deleteStatusOverride = undefined;
    await service.bank.prepare();
    expect(standIn.deletedSessions).toContain("sess-rabo-3");
    // Flush removed the old key and prepare created a fresh one, or verify directly via remove() retry:
    // Let's also verify clean remove with working DELETE forgets the key completely.
    standIn.nextSessionId = "sess-rabo-4";
    await service.bank.saveApp({ appId: "eb-app-1" });
    const s4 = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const st4 = new URL(s4.url).searchParams.get("state") ?? "";
    const { id: id4 } = await service.bank.linkFinish({
      linkId: s4.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(st4)}`,
    });
    await service.remove(id4);
    expect(standIn.deletedSessions).toContain("sess-rabo-4");
    expect(await secrets.entries()).toHaveLength(0);
  });

  it("invalidates in-flight cache writes on Delete, blocks approval window during held revocation, retires cancelled in-flight exchanges, enforces maxValidUntil, and keeps 24h budget across relink", async () => {
    const { service } = setupService();
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });

    // 1. Cancellation during POST /sessions exchange retires the late session without publishing.
    let releaseExchange!: () => void;
    const exchangeStarted = new Promise<void>((resolve) => {
      standIn.holdSessionExchange = () => {
        resolve();
        return new Promise<void>((done) => {
          releaseExchange = done;
        });
      };
    });
    standIn.nextSessionId = "sess-cancelled-late";
    const cancelStart = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const cancelState = new URL(cancelStart.url).searchParams.get("state") ?? "";
    const finishPromise = service.bank.linkFinish({
      linkId: cancelStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(cancelState)}`,
    });
    await exchangeStarted;
    service.bank.linkCancel({ linkId: cancelStart.linkId });
    releaseExchange();
    await expect(finishPromise).rejects.toThrow(/no longer waiting/i);
    expect(standIn.deletedSessions).toContain("sess-cancelled-late");
    expect(service.view().integrations).toHaveLength(0);
    standIn.holdSessionExchange = undefined;
    standIn.nextSessionId = undefined;

    // 2. Link with omitted valid_until -> maxValidUntil ceiling is still enforced after 180 days.
    standIn.omitValidUntil = true;
    const s1 = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const st1 = new URL(s1.url).searchParams.get("state") ?? "";
    const { id } = await service.bank.linkFinish({
      linkId: s1.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(st1)}`,
    });
    standIn.omitValidUntil = false;
    service.setRule(id, "balances", true);

    // 3. Data Delete during an in-flight balance refresh invalidates the late cache write
    // while keeping the read reservation intact.
    let releaseBalance!: () => void;
    const balanceStarted = new Promise<void>((resolve) => {
      standIn.holdBalanceResponse = () => {
        resolve();
        return new Promise<void>((done) => {
          releaseBalance = done;
        });
      };
    });
    const balancePromise = service.call({ kind: "firstmate" }, "Rabobank", "balances", {});
    await balanceStarted;
    service.bank.clearCache();
    releaseBalance();
    await balancePromise;
    standIn.holdBalanceResponse = undefined;
    const afterInFlightDelete = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    expect(afterInFlightDelete["hash-rabo-1"].balances).toBeUndefined();
    expect(afterInFlightDelete["hash-rabo-1"].readTimestamps).toHaveLength(1);

    // 4. Held DELETE during changed-account renewal: approval is already reset to "ask"
    // BEFORE DELETE completes (zero approval window).
    let releaseDelete!: () => void;
    const deleteStarted = new Promise<void>((resolve) => {
      standIn.holdDeleteResponse = () => {
        resolve();
        return new Promise<void>((done) => {
          releaseDelete = done;
        });
      };
    });
    standIn.nextSessionId = "sess-rabo-changed";
    standIn.nextSessionAccounts = [
      {
        uid: "uid-rabo-2",
        account_id: { iban: "NL88RABO8888888888", other: null },
        currency: "EUR",
        name: "Rabobank Other",
        cash_account_type: "CACC",
        identification_hash: "hash-rabo-other",
        usage: "PRIV",
      },
    ];
    const renewStart = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
      rowId: id,
    });
    const renewState = new URL(renewStart.url).searchParams.get("state") ?? "";
    const renewPromise = service.bank.linkFinish({
      linkId: renewStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(renewState)}`,
    });
    await deleteStarted;
    expect(
      service
        .view()
        .integrations.find((r) => r.id === id)
        ?.actions.find((a) => a.name === "balances")?.rule,
    ).toBe("ask");
    releaseDelete();
    await renewPromise;
    standIn.holdDeleteResponse = undefined;
    standIn.nextSessionAccounts = undefined;
    standIn.nextSessionId = undefined;

    // 5. Remove + immediate relink preserves 24h readTimestamps (cannot spend a second budget).
    await service.remove(id);
    const cacheAfterRemove = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    expect(cacheAfterRemove["hash-rabo-1"].readTimestamps).toHaveLength(1);

    // 6. Advance past 180-day maxValidUntil on a link with omitted valid_until -> needs_reauth.
    standIn.omitValidUntil = true;
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });
    const s2 = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const st2 = new URL(s2.url).searchParams.get("state") ?? "";
    const { id: id2 } = await service.bank.linkFinish({
      linkId: s2.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(st2)}`,
    });
    clock += 181 * 24 * 60 * 60 * 1000;
    expect(service.view().integrations.find((r) => r.id === id2)?.health).toBe("needs_reauth");
  });

  it("blocks stale Bank dispatch without view(), invalidates multi-account cache on installed Delete, completes restart-safe cleanup, and preserves duplicates across continuation_key invocations", async () => {
    const keptAsks = new Map<
      string,
      Parameters<
        NonNullable<ConstructorParameters<typeof IntegrationsService>[0]["asks"]>["keep"]
      >[1]
    >();
    const { secrets, service, savedOutsideData } = setupService(undefined, {
      keep: (_taskId, ask) => {
        keptAsks.set(ask.id, ask);
      },
      present: () => {},
      take: (_taskId, askId) => {
        const ask = keptAsks.get(askId);
        if (!ask) return { refused: "ask not found" };
        keptAsks.delete(askId);
        return { ask };
      },
      record: () => {},
    });

    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });

    // 1. Link a 2-account Rabobank row and trigger installed Delete (onDelete -> clearCache)
    // while account 1 is awaiting HTTP: NEITHER account 1 NOR account 2 may write back to cache.
    standIn.nextSessionAccounts = [
      {
        uid: "uid-rabo-1",
        account_id: { iban: "NL01RABO0123456789", other: null },
        currency: "EUR",
        name: "Rabobank Primary",
        cash_account_type: "CACC",
        identification_hash: "hash-rabo-1",
        usage: "PRIV",
      },
      {
        uid: "uid-rabo-2",
        account_id: { iban: "NL02RABO0123456789", other: null },
        currency: "EUR",
        name: "Rabobank Savings",
        cash_account_type: "SVGS",
        identification_hash: "hash-rabo-2",
        usage: "PRIV",
      },
    ];
    const s1 = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const st1 = new URL(s1.url).searchParams.get("state") ?? "";
    const { id } = await service.bank.linkFinish({
      linkId: s1.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(st1)}`,
    });
    standIn.nextSessionAccounts = undefined;
    service.setRule(id, "balances", true);

    let releaseFirstAccount!: () => void;
    let heldOnce = false;
    const firstAccountStarted = new Promise<void>((resolve) => {
      standIn.holdBalanceResponse = () => {
        if (heldOnce) return Promise.resolve();
        heldOnce = true;
        resolve();
        return new Promise<void>((done) => {
          releaseFirstAccount = done;
        });
      };
    });
    const multiBalanceCall = service.call({ kind: "firstmate" }, "Rabobank", "balances", {});
    await firstAccountStarted;
    // Trigger installed Settings Data Delete via SavedOutsideData.deleteNow().
    await savedOutsideData.deleteNow();
    releaseFirstAccount();
    const multiBalanceRes = await multiBalanceCall;
    standIn.holdBalanceResponse = undefined;
    // Whole-call boundary: invalidated multi-account balance read must refuse with no pre-Delete data.
    expect(multiBalanceRes.refused).toBe("refused");
    expect(multiBalanceRes.text).not.toContain("1234.56");
    const afterMultiDelete = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    expect(afterMultiDelete["hash-rabo-1"].balances).toBeUndefined();
    expect(afterMultiDelete["hash-rabo-2"]).toBeUndefined();
    expect(afterMultiDelete["hash-rabo-1"].readTimestamps).toHaveLength(1);

    // 1b. Multi-account transactions call where account 1 (uid-rabo-1) ALREADY completes and
    // collects rows while account 2 (uid-rabo-2) is held: installed Data Delete landing during
    // account 2 must refuse at the whole-call boundary and discard account 1's collected rows.
    service.setRule(id, "transactions", true);
    let releaseTxAcct2!: () => void;
    let txAcct2Held = false;
    const txAcct2Started = new Promise<void>((resolve) => {
      standIn.holdTransactionsResponse = (uid) => {
        if (uid !== "uid-rabo-2" || txAcct2Held) return Promise.resolve();
        txAcct2Held = true;
        resolve();
        return new Promise<void>((done) => {
          releaseTxAcct2 = done;
        });
      };
    });
    const txInFlight = service.call({ kind: "firstmate" }, "Rabobank", "transactions", {});
    await txAcct2Started;
    await savedOutsideData.deleteNow();
    releaseTxAcct2();
    const txInFlightRes = await txInFlight;
    standIn.holdTransactionsResponse = undefined;
    expect(txInFlightRes.refused).toBe("refused");
    expect(txInFlightRes.text).not.toContain("Albert Heijn");
    const afterTxDelete = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    expect(afterTxDelete["hash-rabo-1"].transactions).toBeUndefined();
    expect(afterTxDelete["hash-rabo-2"].transactions).toBeUndefined();

    // 2. Final dispatch guard: an ask queued BEFORE a changed-account renewal (and an Always-allow
    // rule granted before renewal) cannot dispatch to the new account set while DELETE is held,
    // even without calling service.view().
    service.setRule(id, "balances", false);
    const balanceCallsBeforeGuard = standIn.balanceCalls;
    const queuedRes = await service.call(
      { kind: "task", taskId: "task-bank-1" },
      "Rabobank",
      "balances",
      {},
      "Check balance",
    );
    expect(queuedRes.refused).toBe("refused");
    expect(keptAsks.size).toBe(1);
    const preRenewalAskId = [...keptAsks.keys()][0] ?? "";
    expect(preRenewalAskId).toBeTruthy();
    // Also grant Always allow before renewal, then hold DELETE during changed-account renewal.
    service.setRule(id, "balances", true);
    let releaseRenewalDelete!: () => void;
    const renewalDeleteStarted = new Promise<void>((resolve) => {
      standIn.holdDeleteResponse = () => {
        resolve();
        return new Promise<void>((done) => {
          releaseRenewalDelete = done;
        });
      };
    });
    standIn.nextSessionId = "sess-rabo-new-acct";
    standIn.nextSessionAccounts = [
      {
        uid: "uid-rabo-1",
        account_id: { iban: "NL99RABO9999999999", other: null },
        currency: "EUR",
        name: "Rabobank Replaced",
        cash_account_type: "CACC",
        identification_hash: "hash-rabo-replaced",
        usage: "PRIV",
      },
    ];
    const rStart = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
      rowId: id,
    });
    const rState = new URL(rStart.url).searchParams.get("state") ?? "";
    const rFinishPromise = service.bank.linkFinish({
      linkId: rStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(rState)}`,
    });
    await renewalDeleteStarted;
    // WITHOUT calling service.view():
    // (a) Approving the pre-renewal ask MUST refuse without calling the provider.
    const guardSend = await service.sendAsk("task-bank-1", preRenewalAskId, "once");
    expect(guardSend.ok).toBe(false);
    expect(standIn.balanceCalls).toBe(balanceCallsBeforeGuard);
    // (b) A direct call under the old Always-allow MUST NOT dispatch; it asks again instead.
    const directDuringHeldDelete = await service.call(
      { kind: "task", taskId: "task-bank-1" },
      "Rabobank",
      "balances",
      {},
      "Check balance after renewal",
    );
    expect(directDuringHeldDelete.refused).toBe("refused");
    expect(keptAsks.size).toBe(1);
    expect(standIn.balanceCalls).toBe(balanceCallsBeforeGuard);
    releaseRenewalDelete();
    await rFinishPromise;
    standIn.holdDeleteResponse = undefined;
    standIn.nextSessionAccounts = undefined;
    standIn.nextSessionId = undefined;

    // 3. Cross-invocation continuation_key resume preserves duplicate bookings across invocations
    // and refuses mismatched account/range cursors.
    service.setRule(id, "transactions", true);
    service.setRule(id, "balances", true);
    // Spend 3 reads on hash-rabo-replaced so only 1 slot remains in the 24h window.
    await service.call({ kind: "firstmate" }, "Rabobank", "balances", { refresh: true });
    await service.call({ kind: "firstmate" }, "Rabobank", "balances", { refresh: true });
    await service.call({ kind: "firstmate" }, "Rabobank", "balances", { refresh: true });
    standIn.extraDuplicateBookings = true;
    const page1At = clock;
    const txPart1 = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      account: "uid-rabo-1",
      refresh: true,
    });
    expect(txPart1.refused).toBeFalsy();
    const part1Payload = JSON.parse(fencedSpans(txPart1.text)[0]?.words ?? "{}") as {
      incomplete: boolean;
      accounts: Array<{
        incomplete?: boolean;
        next_continuation_key?: string;
      }>;
      transactions: Array<{ counterparty_name?: string }>;
    };
    expect(part1Payload.incomplete).toBe(true);
    expect(part1Payload.accounts[0]?.next_continuation_key).toBe("page-2");
    // Advance 25h so budget refills, running the installed 1-minute pruneExpiredCache sweep
    // in the middle — valid continuation state must survive ordinary sweeps until retention expiry.
    clock += 25 * 60 * 60 * 1000;
    await service.bank.pruneExpiredCache();
    // Mismatched date_from with continuation_key must be refused.
    const mismatchResume = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      account: "uid-rabo-1",
      date_from: "2026-11-01",
      continuation_key: "page-2",
    });
    expect(mismatchResume.refused).toBeTruthy();
    // Matching resume fetches page-2 and preserves ALL 3 identical Coffee Bar bookings.
    const txPart2 = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      account: "uid-rabo-1",
      continuation_key: "page-2",
    });
    expect(txPart2.refused).toBeFalsy();
    const part2Payload = JSON.parse(fencedSpans(txPart2.text)[0]?.words ?? "{}") as {
      incomplete: boolean;
      accounts: Array<{
        incomplete?: boolean;
        next_continuation_key?: string;
      }>;
      transactions: Array<{ counterparty_name?: string }>;
    };
    expect(part2Payload.incomplete).toBeUndefined();
    expect(part2Payload.accounts[0]?.next_continuation_key).toBeUndefined();
    const coffeeCount = part2Payload.transactions.filter(
      (t) => t.counterparty_name === "Coffee Bar",
    ).length;
    expect(coffeeCount).toBe(3);
    // Page 1's transactions keep their original fetchedAt (never extended by page 2's resume).
    const resumedCache = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    const tx1Cached = resumedCache["hash-rabo-replaced"].transactions.find(
      (t: { entryReference?: string }) => t.entryReference === "tx-1",
    );
    expect(tx1Cached?.fetchedAt).toBe(page1At);

    // 4. Restart-safe last-row Remove: failing DELETE persists BOTH pendingRevocations and
    // pendingKeyForget before DELETE finishes, and a restarted instance finishes both via ticker.
    standIn.deleteStatusOverride = 503;
    await service.remove(id);
    const savedApp = JSON.parse(readFileSync(join(root, "bank-app.json"), "utf8"));
    expect(savedApp.pendingRevocations).toContain("sess-rabo-new-acct");
    expect(savedApp.pendingKeyForget).toBe(true);
    expect(await secrets.entries()).toHaveLength(1);

    // Simulate app restart with fresh Secrets controller + service on the same root and custody.
    standIn.deleteStatusOverride = undefined;
    secrets.restart();
    const restarted = setupService(secrets);
    await restarted.service.bank.pruneExpiredCache();
    expect(standIn.deletedSessions).toContain("sess-rabo-new-acct");
    expect(await secrets.entries()).toHaveLength(0);
  });

  it("blocks reads paused inside Secrets after session replacement, rejects unknown/invalidated cursors, serializes last-row cleanup with an in-flight link, resumes interrupted Remove on restart, and exposes app cutoff renewingSoon", async () => {
    const { secrets, service, savedOutsideData } = setupService();
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });
    await service.bank.aspsps("NL");

    // 1. Link Rabobank with omitted valid_until so maxValidUntil drives the cutoff notice.
    standIn.omitValidUntil = true;
    const s1 = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const st1 = new URL(s1.url).searchParams.get("state") ?? "";
    const { id: raboId } = await service.bank.linkFinish({
      linkId: s1.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(st1)}`,
    });
    standIn.omitValidUntil = false;
    service.setRule(raboId, "balances", true);
    service.setRule(raboId, "transactions", true);

    // 1a. 175 days later (within 7 days of 180-day app cutoff): renewingSoon is true with maxValidUntil exposed.
    clock += 175 * 24 * 60 * 60 * 1000;
    const nearCutoffRow = service.view().integrations.find((r) => r.id === raboId);
    expect(nearCutoffRow?.bank?.validUntil).toBeNull();
    expect(nearCutoffRow?.bank?.maxValidUntil).toBeTypeOf("number");
    expect(nearCutoffRow?.bank?.renewingSoon).toBe(true);
    clock -= 175 * 24 * 60 * 60 * 1000;

    // 2. Unknown continuation_key is refused immediately with 0 HTTP calls.
    const txCallsBeforeUnknown = standIn.transactionCalls;
    const unknownCursor = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      account: "uid-rabo-1",
      continuation_key: "forged-cursor",
    });
    expect(unknownCursor.refused).toBe("invalid");
    expect(standIn.transactionCalls).toBe(txCallsBeforeUnknown);

    // 3. Dispatch held inside Secrets while renewal replaces sessionId (reusing uid-rabo-1):
    // beforeSend aborts because expect.sessionId !== current.sessionId, sending 0 HTTP calls.
    let releaseSecretsPause!: () => void;
    let pausedOnce = false;
    const secretsPaused = new Promise<void>((resolve) => {
      standIn.beforeSecretsUse = async (path) => {
        if (pausedOnce || !path.includes("/balances")) return;
        pausedOnce = true;
        resolve();
        await new Promise<void>((done) => {
          releaseSecretsPause = done;
        });
      };
    });
    const balanceCallsBeforeSecretsPause = standIn.balanceCalls;
    const pausedBalance = service.call({ kind: "firstmate" }, "Rabobank", "balances", {});
    await secretsPaused;
    // Renew Rabobank with a new sessionId while reusing the exact same uid-rabo-1!
    standIn.nextSessionId = "sess-rabo-replaced-same-uid";
    const renewS = await service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
      rowId: raboId,
    });
    const renewSt = new URL(renewS.url).searchParams.get("state") ?? "";
    await service.bank.linkFinish({
      linkId: renewS.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(renewSt)}`,
    });
    standIn.nextSessionId = undefined;
    releaseSecretsPause();
    const pausedRes = await pausedBalance;
    standIn.beforeSecretsUse = undefined;
    expect(pausedRes.refused).toBe("refused");
    expect(standIn.balanceCalls).toBe(balanceCallsBeforeSecretsPause);

    // 4. Installed Data Delete invalidates a saved continuation_key so resume cannot claim completeness.
    // Spend 2 more reads so only 1 slot remains (1 was already reserved by pausedBalance).
    await service.call({ kind: "firstmate" }, "Rabobank", "balances", { refresh: true });
    await service.call({ kind: "firstmate" }, "Rabobank", "balances", { refresh: true });
    const partialTx = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      account: "uid-rabo-1",
      refresh: true,
    });
    const partialData = JSON.parse(fencedSpans(partialTx.text)[0]?.words ?? "{}") as {
      accounts: Array<{ next_continuation_key?: string }>;
    };
    expect(partialData.accounts[0]?.next_continuation_key).toBe("page-2");
    await savedOutsideData.deleteNow();
    clock += 25 * 60 * 60 * 1000;
    const staleCursorRes = await service.call({ kind: "firstmate" }, "Rabobank", "transactions", {
      account: "uid-rabo-1",
      continuation_key: "page-2",
    });
    expect(staleCursorRes.refused).toBe("invalid");

    // 5. Last-row Remove overlapping an in-flight Knab link does NOT forget the key;
    // Knab finishes cleanly and keeps the key.
    let releaseKnabExchange!: () => void;
    const knabExchangeStarted = new Promise<void>((resolve) => {
      standIn.holdSessionExchange = () => {
        resolve();
        return new Promise<void>((done) => {
          releaseKnabExchange = done;
        });
      };
    });
    const knabStart = await service.bank.linkStart({
      bank: "Knab",
      country: "NL",
      psuType: "business",
    });
    const knabSt = new URL(knabStart.url).searchParams.get("state") ?? "";
    const knabFinishPromise = service.bank.linkFinish({
      linkId: knabStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-knab&state=${encodeURIComponent(knabSt)}`,
    });
    await knabExchangeStarted;
    // Remove the only existing row (Rabobank) while Knab's /sessions is in flight.
    await service.remove(raboId);
    expect(await secrets.entries()).toHaveLength(1);
    releaseKnabExchange();
    const { id: knabId } = await knabFinishPromise;
    standIn.holdSessionExchange = undefined;
    expect(service.view().integrations.map((r) => r.id)).toEqual([knabId]);
    expect(await secrets.entries()).toHaveLength(1);

    // 6. Crash recovery: simulate an interrupted Remove that persisted pendingRevocations +
    // pendingRemovals + pendingKeyForget BEFORE dropping the row from bank.json. Restarting and
    // running pruneExpiredCache() must drop the lingering row, revoke its session, and forget the key.
    const appBeforeCrash = JSON.parse(readFileSync(join(root, "bank-app.json"), "utf8"));
    writeFileSync(
      join(root, "bank-app.json"),
      JSON.stringify({
        ...appBeforeCrash,
        pendingRevocations: ["sess-knab-1"],
        pendingRemovals: ["sess-knab-1"],
        pendingKeyForget: true,
      }),
    );
    secrets.restart();
    const crashedRestart = setupService(secrets);
    await crashedRestart.service.bank.pruneExpiredCache();
    expect(crashedRestart.service.view().integrations).toHaveLength(0);
    expect(standIn.deletedSessions).toContain("sess-knab-1");
    expect(await secrets.entries()).toHaveLength(0);

    // 7. Last-row Remove overlapping a pending link that is later cancelled still forgets the key,
    // and missing maximum_consent_validity in /aspsps never widens a previously verified shorter cap.
    const ninetyDays = 90 * 24 * 60 * 60;
    standIn.raboMaxConsentSeconds = ninetyDays;
    await crashedRestart.service.bank.prepare();
    await crashedRestart.service.bank.saveApp({ appId: "eb-app-1" });
    await crashedRestart.service.bank.aspsps("NL");
    const r90Start = await crashedRestart.service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const r90St = new URL(r90Start.url).searchParams.get("state") ?? "";
    const { id: r90Id } = await crashedRestart.service.bank.linkFinish({
      linkId: r90Start.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(r90St)}`,
    });
    // Now /aspsps omits maximum_consent_validity on a fresh process: renewal MUST keep 90 days, not 180.
    standIn.omitAspspMaxConsent = true;
    secrets.restart();
    const coldRenew = setupService(secrets);
    await coldRenew.service.bank.aspsps("NL");
    const coldStart = await coldRenew.service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
      rowId: r90Id,
    });
    const coldSt = new URL(coldStart.url).searchParams.get("state") ?? "";
    standIn.omitValidUntil = true;
    await coldRenew.service.bank.linkFinish({
      linkId: coldStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(coldSt)}`,
    });
    standIn.omitValidUntil = false;
    standIn.omitAspspMaxConsent = false;
    const renewedRow = coldRenew.service.view().integrations.find((r) => r.id === r90Id);
    expect(renewedRow?.bank?.maxValidUntil).toBe(clock + ninetyDays * 1000);

    // Start a pending Knab link, remove the last Rabobank row, then let the pending Knab link
    // expire while Settings is idle: pruneExpiredCache() must prune it and forget the hidden key.
    await coldRenew.service.bank.linkStart({
      bank: "Knab",
      country: "NL",
      psuType: "business",
    });
    await coldRenew.service.remove(r90Id);
    expect(await secrets.entries()).toHaveLength(1);
    clock += 16 * 60 * 1000;
    await coldRenew.service.bank.pruneExpiredCache();
    expect(await secrets.entries()).toHaveLength(0);

    // 8. When the initial /aspsps omits maximum_consent_validity, no verified cap is saved,
    // so cold renewal refuses if /aspsps fails instead of treating 180d as verified.
    standIn.omitAspspMaxConsent = true;
    await coldRenew.service.bank.prepare();
    await coldRenew.service.bank.saveApp({ appId: "eb-app-1" });
    await coldRenew.service.bank.aspsps("NL");
    const uStart = await coldRenew.service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
    });
    const uSt = new URL(uStart.url).searchParams.get("state") ?? "";
    const { id: uId } = await coldRenew.service.bank.linkFinish({
      linkId: uStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(uSt)}`,
    });
    standIn.omitAspspMaxConsent = false;
    secrets.restart();
    const unverifiedRestart = setupService(secrets);
    standIn.aspspsStatusOverride = 503;
    await expect(
      unverifiedRestart.service.bank.linkStart({
        bank: "Rabobank",
        country: "NL",
        psuType: "personal",
        rowId: uId,
      }),
    ).rejects.toThrow();
    standIn.aspspsStatusOverride = undefined;

    // 9. Observe the REAL linkFinish journal write at an interrupted crash boundary (no seeded
    // journal!): interrupt BankConnectionsStore.prototype.write right after finishLink's first
    // durable bank-app.json write.
    standIn.deletedSessions = [];
    standIn.nextSessionId = "sess-rabo-journal-new";
    await unverifiedRestart.service.bank.aspsps("NL");
    const jStart = await unverifiedRestart.service.bank.linkStart({
      bank: "Rabobank",
      country: "NL",
      psuType: "personal",
      rowId: uId,
    });
    const jSt = new URL(jStart.url).searchParams.get("state") ?? "";
    const appWrites: Array<{ pendingRevocations: string[]; pendingKeyForget: boolean }> = [];
    const origAppWrite = BankAppStore.prototype.write;
    const appSpy = vi.spyOn(BankAppStore.prototype, "write").mockImplementation(function (
      this: BankAppStore,
      data,
    ) {
      appWrites.push({
        pendingRevocations: [...data.pendingRevocations],
        pendingKeyForget: data.pendingKeyForget,
      });
      return origAppWrite.call(this, data);
    });
    const crashSpy = vi
      .spyOn(BankConnectionsStore.prototype, "write")
      .mockImplementationOnce(() => {
        throw new Error("simulated crash before bank.json write");
      });
    try {
      await expect(
        unverifiedRestart.service.bank.linkFinish({
          linkId: jStart.linkId,
          address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rabo&state=${encodeURIComponent(jSt)}`,
        }),
      ).rejects.toThrow(/simulated crash/);
    } finally {
      appSpy.mockRestore();
      crashSpy.mockRestore();
    }
    standIn.nextSessionId = undefined;
    // Assert the VERY FIRST persisted app write atomically recorded BOTH old and new session IDs.
    expect(appWrites).toHaveLength(1);
    expect(appWrites[0]?.pendingRevocations).toContain("sess-rabo-1");
    expect(appWrites[0]?.pendingRevocations).toContain("sess-rabo-journal-new");
    // Restart and run prepare(): must preserve active sess-rabo-1 and revoke unused sess-rabo-journal-new.
    secrets.restart();
    const renewalRestart = setupService(secrets);
    await renewalRestart.service.bank.prepare();
    expect(renewalRestart.service.view().integrations.map((r) => r.id)).toEqual([uId]);
    expect(standIn.deletedSessions).toContain("sess-rabo-journal-new");
    expect(standIn.deletedSessions).not.toContain("sess-rabo-1");

    // (b) Committed renewal crash (bank.json has new active sess-rabo-1, journal has superseded
    //     sess-rabo-superseded-old and sess-rabo-1): pruneExpiredCache() revokes old, keeps active.
    standIn.deletedSessions = [];
    const appForCommittedCrash = JSON.parse(readFileSync(join(root, "bank-app.json"), "utf8"));
    writeFileSync(
      join(root, "bank-app.json"),
      JSON.stringify({
        ...appForCommittedCrash,
        pendingRevocations: ["sess-rabo-superseded-old", "sess-rabo-1"],
        pendingRemovals: [],
      }),
    );
    secrets.restart();
    const committedRestart = setupService(secrets);
    await committedRestart.service.bank.pruneExpiredCache();
    expect(committedRestart.service.view().integrations.map((r) => r.id)).toEqual([uId]);
    expect(standIn.deletedSessions).toContain("sess-rabo-superseded-old");
    expect(standIn.deletedSessions).not.toContain("sess-rabo-1");

    // 10. Resumed transactions request spanning page 1's 30-day cutoff during HTTP await:
    // expired page-1 items must NOT reappear in output or cache, and unretained cursor must NOT be advertised.
    committedRestart.service.setRule(uId, "balances", true);
    committedRestart.service.setRule(uId, "transactions", true);
    // Spend 3 reads so page 1 uses slot 4 and returns next_continuation_key = "page-2".
    await committedRestart.service.call({ kind: "firstmate" }, "Rabobank", "balances", {
      refresh: true,
    });
    await committedRestart.service.call({ kind: "firstmate" }, "Rabobank", "balances", {
      refresh: true,
    });
    await committedRestart.service.call({ kind: "firstmate" }, "Rabobank", "balances", {
      refresh: true,
    });
    const spanPage1At = clock;
    const spanP1 = await committedRestart.service.call(
      { kind: "firstmate" },
      "Rabobank",
      "transactions",
      { account: "uid-rabo-1", refresh: true },
    );
    const spanP1Data = JSON.parse(fencedSpans(spanP1.text)[0]?.words ?? "{}") as {
      accounts: Array<{ next_continuation_key?: string }>;
    };
    expect(spanP1Data.accounts[0]?.next_continuation_key).toBe("page-2");
    // Advance to 1 second before page 1's 30-day cutoff, spend 3 reads so page 2 uses slot 4
    // and stops with provider-supplied next cursor "page-3" while crossing the 30-day cutoff.
    clock = spanPage1At + 30 * 24 * 60 * 60 * 1000 - 1000;
    await committedRestart.service.call({ kind: "firstmate" }, "Rabobank", "balances", {
      refresh: true,
    });
    await committedRestart.service.call({ kind: "firstmate" }, "Rabobank", "balances", {
      refresh: true,
    });
    await committedRestart.service.call({ kind: "firstmate" }, "Rabobank", "balances", {
      refresh: true,
    });
    standIn.page2NextCursor = "page-3";
    standIn.holdTransactionsResponse = async () => {
      clock = spanPage1At + 30 * 24 * 60 * 60 * 1000 + 5000;
    };
    const spanP2 = await committedRestart.service.call(
      { kind: "firstmate" },
      "Rabobank",
      "transactions",
      { account: "uid-rabo-1", continuation_key: "page-2" },
    );
    standIn.holdTransactionsResponse = undefined;
    standIn.page2NextCursor = undefined;
    const spanP2Data = JSON.parse(fencedSpans(spanP2.text)[0]?.words ?? "{}") as {
      incomplete?: boolean;
      accounts: Array<{ next_continuation_key?: string }>;
      transactions: Array<{ entry_reference?: string | null }>;
    };
    expect(spanP2Data.incomplete).toBe(true);
    expect(spanP2Data.accounts[0]?.next_continuation_key).toBeUndefined();
    expect(spanP2Data.transactions.some((t) => t.entry_reference === "tx-1")).toBe(false);
    const spanCache = JSON.parse(readFileSync(join(root, "bank-cache.json"), "utf8"));
    const cachedTxs: Array<{ entryReference?: string | null }> =
      spanCache["hash-rabo-1"]?.transactions ?? [];
    expect(cachedTxs.some((t) => t.entryReference === "tx-1")).toBe(false);

    // 11. Settings Data Delete during an in-flight transactions read (generation mismatch):
    // must NOT return pre-Delete pages to the caller.
    clock += 25 * 60 * 60 * 1000;
    let releaseDeleteRace!: () => void;
    let deleteRaceHeld = false;
    const deleteRaceStarted = new Promise<void>((resolve) => {
      standIn.holdTransactionsResponse = () => {
        if (deleteRaceHeld) return Promise.resolve();
        deleteRaceHeld = true;
        resolve();
        return new Promise<void>((done) => {
          releaseDeleteRace = done;
        });
      };
    });
    const deleteRaceCall = committedRestart.service.call(
      { kind: "firstmate" },
      "Rabobank",
      "transactions",
      { account: "uid-rabo-1", refresh: true },
    );
    await deleteRaceStarted;
    await committedRestart.savedOutsideData.deleteNow();
    releaseDeleteRace();
    const deleteRaceRes = await deleteRaceCall;
    standIn.holdTransactionsResponse = undefined;
    expect(deleteRaceRes.refused).toBe("refused");
    expect(deleteRaceRes.text).not.toContain("Albert Heijn");
  });

  // INA-143 part 2 (bank-revolut-paypal): duplicate bank rows get clean numbered default names
  // (e.g. "PayPal 2") instead of clash-repair bracketed ids, and Revolut EUR/USD sessions plus
  // PayPal multi-currency XXX wallets keep every currency intact across accounts, balances, and
  // transactions.
  it("gives duplicate bank rows clean numbered default names and preserves Revolut EUR/USD and PayPal XXX multi-currency reads", async () => {
    const { secrets, service } = setupService();
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });

    standIn.extraAspsps = [
      {
        name: "Revolut",
        country: "NL",
        bic: "REVOLT21",
        beta: false,
        maximum_consent_validity: 15552000,
        psu_types: ["personal", "business"],
      },
      {
        name: "PayPal",
        country: "NL",
        beta: false,
        maximum_consent_validity: 15552000,
        psu_types: ["personal", "business"],
      },
    ];

    const { banks } = await service.bank.aspsps("NL");
    expect(banks.map((b) => b.name)).toEqual(["Knab", "PayPal", "Rabobank", "Revolut"]);

    // 1. Link Revolut holding both a EUR account and a USD account in one session (sharing an IBAN).
    standIn.nextSessionBank = "Revolut";
    standIn.nextSessionId = "sess-revolut-1";
    standIn.nextSessionAccounts = [
      {
        uid: "uid-rev-eur",
        account_id: { iban: "LT123250098765432100", other: null },
        currency: "EUR",
        name: "Revolut EUR",
        cash_account_type: "CACC",
        identification_hash: "hash-rev-eur",
        usage: "PRIV",
      },
      {
        uid: "uid-rev-usd",
        account_id: { iban: "LT123250098765432100", other: null },
        currency: "USD",
        name: "Revolut USD",
        cash_account_type: "CACC",
        identification_hash: "hash-rev-usd",
        usage: "PRIV",
      },
    ];
    standIn.balancesByUid = {
      "uid-rev-eur": [
        {
          name: "Closing available",
          balance_amount: { amount: "1250.40", currency: "EUR" },
          balance_type: "CLAV",
          reference_date: "2026-12-17",
        },
      ],
      "uid-rev-usd": [
        {
          name: "Closing available",
          balance_amount: { amount: "840.25", currency: "USD" },
          balance_type: "CLAV",
          reference_date: "2026-12-17",
        },
      ],
      "uid-pp-1": [
        {
          name: "Available EUR",
          balance_amount: { amount: "125.50", currency: "EUR" },
          balance_type: "ITAV",
          reference_date: "2026-12-17",
        },
        {
          name: "Available USD",
          balance_amount: { amount: "42.00", currency: "USD" },
          balance_type: "ITAV",
          reference_date: "2026-12-17",
        },
      ],
      "uid-pp-2": [
        {
          name: "Available EUR",
          balance_amount: { amount: "18.75", currency: "EUR" },
          balance_type: "ITAV",
          reference_date: "2026-12-17",
        },
      ],
    };
    standIn.transactionsByUid = {
      "uid-rev-eur": [
        {
          entry_reference: "rev-eur-tx-1",
          booking_date: "2026-12-16",
          value_date: "2026-12-16",
          status: "BOOK",
          credit_debit_indicator: "DBIT",
          transaction_amount: { amount: "19.90", currency: "EUR" },
          creditor: { name: "NS Groep" },
          remittance_information: ["Train ticket"],
        },
      ],
      "uid-rev-usd": [
        {
          entry_reference: "rev-usd-tx-1",
          booking_date: "2026-12-16",
          value_date: "2026-12-16",
          status: "BOOK",
          credit_debit_indicator: "DBIT",
          transaction_amount: { amount: "29.00", currency: "USD" },
          creditor: { name: "Cloud Host Inc" },
          remittance_information: ["Monthly server"],
        },
      ],
      "uid-pp-1": [
        {
          entry_reference: "pp-eur-tx-1",
          booking_date: "2026-12-15",
          value_date: "2026-12-15",
          status: "BOOK",
          credit_debit_indicator: "DBIT",
          transaction_amount: { amount: "14.99", currency: "EUR" },
          creditor: { name: "Bookshop EU" },
          remittance_information: ["Paperback"],
        },
        {
          entry_reference: "pp-usd-tx-1",
          booking_date: "2026-12-16",
          value_date: "2026-12-16",
          status: "BOOK",
          credit_debit_indicator: "CRDT",
          transaction_amount: { amount: "55.00", currency: "USD" },
          debtor: { name: "Refund US" },
          remittance_information: ["Order refund"],
        },
      ],
      "uid-pp-2": [
        {
          entry_reference: "pp2-eur-tx-1",
          booking_date: "2026-12-16",
          value_date: "2026-12-16",
          status: "BOOK",
          credit_debit_indicator: "DBIT",
          transaction_amount: { amount: "7.50", currency: "EUR" },
          creditor: { name: "Cafe" },
          remittance_information: ["Lunch"],
        },
      ],
    };

    const revStart = await service.bank.linkStart({
      bank: "Revolut",
      country: "NL",
      psuType: "personal",
    });
    const revState = new URL(revStart.url).searchParams.get("state") ?? "";
    const { id: revId } = await service.bank.linkFinish({
      linkId: revStart.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-rev&state=${encodeURIComponent(revState)}`,
    });

    service.setRule(revId, "accounts", true);
    service.setRule(revId, "balances", true);
    service.setRule(revId, "transactions", true);

    const revAccountsRes = await service.call({ kind: "firstmate" }, "Revolut", "accounts", {});
    const revAccountsData = JSON.parse(fencedSpans(revAccountsRes.text)[0]?.words ?? "{}") as {
      accounts: Array<{ id: string; currency: string; iban: string | null }>;
    };
    expect(revAccountsData.accounts).toHaveLength(2);
    expect(revAccountsData.accounts.map((a) => ({ id: a.id, currency: a.currency }))).toEqual([
      { id: "hash-rev-eur", currency: "EUR" },
      { id: "hash-rev-usd", currency: "USD" },
    ]);

    const revBalRes = await service.call({ kind: "firstmate" }, "Revolut", "balances", {});
    const revBalData = JSON.parse(fencedSpans(revBalRes.text)[0]?.words ?? "{}") as {
      accounts: Array<{
        account_id: string;
        balances: Array<{ amount: string; currency: string }>;
      }>;
    };
    expect(
      revBalData.accounts.map((a) => ({
        id: a.account_id,
        balances: a.balances.map((b) => ({ amount: b.amount, currency: b.currency })),
      })),
    ).toEqual([
      { id: "hash-rev-eur", balances: [{ amount: "1250.40", currency: "EUR" }] },
      { id: "hash-rev-usd", balances: [{ amount: "840.25", currency: "USD" }] },
    ]);

    const revTxRes = await service.call({ kind: "firstmate" }, "Revolut", "transactions", {});
    const revTxData = JSON.parse(fencedSpans(revTxRes.text)[0]?.words ?? "{}") as {
      transactions: Array<{ entry_reference: string; amount: string; currency: string }>;
    };
    expect(
      revTxData.transactions.map((t) => ({
        ref: t.entry_reference,
        amount: t.amount,
        currency: t.currency,
      })),
    ).toEqual([
      { ref: "rev-eur-tx-1", amount: "19.90", currency: "EUR" },
      { ref: "rev-usd-tx-1", amount: "29.00", currency: "USD" },
    ]);

    // 2. Link first personal PayPal multi-currency wallet (account currency XXX, no IBAN, EUR + USD balances).
    standIn.nextSessionBank = "PayPal";
    standIn.nextSessionId = "sess-paypal-1";
    standIn.nextSessionAccounts = [
      {
        uid: "uid-pp-1",
        account_id: { other: { identification: "paypal-wallet-1" } },
        currency: "XXX",
        name: "PayPal",
        cash_account_type: "CACC",
        identification_hash: "hash-pp-1",
        usage: "PRIV",
      },
    ];
    const pp1Start = await service.bank.linkStart({
      bank: "PayPal",
      country: "NL",
      psuType: "personal",
    });
    const pp1State = new URL(pp1Start.url).searchParams.get("state") ?? "";
    const { id: pp1Id } = await service.bank.linkFinish({
      linkId: pp1Start.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-pp1&state=${encodeURIComponent(pp1State)}`,
    });

    // 3. Link second personal PayPal wallet: must get clean default name "PayPal 2" with no rename notice.
    standIn.nextSessionBank = "PayPal";
    standIn.nextSessionId = "sess-paypal-2";
    standIn.nextSessionAccounts = [
      {
        uid: "uid-pp-2",
        account_id: { other: { identification: "paypal-wallet-2" } },
        currency: "XXX",
        name: "PayPal",
        cash_account_type: "CACC",
        identification_hash: "hash-pp-2",
        usage: "PRIV",
      },
    ];
    const pp2Start = await service.bank.linkStart({
      bank: "PayPal",
      country: "NL",
      psuType: "personal",
    });
    const pp2State = new URL(pp2Start.url).searchParams.get("state") ?? "";
    const { id: pp2Id, view: afterSecondPayPal } = await service.bank.linkFinish({
      linkId: pp2Start.linkId,
      address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-pp2&state=${encodeURIComponent(pp2State)}`,
    });

    expect(pp1Id).toBe("bank-paypal");
    expect(pp2Id).toBe("bank-paypal-2");
    const pp1Row = afterSecondPayPal.integrations.find((r) => r.id === pp1Id);
    const pp2Row = afterSecondPayPal.integrations.find((r) => r.id === pp2Id);
    expect(pp1Row?.name).toBe("PayPal");
    expect(pp1Row?.renamed).toBeUndefined();
    expect(pp2Row?.name).toBe("PayPal 2");
    expect(pp2Row?.renamed).toBeUndefined();

    service.setRule(pp1Id, "accounts", true);
    service.setRule(pp1Id, "balances", true);
    service.setRule(pp1Id, "transactions", true);
    service.setRule(pp2Id, "balances", true);

    const pp1AccountsRes = await service.call({ kind: "firstmate" }, "PayPal", "accounts", {});
    const pp1AccountsData = JSON.parse(fencedSpans(pp1AccountsRes.text)[0]?.words ?? "{}") as {
      accounts: Array<{ id: string; currency: string; iban: string | null }>;
    };
    expect(pp1AccountsData.accounts).toEqual([
      expect.objectContaining({ id: "hash-pp-1", currency: "XXX", iban: null }),
    ]);

    const pp1BalRes = await service.call({ kind: "firstmate" }, "PayPal", "balances", {});
    const pp1BalData = JSON.parse(fencedSpans(pp1BalRes.text)[0]?.words ?? "{}") as {
      accounts: Array<{
        account_id: string;
        balances: Array<{ amount: string; currency: string }>;
      }>;
    };
    expect(
      pp1BalData.accounts[0]?.balances.map((b) => ({ amount: b.amount, currency: b.currency })),
    ).toEqual([
      { amount: "125.50", currency: "EUR" },
      { amount: "42.00", currency: "USD" },
    ]);

    const pp1TxRes = await service.call({ kind: "firstmate" }, "PayPal", "transactions", {});
    const pp1TxData = JSON.parse(fencedSpans(pp1TxRes.text)[0]?.words ?? "{}") as {
      transactions: Array<{ entry_reference: string; amount: string; currency: string }>;
    };
    expect(
      pp1TxData.transactions.map((t) => ({
        ref: t.entry_reference,
        amount: t.amount,
        currency: t.currency,
      })),
    ).toEqual([
      { ref: "pp-usd-tx-1", amount: "55.00", currency: "USD" },
      { ref: "pp-eur-tx-1", amount: "14.99", currency: "EUR" },
    ]);

    // Second PayPal row is independently addressable as "PayPal 2".
    const pp2BalRes = await service.call({ kind: "firstmate" }, "PayPal 2", "balances", {});
    const pp2BalData = JSON.parse(fencedSpans(pp2BalRes.text)[0]?.words ?? "{}") as {
      accounts: Array<{ balances: Array<{ amount: string; currency: string }> }>;
    };
    expect(
      pp2BalData.accounts[0]?.balances.map((b) => ({ amount: b.amount, currency: b.currency })),
    ).toEqual([{ amount: "18.75", currency: "EUR" }]);

    // 4. Persisted clean names survive restart, and removing "PayPal" does not rename "PayPal 2".
    secrets.restart();
    const restarted = setupService(secrets);
    expect(
      restarted.service
        .view()
        .integrations.filter((r) => r.bank?.bank === "PayPal")
        .map((r) => ({ id: r.id, name: r.name, renamed: r.renamed })),
    ).toEqual([
      { id: "bank-paypal", name: "PayPal", renamed: undefined },
      { id: "bank-paypal-2", name: "PayPal 2", renamed: undefined },
    ]);

    await restarted.service.remove(pp1Id);
    expect(
      restarted.service
        .view()
        .integrations.filter((r) => r.bank?.bank === "PayPal")
        .map((r) => ({ id: r.id, name: r.name, renamed: r.renamed })),
    ).toEqual([{ id: "bank-paypal-2", name: "PayPal 2", renamed: undefined }]);
  });
});
