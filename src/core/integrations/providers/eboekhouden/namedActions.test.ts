import { describe, expect, it } from "vitest";
import { eboekhoudenHarness } from "../../../../../tests/helpers/eboekhoudenHarness";
import { eboekhoudenActions } from "./actions";

/**
 * Source: the approved plan of INA-426. "45 named actions": "seven booking kinds by mutation type",
 * "create_invoice (never mailed)", "two deletes that start Off", "Reads keep the older connection's
 * extras", "All 35 older actions have a tested replacement", and "read, change, send_invoice and
 * remove keep working as old names". Every call goes through the app's own service to a stand-in.
 */

const rows = [{ ledgerId: 5, vatCode: "GEEN", amount: 10 }];
const booking = { date: "2026-04-01", ledgerId: 2, rows };
const invoice = {
  relationId: 1,
  templateId: 11,
  termOfPayment: 14,
  items: [{ description: "Consult", vatCode: "HOOG_VERK_21", ledgerId: 5, quantity: 1 }],
};
const mail = { fromEmail: "sender@invented.example", subject: "Your invoice" };

type Sent = { method: string; path: string; query?: Record<string, string>; body?: unknown };
const get = (path: string, query?: Record<string, string>): Sent => ({
  method: "GET",
  path,
  ...(query ? { query } : {}),
});
const post = (path: string, body: unknown): Sent => ({ method: "POST", path, body });
const patch = (path: string, body: unknown): Sent => ({ method: "PATCH", path, body });
const paged = { limit: "100" };

