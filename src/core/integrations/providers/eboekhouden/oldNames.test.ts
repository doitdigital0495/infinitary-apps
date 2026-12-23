import { describe, expect, it } from "vitest";
import { z } from "zod";
import { eboekhoudenHarness } from "../../../../../tests/helpers/eboekhoudenHarness";
import type { IntegrationActionSpec, IntegrationBinding } from "../../binding";

/**
 * Source: the approved plan of INA-426. "read, change, send_invoice and remove keep working as old
 * names": "each old call resolves to exactly one new action and follows that action's rule", and
 * "on update, Always allowed on a broad read carries to the reads it covered, Off stays Off, new
 * changes and sends start at Asks you, deletes start Off".
 */

/** The four actions as they last shipped: a saved yes is bound to these exact words. */
const SHIPPED: readonly IntegrationActionSpec[] = [
  {
    name: "read",
    label: "Read",
    effect: "reads",
    description:
      "Read this administration's bookkeeping from e-Boekhouden. resource is one of: administration (listed); linked_administration (listed); cost_center (by id or listed; filters parentId, description); email_template (listed); invoice (by id or listed; filters invoiceNumber, relationId, date); invoice_template (listed; filters name, type, active); ledger (by id or listed; filters code, category); ledger_balance (by id or listed; filters costCenterId, from, to); member (by id or listed; filters memberNumber, name, email, city); mutation (by id or listed; filters type, id, description, invoiceNumber, date); outstanding_invoice (listed; filters credDeb, invoiceNumber; requires credDeb); product (by id or listed; filters code, groupCode); product_group (listed); relation (by id or listed; filters code, type, email, name, contact, city); unit (listed; filters singular, plural). Give id to read one record. filters maps a filter to a value, and a filter may carry an operator as in name[like] with % wildcards, or name[not_eq]. Paged resources take limit (up to 2000) and offset. Answers are e-Boekhouden's own JSON.",
    input: z.looseObject({}),
  },
  {
    name: "change",
    label: "Change",
    effect: "changes",
    description:
      "Create or update one record in e-Boekhouden: record is relation, product, ledger, cost_center, member, mutation or invoice. Without id it creates; with id it updates (a mutation and an invoice are only created). body holds the record's fields and is checked against e-Boekhouden's published schema before anything is sent. A change whose outcome is unclear is never sent again: read the record before trying again.",
    input: z.looseObject({}),
  },
  {
    name: "send_invoice",
    label: "Send",
    effect: "sends",
    description:
      "Create one invoice in e-Boekhouden and email it to the customer's relation at once. body is the invoice with its email part (how it is mailed), checked against e-Boekhouden's published schema before anything is sent. An invoice without email is made with change. A send whose outcome is unclear is never sent again: read the invoice before trying again. After an answer about mail (SMTP_001 to 003, FACT_EMAIL_005) e-Boekhouden does not say whether the invoice was kept, so read the invoices before trying again.",
    input: z.looseObject({}),
  },
  {
    name: "remove",
    label: "Remove",
    effect: "changes",
    startsOff: true,
    noLasting: true,
    description:
      "Delete one cost_center or one product by id from e-Boekhouden. It starts switched off, since a deletion cannot be undone. A removal whose outcome is unclear is never sent again: read the record before trying again.",
    input: z.looseObject({}),
  },
];

/** The same connection as the build before the split offered it. */
const before = (binding: IntegrationBinding): IntegrationBinding => ({
  ...binding,
  connections: () =>
    binding.connections().map(({ splits: _splits, ...row }) => ({ ...row, actions: SHIPPED })),
});

const READS = [
  "list_administrations",
  "list_linked_administrations",
  "list_invoice_templates",
  "list_email_templates",
  "list_units",
  "list_bookings",
  "get_booking",
  "list_ledgers",
  "get_ledger",
  "list_ledger_balances",
  "get_ledger_balance",
  "list_cost_centers",
  "get_cost_center",
  "list_invoices",
  "get_invoice",
  "list_unpaid_sales_invoices",
  "list_unpaid_purchase_invoices",
  "list_relations",
  "get_relation",
  "list_products",
  "get_product",
  "list_product_groups",
  "list_members",
  "get_member",
];
const CHANGES = [
  "book_purchase_invoice",
  "book_sales_invoice",
  "book_customer_payment",
  "book_supplier_payment",
  "book_money_received",
  "book_money_sent",
  "book_journal_entry",
  "create_invoice",
  "create_relation",
  "update_relation",
  "create_product",
  "update_product",
  "create_ledger",
  "update_ledger",
  "create_cost_center",
  "update_cost_center",
  "create_member",
  "update_member",
];
const DELETES = ["delete_product", "delete_cost_center"];

