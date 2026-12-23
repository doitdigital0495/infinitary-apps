import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import type { IntegrationActionSpec } from "../../binding";
import { eboekhoudenGroups } from "./groups";
import {
  EBOEKHOUDEN_FILTER_OPERATORS,
  EBOEKHOUDEN_RESOURCES,
  type EboekhoudenResource,
  type EboekhoudenResourceName,
  mutationType,
} from "./openapi";

/**
 * e-Boekhouden's 24 reads (docs/integrations.md, "e-Boekhouden"): each is one GET route with named
 * filters. An answer is e-Boekhouden's own JSON, to which some reads add what the API leaves out:
 * the ledger behind a booking or a balance, the subtotal of an unpaid page, a relation's name.
 */

export type Row = Record<string, unknown>;
export type Ledger = Row & { id?: unknown; code?: unknown; description?: unknown };
/** What a read's extras may ask for: another GET, and the ledgers, of which `known` says enough are there. */
export type ReadMore = {
  get: (path: string, query?: Record<string, string>) => Promise<unknown>;
  ledgers: (known: (ledgers: readonly Ledger[]) => boolean) => Promise<readonly Ledger[]>;
};

/** The most rows e-Boekhouden gives in one answer. */
export const MAX_PAGE = 2000;
/** e-Boekhouden's own page when a list names none, said out loud so the crew knows what it got. */
const USUAL_PAGE = 100;
const UNPAID_PAGE = 500;
/** With names, each relation costs one more request, so a page stays small enough to answer in time. */
const NAMED_RELATIONS_PAGE = 100;

/** A filter name as the API takes it, with an optional operator: `name`, `name[not_eq]`, `name[like]`. */
export const FILTER_KEY = /^([A-Za-z][A-Za-z0-9]*)(?:\[([a-z_]+)\])?$/;
export const recordId = z.number().int().min(-2_147_483_648).max(2_147_483_647);
export const filterMap = z.record(
  z.string().max(80),
  z.union([z.string().max(200), z.number(), z.boolean()]),
);
const day = z.iso.date();

/** One named input field and the query it becomes. */
type Field = { input: z.ZodType; query: (value: unknown) => [name: string, value: string] };
const plain = (name: string, input: z.ZodType): Field => ({
  input,
  query: (value) => [name, String(value)],
});
/** A text the API matches exactly, or by its `like` filter once it holds a wildcard. */
const text = (name: string, words: string): Field => ({
  // i18n-exempt: words served to the crew, which stay English
  input: z.string().min(1).max(200).describe(`${words}; % matches any text and ? one character`),
  query: (value) => [/[%?]/.test(String(value)) ? `${name}[like]` : name, String(value)],
});

type Read = {
  name: string;
  label: () => string;
  group: keyof typeof eboekhoudenGroups;
  description: string;
  resource: EboekhoudenResourceName;
  /** It reads the one record its `id` names, not the list. */
  one?: true;
  fields?: Record<string, Field>;
  /** It takes `date_from` and `date_to`, one inclusive range on the API's `date`. */
  dates?: true;
  /** The query the action's own name says. */
  fixed?: Record<string, string>;
  page?: number;
  /** `names: true` adds each relation's name. */
  names?: true;
  extras?: (body: Row, more: ReadMore, input: Row) => Promise<Row>;
};

export class UnreadableAnswer extends Error {}

function objectOf(body: unknown): Row {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    // i18n-exempt: refusal served to the crew
    throw new UnreadableAnswer("e-Boekhouden answered without a record, so nothing was read.");
  return body as Row;
}

/** The rows of a list answer; one without them is a failed read, never an empty list. */
export function itemsOf(body: unknown): Row[] {
  const { items } = objectOf(body);
  if (!Array.isArray(items))
    // i18n-exempt: refusal served to the crew
    throw new UnreadableAnswer("e-Boekhouden answered without a list, so nothing was read.");
  return items as Row[];
}

const rowsOf = (booking: Row): Row[] =>
  Array.isArray(booking.rows) ? (booking.rows as Row[]) : [];