/** Each action of the older connection, the new one that replaces it, a call and the request it must be. */
const REPLACED: [older: string, action: string, input: object, sent: Sent][] = [
  [
    "ebh_administrations",
    "list_linked_administrations",
    {},
    get("/v1/administration/linked", paged),
  ],
  [
    "ebh_ledgers",
    "list_ledgers",
    { code: "8%" },
    get("/v1/ledger", { "code[like]": "8%", ...paged }),
  ],
  ["ebh_ledger", "get_ledger", { id: 5 }, get("/v1/ledger/5")],
  [
    "ebh_ledger_balances",
    "list_ledger_balances",
    { from: "2026-01-01", to: "2026-03-31", cost_center_id: 5 },
    get("/v1/ledger/balances", { from: "2026-01-01", to: "2026-03-31", costCenterId: "5" }),
  ],
  [
    "ebh_ledger_balances",
    "get_ledger_balance",
    { id: 2, to: "2026-03-31" },
    get("/v1/ledger/2/balance", { to: "2026-03-31" }),
  ],
  [
    "ebh_bookings",
    "list_bookings",
    { type: 2, date_from: "2026-01-01", date_to: "2026-03-31", description: "%rent%", offset: 0 },
    get("/v1/mutation", {
      type: "2",
      "description[like]": "%rent%",
      "date[range]": "2026-01-01,2026-03-31",
      ...paged,
      offset: "0",
    }),
  ],
  ["ebh_booking", "get_booking", { id: 41 }, get("/v1/mutation/41")],
  [
    "ebh_unpaid_invoices",
    "list_unpaid_sales_invoices",
    {},
    get("/v1/mutation/invoice/outstanding", { credDeb: "D", limit: "500" }),
  ],
  [
    "ebh_unpaid_invoices",
    "list_unpaid_purchase_invoices",
    { invoice_number: "I-9" },
    get("/v1/mutation/invoice/outstanding", { credDeb: "C", invoiceNumber: "I-9", limit: "500" }),
  ],
  [
    "ebh_invoices",
    "list_invoices",
    { relation_id: 1, date_from: "2026-01-01" },
    get("/v1/invoice", { relationId: "1", "date[gte]": "2026-01-01", ...paged }),
  ],
  ["ebh_invoice", "get_invoice", { id: 61 }, get("/v1/invoice/61")],
  [
    "ebh_relations",
    "list_relations",
    { name: "Invented%", type: "B", limit: 20 },
    get("/v1/relation", { "name[like]": "Invented%", type: "B", limit: "20" }),
  ],
  ["ebh_relation", "get_relation", { id: 1 }, get("/v1/relation/1")],
  [
    "ebh_products",
    "list_products",
    { group_code: "UREN" },
    get("/v1/product", { groupCode: "UREN", ...paged }),
  ],
  ["ebh_product", "get_product", { id: 7 }, get("/v1/product/7")],
  ["ebh_product_groups", "list_product_groups", {}, get("/v1/product/groups")],
  ["ebh_units", "list_units", { singular: "uur" }, get("/v1/unit", { singular: "uur", ...paged })],
  [
    "ebh_cost_centers",
    "list_cost_centers",
    { parent_id: 5 },
    get("/v1/costcenter", { parentId: "5", ...paged }),
  ],
  ["ebh_cost_center", "get_cost_center", { id: 5 }, get("/v1/costcenter/5")],
  ["ebh_email_templates", "list_email_templates", {}, get("/v1/emailtemplate", paged)],
  [
    "ebh_invoice_templates",
    "list_invoice_templates",
    { active: true, type: "E" },
    get("/v1/invoicetemplate", { type: "E", active: "true", ...paged }),
  ],
  [
    "ebh_members",
    "list_members",
    { member_number: "M-9" },
    get("/v1/member", { memberNumber: "M-9", ...paged }),
  ],
  ["ebh_member", "get_member", { id: 9 }, get("/v1/member/9")],
  ...(
    [
      ["book_purchase_invoice", "1"],
      ["book_sales_invoice", "2"],
      ["book_customer_payment", "3"],
      ["book_supplier_payment", "4"],
      ["book_money_received", "5"],
      ["book_money_sent", "6"],
      ["book_journal_entry", "7"],
    ] as const
  ).map(([action, type]): [string, string, object, Sent] => [
    "ebh_create_mutation",
    action,
    { body: booking },
    post("/v1/mutation", { ...booking, type }),
  ]),
  ["ebh_create_invoice", "create_invoice", { body: invoice }, post("/v1/invoice", invoice)],
  [
    "ebh_create_invoice",
    "send_invoice",
    { body: { ...invoice, email: mail } },
    post("/v1/invoice", { ...invoice, email: mail }),
  ],
  [
    "ebh_create_relation",
    "create_relation",
    { body: { type: "B", name: "Invented Bakery" } },
    post("/v1/relation", { type: "B", name: "Invented Bakery" }),
  ],
  [
    "ebh_update_relation",
    "update_relation",
    { id: 1, body: { name: "Invented Klant BV", city: "Ede" } },
    patch("/v1/relation/1", { name: "Invented Klant BV", city: "Ede" }),
  ],
  [
    "ebh_create_product",
    "create_product",
    { body: { code: "P-8", description: "Scan", vat: "HOOG_VERK_21", ledgerId: 5 } },
    post("/v1/product", { code: "P-8", description: "Scan", vat: "HOOG_VERK_21", ledgerId: 5 }),
  ],
  [
    "ebh_update_product",
    "update_product",
    { id: 7, body: { priceExcl: 99.5 } },
    patch("/v1/product/7", { priceExcl: 99.5 }),
  ],
  [
    "ebh_create_ledger",
    "create_ledger",
    { body: { code: "8010", description: "Omzet export", category: "VW" } },
    post("/v1/ledger", { code: "8010", description: "Omzet export", category: "VW" }),
  ],
  [
    "ebh_update_ledger",
    "update_ledger",
    { id: 5, body: { description: "Omzet diensten" } },
    patch("/v1/ledger/5", { description: "Omzet diensten" }),
  ],
  [
    "ebh_create_cost_center",
    "create_cost_center",
    { body: { description: "Support" } },
    post("/v1/costcenter", { description: "Support" }),
  ],
  [
    "ebh_update_cost_center",
    "update_cost_center",
    { id: 5, body: { active: false } },
    patch("/v1/costcenter/5", { active: false }),
  ],
  [
    "ebh_create_member",
    "create_member",
    { body: { name: "Invented Second" } },
    post("/v1/member", { name: "Invented Second" }),
  ],
  [
    "ebh_update_member",
    "update_member",
    { id: 9, body: { name: "Invented Lid", city: "Delft" } },
    patch("/v1/member/9", { name: "Invented Lid", city: "Delft" }),
  ],
  ["ebh_delete_product", "delete_product", { id: 7 }, { method: "DELETE", path: "/v1/product/7" }],
  [
    "ebh_delete_cost_center",
    "delete_cost_center",
    { id: 5 },
    { method: "DELETE", path: "/v1/costcenter/5" },
  ],
];

