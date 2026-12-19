import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BANK_DEFAULT_REDIRECT_URL } from "@shared/bank";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { IntegrationsService } from "../../service";
import { IntegrationSettingsStore } from "../../store";
import { bankIntegration } from "./bankIntegration";

/**
 * End-to-end core tests for INA-143 part 2 (bank-revolut-paypal):
 * - Duplicate rows of the same bank get clean numbered default names ("PayPal 2",
 *   "PayPal 3") instead of clash-repair bracketed ids, persist across restart,
 *   and stay stable if the first row is removed.
 * - Revolut sessions holding a EUR account and a USD account and PayPal
 *   multi-currency wallets whose account currency is XXX with EUR and USD
 *   balances preserve each currency across accounts, balances, and transactions.
 * - INA-287: a second PayPal row renamed to a name of the person's own is reached
 *   by that name everywhere, and keeps it through Sign in again and a restart.
 */

type StandInState = {
  nextSessionBank: string;
  nextSessionId: string;
  nextSessionAccounts: Record<string, unknown>[];
  balancesByUid: Record<string, Record<string, unknown>[]>;
  transactionsByUid: Record<string, Record<string, unknown>[]>;
  deletedSessions: string[];
};

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return chunks.length
    ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
    : {};
}

describe("BankIntegration Revolut EUR/USD, PayPal XXX multi-currency, and duplicate row naming", () => {
  let root: string;
  let server: ReturnType<typeof createServer>;
  let baseUrl: string;
  let clock: number;
  let standIn: StandInState;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "inf-bank-rev-pp-"));
    clock = Date.UTC(2026, 11, 17, 10, 0, 0);
    standIn = {
      nextSessionBank: "Revolut",
      nextSessionId: "sess-revolut-1",
      nextSessionAccounts: [],
      balancesByUid: {},
      transactionsByUid: {},
      deletedSessions: [],
    };

    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/aspsps") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            aspsps: [
              {
                name: "Rabobank",
                country: "NL",
                bic: "RABONL2U",
                beta: false,
                maximum_consent_validity: 15552000,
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
        await readJsonBody(req);
        const validUntil = new Date(clock + 180 * 24 * 60 * 60 * 1000).toISOString();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            session_id: standIn.nextSessionId,
            aspsp: { name: standIn.nextSessionBank, country: "NL" },
            psu_type: "personal",
            access: {
              valid_until: validUntil,
              balances: true,
              transactions: true,
              accounts: null,
            },
            accounts: standIn.nextSessionAccounts,
          }),
        );
        return;
      }
      if (req.method === "DELETE" && url.pathname.startsWith("/sessions/")) {
        standIn.deletedSessions.push(url.pathname.slice("/sessions/".length));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "OK" }));
        return;
      }
      if (req.method === "GET" && /^\/accounts\/[^/]+\/balances$/.test(url.pathname)) {
        const uid = url.pathname.split("/")[2] ?? "";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ balances: standIn.balancesByUid[uid] ?? [] }));
        return;
      }
      if (req.method === "GET" && /^\/accounts\/[^/]+\/transactions$/.test(url.pathname)) {
        const uid = url.pathname.split("/")[2] ?? "";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ transactions: standIn.transactionsByUid[uid] ?? [] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  function setupService(existingSecrets?: ReturnType<typeof integrationKeys>) {
    const secrets = existingSecrets ?? integrationKeys();
    const binding = bankIntegration({
      root,
      keys: secrets.keys,
      baseUrl,
      allowLoopbackBaseUrl: true,
      now: () => clock,
      changed: () => {},
    });
    const service = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(root),
      now: () => clock,
    });
    return { secrets, service };
  }

  it("gives duplicate bank rows clean numbered default names and preserves Revolut EUR/USD and PayPal XXX multi-currency reads", async () => {
    const { secrets, service } = setupService();
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });

    const { banks } = await service.bank.aspsps("NL");
    expect(banks.map((b) => b.name)).toEqual(["Knab", "PayPal", "Rabobank", "Revolut"]);

    // 1. Revolut session holding both a EUR account and a USD account (sharing an IBAN).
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

    // 2. First personal PayPal multi-currency wallet (account currency XXX, no IBAN, EUR + USD balances).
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

    // 3. Second personal PayPal wallet: clean default name "PayPal 2", no clash-repair rename notice.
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

    const pp2BalRes = await service.call({ kind: "firstmate" }, "PayPal 2", "balances", {});
    const pp2BalData = JSON.parse(fencedSpans(pp2BalRes.text)[0]?.words ?? "{}") as {
      accounts: Array<{ balances: Array<{ amount: string; currency: string }> }>;
    };
    expect(
      pp2BalData.accounts[0]?.balances.map((b) => ({ amount: b.amount, currency: b.currency })),
    ).toEqual([{ amount: "18.75", currency: "EUR" }]);

    // 4. Persisted clean names survive restart, and removing "PayPal" leaves "PayPal 2" unchanged.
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

  it("reaches a renamed PayPal row by its own name, keeps the name through Sign in again and a restart, and gives back PayPal 2 when emptied", async () => {
    const { secrets, service } = setupService();
    await service.bank.prepare();
    await service.bank.saveApp({ appId: "eb-app-1" });
    standIn.balancesByUid = {
      "uid-pp-2": [
        {
          name: "Available EUR",
          balance_amount: { amount: "18.75", currency: "EUR" },
          balance_type: "ITAV",
          reference_date: "2026-12-17",
        },
      ],
    };
    const link = async (session: string, uid: string, rowId?: string) => {
      standIn.nextSessionBank = "PayPal";
      standIn.nextSessionId = session;
      standIn.nextSessionAccounts = [
        {
          uid,
          account_id: { other: { identification: `paypal-wallet-${uid}` } },
          currency: "XXX",
          name: "PayPal",
          cash_account_type: "CACC",
          identification_hash: `hash-${uid}`,
          usage: "PRIV",
        },
      ];
      const start = await service.bank.linkStart({
        bank: "PayPal",
        country: "NL",
        psuType: "personal",
        ...(rowId ? { rowId } : {}),
      });
      const state = new URL(start.url).searchParams.get("state") ?? "";
      return service.bank.linkFinish({
        linkId: start.linkId,
        address: `${BANK_DEFAULT_REDIRECT_URL}?code=code-${session}&state=${encodeURIComponent(state)}`,
      });
    };
    await link("sess-paypal-1", "uid-pp-1");
    const { id: pp2Id } = await link("sess-paypal-2", "uid-pp-2");
    expect(pp2Id).toBe("bank-paypal-2");
    service.setRule(pp2Id, "balances", true);

    const renamed = service.configure(pp2Id, { name: "PayPal business" });
    expect(
      renamed.integrations.map((r) => ({ id: r.id, name: r.name, renamed: r.renamed })),
    ).toEqual([
      { id: "bank-paypal", name: "PayPal", renamed: undefined },
      { id: "bank-paypal-2", name: "PayPal business", renamed: undefined },
    ]);

    // The first mate's list and the crew's roster name the row as the person named it.
    expect(
      service
        .rosterLine()
        ?.split("; ")
        .map((line) => line.split(" (")[0]),
    ).toEqual(["PayPal", "PayPal business"]);
    expect(
      service
        .roster()
        .filter((entry) => entry.kind === "bank")
        .map((entry) => [entry.id, entry.name]),
    ).toEqual([
      ["bank-paypal", "PayPal"],
      ["bank-paypal-2", "PayPal business"],
    ]);

    const byNewName = await service.call({ kind: "firstmate" }, "PayPal business", "balances", {});
    const balances = JSON.parse(fencedSpans(byNewName.text)[0]?.words ?? "{}") as {
      accounts: Array<{ balances: Array<{ amount: string; currency: string }> }>;
    };
    expect(
      balances.accounts[0]?.balances.map((b) => ({ amount: b.amount, currency: b.currency })),
    ).toEqual([{ amount: "18.75", currency: "EUR" }]);
    const byOldName = await service.call({ kind: "firstmate" }, "PayPal 2", "balances", {});
    expect(byOldName.text).toBe(
      'No integration named "PayPal 2". Connected: PayPal, PayPal business.',
    );

    // A name another row holds is refused and changes nothing.
    expect(() => service.configure(pp2Id, { name: "PayPal" })).toThrow(
      "An integration is already named PayPal. Choose another name.",
    );
    expect(service.view().integrations.find((r) => r.id === pp2Id)?.name).toBe("PayPal business");

    // Sign in again renews the same row, so the name stays.
    const renewed = await link("sess-paypal-2b", "uid-pp-2", pp2Id);
    expect(renewed.id).toBe(pp2Id);
    expect(standIn.deletedSessions).toContain("sess-paypal-2");
    expect(renewed.view.integrations.find((r) => r.id === pp2Id)?.name).toBe("PayPal business");

    secrets.restart();
    const restarted = setupService(secrets).service;
    expect(restarted.view().integrations.map((r) => r.name)).toEqual(["PayPal", "PayPal business"]);

    // An empty name goes back to the numbered name the row was given.
    const reset = restarted.configure(pp2Id, { name: null });
    expect(reset.integrations.map((r) => r.name)).toEqual(["PayPal", "PayPal 2"]);
  });
});
