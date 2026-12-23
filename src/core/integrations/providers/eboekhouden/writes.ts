import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import type { IntegrationActionSpec } from "../../binding";
import { eboekhoudenGroups } from "./groups";
import { checkAgainst, type JsonSchema } from "./jsonSchema";
import {
  EBOEKHOUDEN_BODIES,
  EBOEKHOUDEN_MUTATION_TYPES,
  EBOEKHOUDEN_REMOVE_RECORDS,
  EBOEKHOUDEN_WRITE_PATHS,
  type EboekhoudenMutationType,
  type EboekhoudenWriteRecord,
  mutationType,
} from "./openapi";
import { type Row, recordId } from "./reads";

/**
 * e-Boekhouden's 21 changes (docs/integrations.md, "e-Boekhouden"). Each takes the record's own
 * fields in `body`, checked against the published schema before anything is sent, and shows the
 * crew that schema, so what is read and what is checked are one thing.
 */

type Write = {
  name: string;
  label: () => string;
  group: "book" | "makeInvoices" | "records" | "remove";
  description: string;
  effect: "changes" | "sends";
  record: EboekhoudenWriteRecord;
  method: "POST" | "PATCH" | "DELETE";
  /** The one mutation type a booking action books. */
  type?: EboekhoudenMutationType;
  /** Whether an invoice's `email` part, which mails it at once, must be there or may not be. */
  mails?: boolean;
  more?: Partial<IntegrationActionSpec>;
};

// i18n-exempt: model-facing action descriptions stay English
const UNCLEAR =
  "A change whose outcome is unclear is never sent again: read the record before trying again.";
// i18n-exempt: model-facing action descriptions stay English
const VAT_SALES =
  "HOOG_VERK_21 (21%), LAAG_VERK_9 (9%), VERL_VERK (reverse charge), BI_EU_VERK (goods in the EU), BI_EU_VERK_D (services in the EU), BU_EU_VERK (outside the EU), GEEN (none)";
// i18n-exempt: model-facing action descriptions stay English
const VAT_PURCHASE =
  "HOOG_INK_21 (21%), LAAG_INK_9 (9%), VERL_INK (reverse charge), BI_EU_INK (from the EU), BU_EU_INK (from outside the EU), GEEN (none)";
// i18n-exempt: model-facing action descriptions stay English
const ROWS =
  "Each row names its ledgerId (category VW, BAL or BTWRC), vatCode and amount, and inExVat says whether amounts include VAT (IN) or not (EX).";
// i18n-exempt: model-facing action descriptions stay English
const PAYMENT_ROWS =
  "Each row pays one invoice: its invoiceNumber, amount and relationId, with vatCode usually GEEN.";

type Booking = { label: () => string; description: string };
// i18n-exempt: model-facing action descriptions stay English
const BOOKINGS: Record<EboekhoudenMutationType, Booking> = {
  "1": {
    label: m.integrationsEboekhoudenActionBookPurchaseInvoice,
    description: `Book an invoice a supplier sent, with its relationId, invoiceNumber and termOfPayment. ledgerId is the creditor ledger (category CRED). ${ROWS} Purchase VAT codes: ${VAT_PURCHASE}.`,
  },
  "2": {
    label: m.integrationsEboekhoudenActionBookSalesInvoice,
    description: `Book a sales invoice made outside e-Boekhouden, with its relationId, invoiceNumber and termOfPayment; create_invoice makes one in e-Boekhouden. ledgerId is the debtor ledger (category DEB). ${ROWS} Sales VAT codes: ${VAT_SALES}.`,
  },
  "3": {
    label: m.integrationsEboekhoudenActionBookCustomerPayment,
    description: `Book a payment received from a customer on sales invoices. ledgerId is the bank or cash ledger it came in on. ${PAYMENT_ROWS} list_unpaid_sales_invoices gives the open ones.`,
  },
  "4": {
    label: m.integrationsEboekhoudenActionBookSupplierPayment,
    description: `Book a payment made to a supplier on purchase invoices. ledgerId is the bank or cash ledger it left from. ${PAYMENT_ROWS} list_unpaid_purchase_invoices gives the open ones.`,
  },
  "5": {
    label: m.integrationsEboekhoudenActionBookMoneyReceived,
    description: `Book money received that pays no booked invoice, such as interest. ledgerId is the bank or cash ledger it came in on. ${ROWS} Sales VAT codes: ${VAT_SALES}.`,
  },
  "6": {
    label: m.integrationsEboekhoudenActionBookMoneySent,
    description: `Book money spent that pays no booked invoice, such as bank costs. ledgerId is the bank or cash ledger it left from. ${ROWS} Purchase VAT codes: ${VAT_PURCHASE}.`,
  },
  "7": {
    label: m.integrationsEboekhoudenActionBookJournalEntry,
    description:
      "Book a general journal entry between ledgers, such as a correction or depreciation. ledgerId is the ledger the entry itself is booked on, and each row names the ledgerId opposite it (any category), amount and vatCode, usually GEEN.",
  },
};