/** Bookings with each ledger's code and name, on the booking and on each of its rows. */
async function withLedgers(bookings: Row[], more: ReadMore): Promise<Row[]> {
  const wanted = new Set(
    bookings
      .flatMap((booking) => [booking, ...rowsOf(booking)])
      .map((row) => row.ledgerId)
      .filter((id) => id !== undefined && id !== null),
  );
  const ledgers =
    wanted.size === 0
      ? []
      : await more.ledgers((known) => {
          const ids = new Set(known.map((ledger) => ledger.id));
          return [...wanted].every((id) => ids.has(id));
        });
  const byId = new Map(ledgers.map((ledger) => [ledger.id, ledger]));
  const named = (row: Row) => {
    const ledger = byId.get(row.ledgerId);
    return { ledgerCode: ledger?.code ?? null, ledgerName: ledger?.description ?? null };
  };
  return bookings.map((booking) => ({
    ...booking,
    ...named(booking),
    typeName: mutationType(booking.type)?.name ?? null,
    ...(Array.isArray(booking.rows)
      ? { rows: rowsOf(booking).map((row) => ({ ...row, ...named(row) })) }
      : {}),
  }));
}

async function withLedgerNames(balances: Row[], more: ReadMore): Promise<Row[]> {
  if (balances.length === 0) return [];
  const ledgers = await more.ledgers((known) => {
    const codes = new Set(known.map((ledger) => ledger.code));
    return balances.every((balance) => codes.has(balance.code));
  });
  const byCode = new Map(ledgers.map((ledger) => [ledger.code, ledger]));
  return balances.map((balance) => ({
    ...balance,
    name: byCode.get(balance.code)?.description ?? null,
  }));
}

/** The page's own subtotal, ahead of the rows so a long answer's cut never takes it. */
function withSubtotal(body: Row): Row {
  const items = itemsOf(body);
  const amounts = items.map((item) => item.outstandingAmount);
  const known = amounts.every((amount): amount is number => typeof amount === "number");
  return {
    // A subtotal that left an unreadable amount out would read as a true one.
    pageOutstandingSubtotal: known
      ? Math.round(amounts.reduce((sum, amount) => sum + amount, 0) * 100) / 100
      : null,
    ...body,
    items,
  };
}

async function withNames(body: Row, more: ReadMore, input: Row): Promise<Row> {
  if (input.names !== true) return body;
  const items: Row[] = [];
  for (const item of itemsOf(body))
    items.push({
      ...item,
      name: objectOf(await more.get(`/v1/relation/${Number(item.id)}`)).name ?? null,
    });
  return { ...body, items };
}

const costCenter: Record<string, Field> = {
  cost_center_id: plain("costCenterId", recordId.describe("Only this cost center")),
};
const period: Record<string, Field> = {
  from: plain(
    "from",
    // i18n-exempt: words served to the crew, which stay English
    day.describe("First day; the balance is then the difference over the period"),
  ),
  // i18n-exempt: words served to the crew, which stay English
  to: plain("to", day.describe("Last day, inclusive")),
};
const kind = z.enum(["B", "P"]);

// i18n-exempt: model-facing action descriptions stay English
const UNPAID =
  "with invoice number, relation, company and the total, paid and outstanding amounts. pageOutstandingSubtotal adds up only this answer's rows: a full page may be followed by more, so read on with offset before calling it a total.";