const deletes = { delete_product: true, delete_cost_center: true };

/** The connection on the service, with nothing yet asked of the API. */
async function connected() {
  const harness = await eboekhoudenHarness();
  await harness.connect();
  harness.reached();
  const service = harness.service();
  return {
    ...harness,
    service,
    call: (action: string, input: unknown) => harness.call(service, action, input),
  };
}

/** The JSON of an answer, out of the fence the service puts around an outside service's words. */
const read = (text: string) =>
  JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Record<
    string,
    unknown
  > & {
    items: Record<string, unknown>[];
  };

describe("e-Boekhouden's named actions", () => {
  it("are the plan's 45 in eight groups, each starting at its own rule", async () => {
    const { service } = await connected();
    const groups: Record<string, string[]> = {};
    for (const { group, name, rule, effect } of service.view().integrations[0]?.actions ?? []) {
      const id = group?.id ?? "none";
      groups[id] = [...(groups[id] ?? []), `${name} ${effect} ${rule}`];
    }
    const reads = (...names: string[]) => names.map((name) => `${name} reads ask`);
    const changes = (...names: string[]) => names.map((name) => `${name} changes ask`);
    expect(groups).toEqual({
      read_administration: reads(
        "list_administrations",
        "list_linked_administrations",
        "list_invoice_templates",
        "list_email_templates",
        "list_units",
      ),
      read_bookings: reads(
        "list_bookings",
        "get_booking",
        "list_ledgers",
        "get_ledger",
        "list_ledger_balances",
        "get_ledger_balance",
        "list_cost_centers",
        "get_cost_center",
      ),
      read_invoices: reads(
        "list_invoices",
        "get_invoice",
        "list_unpaid_sales_invoices",
        "list_unpaid_purchase_invoices",
      ),
      read_relations: reads(
        "list_relations",
        "get_relation",
        "list_products",
        "get_product",
        "list_product_groups",
        "list_members",
        "get_member",
      ),
      book: changes(
        "book_purchase_invoice",
        "book_sales_invoice",
        "book_customer_payment",
        "book_supplier_payment",
        "book_money_received",
        "book_money_sent",
        "book_journal_entry",
      ),
      make_invoices: ["create_invoice changes ask", "send_invoice sends ask"],
      change_records: changes(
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
      ),
      delete: ["delete_product changes never", "delete_cost_center changes never"],
    });
  });

  it.each(REPLACED)("replaces %s with %s", async (_older, action, input, sent) => {
    const { service, call, reached } = await connected();
    service.configure("eboekhouden", { actions: deletes });
    expect(await call(action, input)).toMatchObject({ ran: true, asked: action });
    // Bookings and balances read the ledgers once more, for their names.
    expect(reached()[0]).toEqual(sent);
  });

  it("replaces all 35 older actions, and that table runs every action but the accountant's", () => {
    expect(new Set(REPLACED.map(([older]) => older)).size).toBe(35);
    const tried = new Set(REPLACED.map(([, action]) => action));
    expect(
      eboekhoudenActions()
        .map((action) => action.name)
        .filter((name) => !tried.has(name)),
    ).toEqual(["list_administrations"]);
  });

  it("says e-Boekhouden's own refusal of an accountant's list to an ordinary token", async () => {
    const { call, reached } = await connected();
    const answer = await call("list_administrations", {});
    expect(answer).toMatchObject({ ran: false, text: expect.stringContaining("EP_001") });
    expect(reached()).toEqual([get("/v1/administration", paged)]);
  });
});