type RecordWords = {
  create: () => string;
  update: () => string;
  /** The record in words, and what its fields need saying. */
  words: string;
  fields?: string;
};
// i18n-exempt: model-facing action descriptions stay English
const RECORDS: Record<"relation" | "product" | "ledger" | "cost_center" | "member", RecordWords> = {
  relation: {
    create: m.integrationsEboekhoudenActionCreateRelation,
    update: m.integrationsEboekhoudenActionUpdateRelation,
    words: "customer or supplier (relation)",
    fields: "type is B for a business and P for a private person.",
  },
  product: {
    create: m.integrationsEboekhoudenActionCreateProduct,
    update: m.integrationsEboekhoudenActionUpdateProduct,
    words: "product or service",
    fields: `priceExcl and priceIncl exclude each other. vat is a sales VAT code: ${VAT_SALES}.`,
  },
  ledger: {
    create: m.integrationsEboekhoudenActionCreateLedger,
    update: m.integrationsEboekhoudenActionUpdateLedger,
    words: "ledger in the chart of accounts",
    fields:
      "description is its name. e-Boekhouden accepts only the categories BAL, VW, FIN, DEB and CRED here.",
  },
  cost_center: {
    create: m.integrationsEboekhoudenActionCreateCostCenter,
    update: m.integrationsEboekhoudenActionUpdateCostCenter,
    words: "cost center",
    fields: "description is its name.",
  },
  member: {
    create: m.integrationsEboekhoudenActionCreateMember,
    update: m.integrationsEboekhoudenActionUpdateMember,
    words: "member, for a club or association only",
  },
};

/** What `send_invoice` said before the actions were split; a yes kept under it still holds. */
// i18n-exempt: model-facing action descriptions stay English
const SEND_INVOICE_EARLIER =
  "Create one invoice in e-Boekhouden and email it to the customer's relation at once. body is the invoice with its email part (how it is mailed), checked against e-Boekhouden's published schema before anything is sent. An invoice without email is made with change. A send whose outcome is unclear is never sent again: read the invoice before trying again. After an answer about mail (SMTP_001 to 003, FACT_EMAIL_005) e-Boekhouden does not say whether the invoice was kept, so read the invoices before trying again.";

const DELETE_LABELS = {
  product: m.integrationsEboekhoudenActionDeleteProduct,
  cost_center: m.integrationsEboekhoudenActionDeleteCostCenter,
};

// i18n-exempt: model-facing action descriptions stay English
export const EBOEKHOUDEN_WRITES: readonly Write[] = [
  ...(Object.entries(BOOKINGS) as [EboekhoudenMutationType, Booking][]).map(
    ([type, booking]): Write => ({
      name: EBOEKHOUDEN_MUTATION_TYPES[type].action,
      label: booking.label,
      group: "book",
      effect: "changes",
      record: "mutation",
      method: "POST",
      type,
      description: `${booking.description} It is always mutation type ${type}, so leave type out. ${UNCLEAR}`,
    }),
  ),
  {
    name: "create_invoice",
    label: m.integrationsEboekhoudenActionCreateInvoice,
    group: "makeInvoices",
    effect: "changes",
    record: "invoice",
    method: "POST",
    mails: false,
    description: `Create one sales invoice in e-Boekhouden without mailing it; send_invoice creates one and mails it. Each of items names description, vatCode and ledgerId (category VW or BAL), with quantity and pricePerUnit; inExVat says whether prices include VAT (IN) or not (EX, the default). A mutation part also books it. Sales VAT codes: ${VAT_SALES}. ${UNCLEAR}`,
  },
  {
    name: "send_invoice",
    label: m.integrationsEboekhoudenActionSendInvoice,
    group: "makeInvoices",
    effect: "sends",
    record: "invoice",
    method: "POST",
    mails: true,
    description: SEND_INVOICE_EARLIER.replace("made with change", "made with create_invoice"),
    more: {
      earlier: SEND_INVOICE_EARLIER,
      scope: () => ({ key: "invoice-email", words: "invoices emailed to customers" }),
    },
  },
  ...(Object.keys(RECORDS) as (keyof typeof RECORDS)[]).flatMap((record): Write[] => {
    const { create, update, words, fields } = RECORDS[record];
    const shared = { group: "records", effect: "changes", record } as const;
    const needsName = EBOEKHOUDEN_BODIES[record].update?.required?.includes("name");
    return [
      {
        ...shared,
        name: `create_${record}`,
        label: create,
        method: "POST",
        // i18n-exempt: words served to the crew, which stay English
        description: ["Create one", `${words}.`, fields, UNCLEAR].filter(Boolean).join(" "),
      },
      {
        ...shared,
        name: `update_${record}`,
        label: update,
        method: "PATCH",
        // i18n-exempt: words served to the crew, which stay English
        description: [
          "Change one",
          `${words}, by id. body holds only the fields to change${needsName ? ", and always name" : ""}.`,
          fields,
          UNCLEAR,
        ]
          .filter(Boolean)
          .join(" "),
      },
    ];
  }),
  ...([...EBOEKHOUDEN_REMOVE_RECORDS].reverse() as (keyof typeof DELETE_LABELS)[]).map(
    (record): Write => ({
      name: `delete_${record}`,
      label: DELETE_LABELS[record],
      group: "remove",
      effect: "changes",
      record,
      method: "DELETE",
      description: `Delete one ${record.replace("_", " ")} by id from e-Boekhouden, which cannot be undone, so it starts switched off and asks every time. ${UNCLEAR}`,
      // Settings refuses Always allowed for an action that starts off and asks on every call (`checkGrant`).
      more: { startsOff: true, noLasting: true },
    }),
  ),
];