// i18n-exempt: model-facing action descriptions stay English
export const EBOEKHOUDEN_READS: readonly Read[] = [
  {
    name: "list_administrations",
    label: m.integrationsEboekhoudenActionListAdministrations,
    group: "administration",
    resource: "administration",
    description:
      "The administrations an accountant's sign-in manages. e-Boekhouden refuses it for an ordinary administration's token; list_linked_administrations works there.",
  },
  {
    name: "list_linked_administrations",
    label: m.integrationsEboekhoudenActionListLinkedAdministrations,
    group: "administration",
    resource: "linked_administration",
    description:
      "The administrations linked to the one of the user who made the API token, each with its guid and company name.",
  },
  {
    name: "list_invoice_templates",
    label: m.integrationsEboekhoudenActionListInvoiceTemplates,
    group: "administration",
    resource: "invoice_template",
    description:
      "The invoice templates; create_invoice and send_invoice need the id of an active one as templateId.",
    fields: {
      name: text("name", "The template's name"),
      type: plain("type", z.enum(["E", "A"]).describe("E made in the editor, A advanced")),
      active: plain("active", z.boolean()),
    },
  },
  {
    name: "list_email_templates",
    label: m.integrationsEboekhoudenActionListEmailTemplates,
    group: "administration",
    resource: "email_template",
    description:
      "The email templates, each saying whether it serves invoices, quotes or mailings; one for invoices is an invoice's emailTemplateId.",
  },
  {
    name: "list_units",
    label: m.integrationsEboekhoudenActionListUnits,
    group: "administration",
    resource: "unit",
    description:
      "The units of measure, such as hour or piece; a product or invoice line names one as unitId.",
    fields: {
      singular: text("singular", "The unit's singular word"),
      plural: text("plural", "The unit's plural word"),
    },
  },
  {
    name: "list_bookings",
    label: m.integrationsEboekhoudenActionListBookings,
    group: "bookings",
    resource: "mutation",
    description:
      "The bookings (mutations) in a period, by type, number, description or invoice number, each with its amount, its ledger's code and name (ledgerCode, ledgerName) and its type in words (typeName). get_booking gives one booking's rows.",
    fields: {
      type: plain(
        "type",
        z
          .number()
          .int()
          .min(1)
          .max(7)
          .describe(
            "1 invoice received, 2 invoice sent, 3 invoice payment received, 4 invoice payment sent, 5 money received, 6 money sent, 7 journal entry",
          ),
      ),
      id: plain("id", recordId.describe("Only the booking with this number")),
      description: text("description", "The booking's description"),
      invoice_number: text("invoiceNumber", "The booking's invoice number"),
    },
    dates: true,
    extras: async (body, more) => ({ ...body, items: await withLedgers(itemsOf(body), more) }),
  },
  {
    name: "get_booking",
    label: m.integrationsEboekhoudenActionGetBooking,
    group: "bookings",
    resource: "mutation",
    one: true,
    description:
      "One booking whole, by id: its relation, VAT totals and every row with its VAT code and amount, and the ledger's code and name on the booking and on each row.",
    extras: async (body, more) => (await withLedgers([body], more))[0] ?? body,
  },
  {
    name: "list_ledgers",
    label: m.integrationsEboekhoudenActionListLedgers,
    group: "bookings",
    resource: "ledger",
    description:
      "The chart of accounts: each ledger's id, code, name (description), category and group.",
    fields: {
      code: text("code", "The ledger's code, such as 8000 or 8%"),
      category: text(
        "category",
        "BAL balance, VW profit and loss, FIN bank and cash, DEB debtors, CRED creditors, AF6, AF19, AFOVERIG, VOOR or BTWRC for VAT",
      ),
    },
  },
  {
    name: "get_ledger",
    label: m.integrationsEboekhoudenActionGetLedger,
    group: "bookings",
    resource: "ledger",
    one: true,
    description: "One ledger by id: its code, name (description), category and group.",
  },
  {
    name: "list_ledger_balances",
    label: m.integrationsEboekhoudenActionListLedgerBalances,
    group: "bookings",
    resource: "ledger_balance",
    description:
      "Every ledger's balance with its code and name, for all dates, for a period or up to a day, whole or for one cost center. With from, a balance is the difference over the period; with only to, it is the balance on that day.",
    fields: { ...period, ...costCenter },
    extras: async (body, more) => ({ ...body, items: await withLedgerNames(itemsOf(body), more) }),
  },
  {
    name: "get_ledger_balance",
    label: m.integrationsEboekhoudenActionGetLedgerBalance,
    group: "bookings",
    resource: "ledger_balance",
    one: true,
    description:
      "One ledger's balance by the ledger's id, with its code and name. With from, it is the difference over the period; with only to, it is the balance on that day.",
    fields: { ...period, ...costCenter },
    extras: async (body, more) => (await withLedgerNames([body], more))[0] ?? body,
  },
  {
    name: "list_cost_centers",
    label: m.integrationsEboekhoudenActionListCostCenters,
    group: "bookings",
    resource: "cost_center",
    description: "The cost centers, each with its parent and whether it is active.",
    fields: {
      parent_id: plain("parentId", recordId.describe("Only cost centers under this one")),
      description: text("description", "The cost center's name"),
    },
  },
  {
    name: "get_cost_center",
    label: m.integrationsEboekhoudenActionGetCostCenter,
    group: "bookings",
    resource: "cost_center",
    one: true,
    description: "One cost center by id.",
  },
  {
    name: "list_invoices",
    label: m.integrationsEboekhoudenActionListInvoices,
    group: "invoices",
    resource: "invoice",
    description:
      "The sales invoices made in e-Boekhouden in a period, for a relation or by number, each with its totals, VAT and a link to its PDF. Whether one is paid is in list_unpaid_sales_invoices.",
    fields: {
      invoice_number: text("invoiceNumber", "The invoice's number"),
      relation_id: plain("relationId", recordId.describe("Only this customer's invoices")),
    },
    dates: true,
  },
  {
    name: "get_invoice",
    label: m.integrationsEboekhoudenActionGetInvoice,
    group: "invoices",
    resource: "invoice",
    one: true,
    description: "One sales invoice whole, by id, with its lines.",
  },
  {
    name: "list_unpaid_sales_invoices",
    label: m.integrationsEboekhoudenActionListUnpaidSalesInvoices,
    group: "invoices",
    resource: "outstanding_invoice",
    fixed: { credDeb: "D" },
    page: UNPAID_PAGE,
    description: `What customers (debtors) still owe: each open sales invoice ${UNPAID}`,
    fields: { invoice_number: text("invoiceNumber", "The invoice's number") },
    extras: async (body) => withSubtotal(body),
  },
  {
    name: "list_unpaid_purchase_invoices",
    label: m.integrationsEboekhoudenActionListUnpaidPurchaseInvoices,
    group: "invoices",
    resource: "outstanding_invoice",
    fixed: { credDeb: "C" },
    page: UNPAID_PAGE,
    description: `What is still to be paid to suppliers (creditors): each open purchase invoice ${UNPAID}`,
    fields: { invoice_number: text("invoiceNumber", "The invoice's number") },
    extras: async (body) => withSubtotal(body),
  },
  {
    name: "list_relations",
    label: m.integrationsEboekhoudenActionListRelations,
    group: "relations",
    resource: "relation",
    description: `Customers and suppliers. e-Boekhouden lists only each one's id, type and code, a short search code that is not the name; names: true adds each relation's name at one more request each, for at most ${NAMED_RELATIONS_PAGE} a page. get_relation gives one whole.`,
    fields: {
      name: text("name", "The person's or company's name"),
      code: text("code", "The relation's code"),
      type: plain("type", kind.describe("B business, P private")),
      email: text("email", "The email address"),
      contact: text("contact", "The contact person"),
      city: text("city", "The city"),
    },
    names: true,
    extras: withNames,
  },
  {
    name: "get_relation",
    label: m.integrationsEboekhoudenActionGetRelation,
    group: "relations",
    resource: "relation",
    one: true,
    description:
      "One customer or supplier whole, by id: name, addresses, contact and payment details.",
  },
  {
    name: "list_products",
    label: m.integrationsEboekhoudenActionListProducts,
    group: "relations",
    resource: "product",
    description:
      "The products and services, each with its code, description, unit and whether it is active. get_product gives one's prices.",
    fields: {
      code: text("code", "The product's code"),
      group_code: text("groupCode", "The code of its product group"),
    },
  },
  {
    name: "get_product",
    label: m.integrationsEboekhoudenActionGetProduct,
    group: "relations",
    resource: "product",
    one: true,
    description: "One product or service whole, by id, with its prices, VAT code and ledger.",
  },
  {
    name: "list_product_groups",
    label: m.integrationsEboekhoudenActionListProductGroups,
    group: "relations",
    resource: "product_group",
    description: "Every product group with its id, code and description.",
  },
  {
    name: "list_members",
    label: m.integrationsEboekhoudenActionListMembers,
    group: "relations",
    resource: "member",
    description: "The members of a club or association; e-Boekhouden has members only for those.",
    fields: {
      member_number: text("memberNumber", "The member's number"),
      name: text("name", "The member's name"),
      email: text("email", "The email address"),
      city: text("city", "The city"),
    },
  },
  {
    name: "get_member",
    label: m.integrationsEboekhoudenActionGetMember,
    group: "relations",
    resource: "member",
    one: true,
    description: "One member whole, by id; only for a club or association.",
  },
];