async function connected() {
  const harness = await eboekhoudenHarness();
  await harness.connect();
  harness.reached();
  /** Every action's rule, by rule, as a build reads the saved choices. */
  const rules = (as?: IntegrationBinding) => {
    const byRule: Record<string, string[]> = { allow: [], ask: [], never: [] };
    for (const { name, rule } of harness.service(as).view().integrations[0]?.actions ?? [])
      byRule[rule]?.push(name);
    return byRule;
  };
  return { ...harness, rules, old: harness.service(before(harness.binding)) };
}

describe("a choice saved for a broad e-Boekhouden action", () => {
  it("carries Always allowed on read to all 24 reads, and on the emailed invoice to itself", async () => {
    const { old, rules } = await connected();
    old.setRule("eboekhouden", "read", true);
    old.setRule("eboekhouden", "send_invoice", true);
    expect(rules()).toEqual({
      allow: [...READS, "send_invoice"],
      ask: CHANGES,
      never: DELETES,
    });
  });

  it("starts every change at Asks you and every delete off, however broad the old yes was", async () => {
    const { old, rules } = await connected();
    old.setRule("eboekhouden", "change", true);
    old.configure("eboekhouden", { actions: { remove: true } });
    expect(rules()).toEqual({
      allow: [],
      ask: [...READS, ...CHANGES.slice(0, 8), "send_invoice", ...CHANGES.slice(8)],
      never: DELETES,
    });
  });

  it("keeps everything off that change and read covered while they were off", async () => {
    const { old, rules } = await connected();
    old.configure("eboekhouden", { actions: { read: false, change: false } });
    expect(rules()).toEqual({
      allow: [],
      ask: ["send_invoice"],
      never: [...READS, ...CHANGES, ...DELETES],
    });
  });
});

const booking = { date: "2026-04-01", ledgerId: 2 };
const invoice = {
  relationId: 1,
  templateId: 11,
  termOfPayment: 14,
  items: [{ description: "Consult", vatCode: "HOOG_VERK_21", ledgerId: 5 }],
};
const product = { code: "P-8", description: "Scan", vat: "GEEN", ledgerId: 5 };