describe("booking one kind of mutation", () => {
  const kinds: [string, string][] = [
    ["1", "book_purchase_invoice"],
    ["2", "book_sales_invoice"],
    ["3", "book_customer_payment"],
    ["4", "book_supplier_payment"],
    ["5", "book_money_received"],
    ["6", "book_money_sent"],
    ["7", "book_journal_entry"],
  ];

  it.each(kinds)("type %s is all %s books; another type is refused unsent", async (own, action) => {
    const { call, reached } = await connected();
    for (const [type, other] of kinds.filter(([type]) => type !== own)) {
      const answer = await call(action, { body: { ...booking, type } });
      expect(answer).toMatchObject({ ran: false, asked: undefined });
      expect(answer.text).toContain(`type ${type} is ${other}`);
    }
    expect(reached()).toEqual([]);
    // Its own type said out loud, as a number or as the API's string, books what it says.
    for (const type of [own, Number(own)])
      expect(await call(action, { body: { ...booking, type } })).toMatchObject({ ran: true });
    expect(reached()).toEqual([own, own].map((type) => post("/v1/mutation", { ...booking, type })));
  });
});

describe("an invoice", () => {
  it("is mailed by send_invoice alone, and create_invoice neither shows nor takes the email part", async () => {
    const { service, call, reached } = await connected();
    const mailed = await call("create_invoice", { body: { ...invoice, email: mail } });
    expect(mailed).toMatchObject({ ran: false, asked: undefined });
    expect(mailed.text).toContain("send_invoice");
    const unmailed = await call("send_invoice", { body: invoice });
    expect(unmailed).toMatchObject({ ran: false, asked: undefined });
    expect(reached()).toEqual([]);

    const fields = async (action: string) => {
      const shown = (await service.forTask("task-1").show("e-Boekhouden", undefined, action)) as {
        action: { input: { properties: { body: { properties: object; required: string[] } } } };
      };
      const { properties, required } = shown.action.input.properties.body;
      return { email: "email" in properties, needed: required.includes("email") };
    };
    expect(await fields("create_invoice")).toEqual({ email: false, needed: false });
    expect(await fields("send_invoice")).toEqual({ email: true, needed: true });
  });
});

describe("a delete", () => {
  it("runs only once switched on, and then asks every time", async () => {
    const { service, call, reached, standIn } = await connected();
    expect(await call("delete_product", { id: 7 })).toMatchObject({
      ran: false,
      asked: undefined,
      text: expect.stringContaining("delete_product is off"),
    });
    expect(reached()).toEqual([]);
    expect(() => service.setRule("eboekhouden", "delete_product", true)).toThrow(
      /asks on every call/,
    );
    service.configure("eboekhouden", { actions: deletes });
    expect(await call("delete_product", { id: 7 })).toMatchObject({ asked: "delete_product" });
    expect(standIn.records["/v1/product"]).toEqual([]);
    expect(await call("delete_cost_center", { id: 5 })).toMatchObject({
      asked: "delete_cost_center",
    });
    expect(standIn.records["/v1/costcenter"]).toEqual([]);
  });
});