function bodySchema(write: Write): JsonSchema | undefined {
  const { create, update } = EBOEKHOUDEN_BODIES[write.record];
  return write.method === "POST" ? create : write.method === "PATCH" ? update : undefined;
}

/** The body as it is sent: a booking carries its action's own type. */
const sentBody = (write: Write, body: Row): Row =>
  write.type ? { ...body, type: write.type } : body;

function bodyFaults(write: Write, schema: JsonSchema, body: Row): string[] {
  if (write.type && body.type !== undefined && String(body.type) !== write.type) {
    const other = mutationType(body.type);
    return [
      // i18n-exempt: words served to the crew, which stay English
      `${write.name} books only type ${write.type} (${EBOEKHOUDEN_MUTATION_TYPES[write.type].name})${other ? `; type ${body.type} is ${other.action}` : ""}.`,
    ];
  }
  // An invoice with `email` is mailed to the customer at once, which only send_invoice does.
  if (write.mails === false && "email" in body)
    return [
      // i18n-exempt: words served to the crew, which stay English
      "create_invoice never mails: an invoice with email is mailed to the customer, so create it with send_invoice.",
    ];
  if (write.mails && (typeof body.email !== "object" || body.email === null))
    // i18n-exempt: words served to the crew, which stay English
    return ["send_invoice needs body.email, which names how the invoice is mailed."];
  if (Object.keys(body).length === 0)
    // i18n-exempt: words served to the crew, which stay English
    return [`${write.name} needs at least one field in body.`];
  return checkAgainst(schema, sentBody(write, body));
}

function inputOf(write: Write): z.ZodType {
  const schema = bodySchema(write);
  const id = write.method === "POST" ? {} : { id: recordId };
  if (!schema) return z.strictObject(id);
  return z
    .strictObject({ ...id, body: z.record(z.string(), z.unknown()) })
    .superRefine((input, ctx) => {
      for (const message of bodyFaults(write, schema, input.body))
        ctx.addIssue({ code: "custom", message });
    });
}

/** A part of the published schema as the crew reads it: every object closed, as the check holds it. */
function shown(schema: JsonSchema): Record<string, unknown> {
  const { properties, items, ...rest } = schema;
  return {
    ...(properties ? { type: "object" } : {}),
    ...rest,
    ...(properties
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).map(([name, child]) => [name, shown(child)]),
          ),
          additionalProperties: false,
        }
      : {}),
    ...(items ? { items: shown(items) } : {}),
  };
}

function shownInput(write: Write): Record<string, unknown> | undefined {
  const schema = bodySchema(write);
  if (!schema) return undefined;
  const { type, email, ...others } = schema.properties ?? {};
  const own: JsonSchema = {
    ...schema,
    required: [
      ...(schema.required ?? []).filter((name) => name !== "type" || !write.type),
      ...(write.mails ? ["email"] : []),
    ],
    properties: {
      ...(type && !write.type ? { type } : {}),
      ...others,
      ...(email && write.mails ? { email } : {}),
    },
  };
  const id = write.method === "PATCH" ? { id: { type: "integer" } } : {};
  return {
    type: "object",
    properties: { ...id, body: shown(own) },
    required: [...Object.keys(id), "body"],
    additionalProperties: false,
  };
}

export function writeActions(): IntegrationActionSpec[] {
  return EBOEKHOUDEN_WRITES.map((write) => {
    const schema = shownInput(write);
    return {
      name: write.name,
      label: write.label(),
      group: eboekhoudenGroups[write.group](),
      effect: write.effect,
      description: write.description,
      input: inputOf(write),
      ...(schema ? { schema } : {}),
      ...write.more,
    };
  });
}

/** The one request a checked change is. */
export function writeRequest(
  write: Write,
  input: { id?: number; body?: Row },
): { method: Write["method"]; path: string; body?: Row } {
  const path = EBOEKHOUDEN_WRITE_PATHS[write.record];
  return {
    method: write.method,
    path: write.method === "POST" ? path : `${path}/${input.id}`,
    ...(input.body ? { body: sentBody(write, input.body) } : {}),
  };
}