describe("a call by an old name", () => {
  it.each<[name: string, input: object, action: string]>([
    ["read", { resource: "linked_administration" }, "list_linked_administrations"],
    ["read", { resource: "invoice_template" }, "list_invoice_templates"],
    ["read", { resource: "email_template" }, "list_email_templates"],
    ["read", { resource: "unit" }, "list_units"],
    ["read", { resource: "mutation" }, "list_bookings"],
    ["read", { resource: "mutation", id: 41 }, "get_booking"],
    ["read", { resource: "ledger" }, "list_ledgers"],
    ["read", { resource: "ledger", id: 5 }, "get_ledger"],
    ["read", { resource: "ledger_balance" }, "list_ledger_balances"],
    ["read", { resource: "ledger_balance", id: 5 }, "get_ledger_balance"],
    ["read", { resource: "cost_center" }, "list_cost_centers"],
    ["read", { resource: "cost_center", id: 5 }, "get_cost_center"],
    ["read", { resource: "invoice" }, "list_invoices"],
    ["read", { resource: "invoice", id: 61 }, "get_invoice"],
    [
      "read",
      { resource: "outstanding_invoice", filters: { credDeb: "D" } },
      "list_unpaid_sales_invoices",
    ],
    [
      "read",
      { resource: "outstanding_invoice", filters: { credDeb: "C" } },
      "list_unpaid_purchase_invoices",
    ],
    ["read", { resource: "relation" }, "list_relations"],
    ["read", { resource: "relation", id: 1 }, "get_relation"],
    ["read", { resource: "product" }, "list_products"],
    ["read", { resource: "product", id: 7 }, "get_product"],
    ["read", { resource: "product_group" }, "list_product_groups"],
    ["read", { resource: "member" }, "list_members"],
    ["read", { resource: "member", id: 9 }, "get_member"],
    ["change", { record: "mutation", body: { ...booking, type: "1" } }, "book_purchase_invoice"],
    ["change", { record: "mutation", body: { ...booking, type: "2" } }, "book_sales_invoice"],
    ["change", { record: "mutation", body: { ...booking, type: "3" } }, "book_customer_payment"],
    ["change", { record: "mutation", body: { ...booking, type: "4" } }, "book_supplier_payment"],
    ["change", { record: "mutation", body: { ...booking, type: "5" } }, "book_money_received"],
    ["change", { record: "mutation", body: { ...booking, type: "6" } }, "book_money_sent"],
    ["change", { record: "mutation", body: { ...booking, type: "7" } }, "book_journal_entry"],
    ["change", { record: "invoice", body: invoice }, "create_invoice"],
    ["change", { record: "relation", body: { name: "Invented Bakery" } }, "create_relation"],
    ["change", { record: "relation", id: 1, body: { name: "Invented" } }, "update_relation"],
    ["change", { record: "product", body: product }, "create_product"],
    ["change", { record: "product", id: 7, body: { priceExcl: 99 } }, "update_product"],
    [
      "change",
      { record: "ledger", body: { code: "8010", description: "Export" } },
      "create_ledger",
    ],
    ["change", { record: "ledger", id: 5, body: { description: "Omzet" } }, "update_ledger"],
    ["change", { record: "cost_center", body: { description: "Support" } }, "create_cost_center"],
    ["change", { record: "cost_center", id: 5, body: { active: false } }, "update_cost_center"],
    ["change", { record: "member", body: { name: "Invented Second" } }, "create_member"],
    ["change", { record: "member", id: 9, body: { name: "Invented Lid" } }, "update_member"],
    ["send_invoice", { body: { ...invoice, email: { subject: "Your invoice" } } }, "send_invoice"],
    ["remove", { record: "product", id: 7 }, "delete_product"],
    ["remove", { record: "cost_center", id: 5 }, "delete_cost_center"],
  ])("%s %j means %s", async (name, input, action) => {
    const { service, call } = await connected();
    const now = service();
    now.configure("eboekhouden", { actions: { delete_product: true, delete_cost_center: true } });
    expect(await call(now, name, input)).toMatchObject({ ran: true, asked: action });
  });

  it("asks e-Boekhouden for what it asked before", async () => {
    const { service, call, reached } = await connected();
    const now = service();
    const asked = async (input: object) => {
      expect(await call(now, "read", input)).toMatchObject({ ran: true });
      return reached()[0];
    };
    expect(
      await asked({
        resource: "relation",
        filters: { "name[like]": "%Klant%", type: "B" },
        limit: 5,
        offset: 5,
      }),
    ).toEqual({
      method: "GET",
      path: "/v1/relation",
      query: { "name[like]": "%Klant%", type: "B", limit: "5", offset: "5" },
    });
    // The new action's page is 500; the old call got e-Boekhouden's own 100.
    expect(await asked({ resource: "outstanding_invoice", filters: { credDeb: "C" } })).toEqual({
      method: "GET",
      path: "/v1/mutation/invoice/outstanding",
      query: { credDeb: "C", limit: "100" },
    });
    expect(
      await asked({ resource: "ledger_balance", id: 5, filters: { to: "2026-03-31" } }),
    ).toEqual({ method: "GET", path: "/v1/ledger/5/balance", query: { to: "2026-03-31" } });
  });

  it("never passes the switch of the action it means", async () => {
    const { service, call, reached } = await connected();
    const now = service();
    now.configure("eboekhouden", { actions: { get_relation: false, book_journal_entry: false } });
    for (const [name, input, off] of [
      ["read", { resource: "relation", id: 1 }, "get_relation"],
      ["change", { record: "mutation", body: { ...booking, type: "7" } }, "book_journal_entry"],
      ["remove", { record: "product", id: 7 }, "delete_product"],
    ] as const)
      expect(await call(now, name, input)).toMatchObject({
        ran: false,
        asked: undefined,
        text: expect.stringContaining(`${off} is off`),
      });
    expect(reached()).toEqual([]);
  });

  it.each([
    ["read", { resource: "outstanding_invoice" }, "credDeb"],
    ["read", { resource: "unit", id: 2 }, "no single record"],
    ["read", { resource: "payslip" }, "resource"],
    ["change", { record: "mutation", body: booking }, "body.type"],
    ["change", { record: "invoice", id: 61, body: invoice }, "only created"],
    ["change", { record: "invoice", body: { ...invoice, email: {} } }, "send_invoice"],
    ["remove", { record: "relation", id: 1 }, "record"],
  ])("%s %j is refused, saying why, with nothing sent", async (name, input, why) => {
    const { service, call, reached } = await connected();
    const answer = await call(service(), name, input);
    expect(answer).toMatchObject({ ran: false, asked: undefined });
    expect(answer.text).toContain(why);
    expect(reached()).toEqual([]);
  });
});