describe("what a read adds to e-Boekhouden's answer", () => {
  it("names the ledger and the type of a booking and of each of its rows", async () => {
    const { call, standIn } = await connected();
    standIn.records["/v1/mutation"]?.push({ id: 42, type: "7", date: "2026-03-15", ledgerId: 99 });
    expect(read((await call("list_bookings", {})).text).items).toMatchObject([
      { id: 41, ledgerCode: "1300", ledgerName: "Debiteuren", typeName: "Invoice sent" },
      // A ledger e-Boekhouden does not list has no name to give, and says so.
      { id: 42, ledgerCode: null, ledgerName: null, typeName: "General journal entry" },
    ]);
    expect(read((await call("get_booking", { id: 41 })).text)).toMatchObject({
      ledgerCode: "1300",
      ledgerName: "Debiteuren",
      rows: [{ ledgerId: 5, ledgerCode: "8000", ledgerName: "Omzet", amount: 1210 }],
    });
  });

  it("names the ledger of a balance", async () => {
    const { call } = await connected();
    expect(read((await call("list_ledger_balances", {})).text).items).toMatchObject([
      { code: "1010", name: "Bank", balance: 2500.5 },
      { code: "8000", name: "Omzet", balance: -1210 },
    ]);
    expect(read((await call("get_ledger_balance", { id: 2 })).text)).toMatchObject({
      code: "1010",
      name: "Bank",
    });
  });

  it("adds up an unpaid page in cents, or says null when an amount is missing", async () => {
    const { call, standIn } = await connected();
    const subtotal = async (action: string) =>
      read((await call(action, {})).text).pageOutstandingSubtotal;
    // 0.1 and 0.2 add up to 0.30000000000000004 unrounded.
    expect(await subtotal("list_unpaid_sales_invoices")).toBe(0.3);
    expect(await subtotal("list_unpaid_purchase_invoices")).toBe(75);
    standIn.records["/v1/mutation/invoice/outstanding"]?.push({ mutationId: 44, credDeb: "C" });
    expect(await subtotal("list_unpaid_purchase_invoices")).toBeNull();
  });

  it("names each relation only when asked", async () => {
    const { call, reached } = await connected();
    expect(read((await call("list_relations", {})).text).items[0]).not.toHaveProperty("name");
    expect(reached()).toHaveLength(1);
    expect(read((await call("list_relations", { names: true })).text).items).toMatchObject([
      { id: 1, code: "R-1", name: "Invented Klant BV" },
      { id: 2, code: "R-2", name: "Invented Leverancier" },
    ]);
  });

  it("finds a ledger past the first 2,000", async () => {
    const { call, standIn } = await connected();
    standIn.records["/v1/ledger"] = Array.from({ length: 2001 }, (_, at) => ({
      id: at + 1000,
      code: `L-${at}`,
      description: `Ledger ${at}`,
    }));
    standIn.records["/v1/mutation"] = [{ id: 1, type: "7", ledgerId: 3000 }];
    expect(read((await call("list_bookings", {})).text).items[0]).toMatchObject({
      ledgerCode: "L-2000",
      ledgerName: "Ledger 2000",
    });
  });

  it("keeps the ledgers' names for five minutes, and reads them again once they may have changed", async () => {
    const { call, reached, standIn, advance } = await connected();
    const name = async () => read((await call("get_booking", { id: 41 })).text).ledgerName;
    const ledgerReads = () => reached().filter((sent) => sent.path === "/v1/ledger").length;
    await name();
    await name();
    expect(ledgerReads()).toBe(1);

    await call("update_ledger", { id: 3, body: { description: "Klanten" } });
    expect(await name()).toBe("Klanten");
    expect(ledgerReads()).toBe(1);

    // A ledger made in e-Boekhouden itself is not among the kept ones.
    standIn.records["/v1/ledger"]?.push({ id: 70, code: "1310", description: "Export" });
    Object.assign(standIn.records["/v1/mutation"]?.[0] ?? {}, { ledgerId: 70 });
    expect(await name()).toBe("Export");
    expect(ledgerReads()).toBe(1);

    Object.assign(standIn.records["/v1/ledger"]?.at(-1) ?? {}, { description: "Buitenland" });
    advance(4 * 60 * 1000);
    expect(await name()).toBe("Export");
    advance(60 * 1000);
    expect(await name()).toBe("Buitenland");
  });

  it("calls a list without rows a failed read, never an empty list", async () => {
    const { call, standIn } = await connected();
    standIn.answerNextRead({ count: 0 });
    expect(await call("list_invoices", {})).toMatchObject({
      ran: false,
      text: expect.stringContaining("answered without a list"),
    });
  });
});