/** The filters the caller may still name with their operators, without the one the action's name sets. */
const openFilters = (read: Read): Map<string, readonly string[]> => {
  const { filters }: EboekhoudenResource = EBOEKHOUDEN_RESOURCES[read.resource];
  // One record is found by its id alone; only a balance takes more beside it.
  if (read.one && !read.fields) return new Map();
  return new Map(
    Object.entries(filters)
      .filter(([name]) => !read.fixed || !(name in read.fixed))
      .map(([name, kind]) => [name, EBOEKHOUDEN_FILTER_OPERATORS[kind]]),
  );
};

/** What each filter takes, in words, the names that take the same operators together. */
function filterWords(filters: Map<string, readonly string[]>): string {
  const alike = new Map<string, string[]>();
  for (const [name, operators] of filters) {
    const words =
      operators.length > 0
        ? operators.map((operator) => `[${operator}]`).join(", ")
        : // i18n-exempt: words served to the crew, which stay English
          "no operator";
    alike.set(words, [...(alike.get(words) ?? []), name]);
  }
  // i18n-exempt: words served to the crew, which stay English
  return [...alike].map(([words, names]) => `${names.join(", ")} (${words})`).join("; ");
}

/** The query of a checked input, in the order asked, with a parameter named twice still twice. */
function queryEntries(read: Read, input: Row): [string, string][] {
  const entries = Object.entries(read.fixed ?? {});
  for (const [name, field] of Object.entries(read.fields ?? {}))
    if (input[name] !== undefined) entries.push(field.query(input[name]));
  const { date_from: from, date_to: to } = input;
  if (read.dates && (from ?? to) !== undefined)
    entries.push(
      from !== undefined && to !== undefined
        ? ["date[range]", `${from},${to}`]
        : from !== undefined
          ? ["date[gte]", String(from)]
          : ["date[lte]", String(to)],
    );
  for (const [name, value] of Object.entries((input.filters ?? {}) as Row))
    entries.push([name, String(value)]);
  for (const name of ["limit", "offset"])
    if (input[name] !== undefined) entries.push([name, String(input[name])]);
  return entries;
}

export function readRequest(
  read: Read,
  input: Row,
): { path: string; query: Record<string, string> } {
  const resource: EboekhoudenResource = EBOEKHOUDEN_RESOURCES[read.resource];
  return {
    path:
      read.one && resource.item ? resource.item.replace("{id}", String(input.id)) : resource.list,
    query: Object.fromEntries(queryEntries(read, input)),
  };
}

function inputOf(read: Read): z.ZodType {
  const { paged }: EboekhoudenResource = EBOEKHOUDEN_RESOURCES[read.resource];
  const filters = openFilters(read);
  // i18n-exempt: words served to the crew, which stay English
  const shape: Record<string, z.ZodType> = {
    ...(read.one ? { id: recordId } : {}),
    ...Object.fromEntries(
      Object.entries(read.fields ?? {}).map(([name, field]) => [name, field.input.optional()]),
    ),
    ...(read.dates
      ? {
          date_from: day.describe("First day, inclusive").optional(),
          date_to: day.describe("Last day, inclusive").optional(),
        }
      : {}),
    ...(read.names ? { names: z.boolean().optional() } : {}),
    ...(filters.size > 0
      ? {
          filters: filterMap
            .describe(
              `Anything the fields above cannot say, by e-Boekhouden's own names, each with the operators it takes, such as name[not_eq]; [range] is a,b: ${filterWords(filters)}`,
            )
            .optional(),
        }
      : {}),
    ...(paged && !read.one
      ? {
          limit: z
            .number()
            .int()
            .min(1)
            .max(MAX_PAGE)
            .default(read.page ?? USUAL_PAGE)
            .describe("Rows in this answer; its count is this page's, not a total"),
          offset: z.number().int().min(0).describe("Rows to skip").optional(),
        }
      : {}),
  };
  return z.strictObject(shape).superRefine((input: Row, ctx) => {
    const fault = (message: string) => ctx.addIssue({ code: "custom", message });
    for (const key of Object.keys((input.filters ?? {}) as Row)) {
      const [, name = "", operator] = FILTER_KEY.exec(key) ?? [];
      const operators = filters.get(name);
      if (!operators || (operator !== undefined && !operators.includes(operator)))
        fault(
          // i18n-exempt: words served to the crew, which stay English
          `${key} is not a filter of ${read.name}; it takes ${filterWords(filters)}.`,
        );
    }
    // e-Boekhouden applies one filter to a parameter, so a second would be dropped without a word.
    const seen = new Set<string>();
    for (const [key] of queryEntries(read, input)) {
      const name = key.replace(/\[.*$/, "");
      if (seen.has(name))
        // i18n-exempt: words served to the crew, which stay English
        fault(`${name} is filtered twice; e-Boekhouden takes one filter each, such as [range].`);
      seen.add(name);
    }
    if (input.names === true && Number(input.limit) > NAMED_RELATIONS_PAGE)
      // i18n-exempt: words served to the crew, which stay English
      fault(`limit is at most ${NAMED_RELATIONS_PAGE} with names; read on with offset.`);
  });
}

export function readActions(): IntegrationActionSpec[] {
  return EBOEKHOUDEN_READS.map((read) => ({
    name: read.name,
    label: read.label(),
    group: eboekhoudenGroups[read.group](),
    effect: "reads",
    description: read.description,
    input: inputOf(read),
  }));
}

/** One read's whole answer: what e-Boekhouden gave, checked, and the action's extras. */
export async function runRead(read: Read, input: Row, more: ReadMore): Promise<Row> {
  const { path, query } = readRequest(read, input);
  const body = objectOf(await more.get(path, query));
  if (!read.one) itemsOf(body);
  return read.extras ? read.extras(body, more, input) : body;
}