describe("a filter", () => {
  it.each([
    [{ date_from: "2026-01-01" }, { "date[gte]": "2026-01-01" }],
    [{ date_to: "2026-01-31" }, { "date[lte]": "2026-01-31" }],
    [
      { date_from: "2026-01-01", date_to: "2026-01-31" },
      { "date[range]": "2026-01-01,2026-01-31" },
    ],
    [{ invoice_number: "F-41" }, { invoiceNumber: "F-41" }],
    [{ invoice_number: "F-?1" }, { "invoiceNumber[like]": "F-?1" }],
    [{ filters: { type: 7 } }, { type: "7" }],
    [{ filters: { "id[gt]": 40 } }, { "id[gt]": "40" }],
    [{ filters: { "description[not_like]": "%huur%" } }, { "description[not_like]": "%huur%" }],
  ])("of %j asks for %j", async (input, query) => {
    const { call, reached } = await connected();
    expect(await call("list_bookings", input)).toMatchObject({ ran: true });
    expect(reached()[0]?.query).toEqual({ ...query, ...paged });
  });

  it.each([
    ["list_bookings", { filters: { ledgerId: 5 } }, "ledgerId is not a filter"],
    // e-Boekhouden's published description gives these no operator, or not this one.
    ["list_bookings", { filters: { "type[not_eq]": 7 } }, "type (no operator)"],
    ["list_bookings", { filters: { "date[like]": "2026%" } }, "date[like] is not a filter"],
    ["list_bookings", { filters: { "description[gt]": "a" } }, "description[gt] is not a filter"],
    ["list_bookings", { filters: { "description[contains]": "a" } }, "[contains] is not a filter"],
    ["list_invoices", { filters: { "relationId[gt]": 1 } }, "relationId (no operator)"],
    ["list_invoice_templates", { filters: { "active[eq]": true } }, "type, active (no operator)"],
    ["get_ledger_balance", { id: 5, filters: { "to[lte]": "2026-03-31" } }, "to (no operator)"],
    ["list_bookings", { invoiceNumber: "F-41" }, "invoiceNumber"],
    [
      "list_bookings",
      { date_from: "2026-01-01", filters: { "date[lte]": "2026-01-31" } },
      "date is filtered twice",
    ],
    ["list_bookings", { date_from: "01-02-2026" }, "date_from"],
    ["list_unpaid_sales_invoices", { filters: { credDeb: "C" } }, "credDeb is not a filter"],
    ["list_ledgers", { limit: 2001 }, "limit"],
    ["list_relations", { names: true, limit: 101 }, "at most 100 with names"],
    ["update_cost_center", { id: 5, body: {} }, "at least one field"],
    ["create_cost_center", { body: { description: "x", surprise: 1 } }, "surprise"],
  ])("%s refuses %j before anything is sent", async (action, input, why) => {
    const { call, reached } = await connected();
    const answer = await call(action, input);
    expect(answer).toMatchObject({ ran: false, asked: undefined });
    expect(answer.text).toContain(why);
    expect(reached()).toEqual([]);
  });
});

describe("a by-id action", () => {
  it.each([
    ["get_booking", {}],
    ["get_ledger", {}],
    ["get_ledger_balance", {}],
    ["get_cost_center", {}],
    ["get_invoice", {}],
    ["get_relation", {}],
    ["get_product", {}],
    ["get_member", {}],
    ["update_relation", { body: { name: "Invented" } }],
    ["update_product", { body: { priceExcl: 99 } }],
    ["update_ledger", { body: { description: "Omzet" } }],
    ["update_cost_center", { body: { active: false } }],
    ["update_member", { body: { name: "Invented Lid" } }],
    ["delete_product", {}],
    ["delete_cost_center", {}],
  ])("%s refuses a call without its id before anything is sent", async (action, input) => {
    const { service, call, reached } = await connected();
    service.configure("eboekhouden", { actions: deletes });
    const answer = await call(action, input);
    expect(answer).toMatchObject({ ran: false, asked: undefined });
    expect(answer.text).toMatch(/\bid\b/);
    expect(reached()).toEqual([]);
  });
});
