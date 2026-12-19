import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import type { IntegrationActionSpec } from "../../binding";
import { checkAgainst, type JsonSchema } from "./jsonSchema";
import {
  EBOEKHOUDEN_BODIES,
  EBOEKHOUDEN_REMOVE_RECORDS,
  EBOEKHOUDEN_RESOURCE_NAMES,
  EBOEKHOUDEN_RESOURCES,
  EBOEKHOUDEN_WRITE_PATHS,
  EBOEKHOUDEN_WRITE_RECORDS,
  type EboekhoudenResource,
  type EboekhoudenResourceName,
} from "./openapi";

/** A filter name as the API takes it, with an optional operator: `name`, `name[not_eq]`, `name[like]`. */
const FILTER_KEY = /^([A-Za-z][A-Za-z0-9]*)(\[[a-z_]+\])?$/;
const MAX_PAGE = 2000;
const recordId = z.number().int().min(-2_147_483_648).max(2_147_483_647);

function resourceOf(name: EboekhoudenResourceName): EboekhoudenResource {
  return EBOEKHOUDEN_RESOURCES[name];
}

const readInput = z
  .strictObject({
    resource: z.enum(EBOEKHOUDEN_RESOURCE_NAMES),
    id: recordId.optional(),
    filters: z
      .record(z.string().max(80), z.union([z.string().max(200), z.number(), z.boolean()]))
      .optional(),
    limit: z.number().int().min(1).max(MAX_PAGE).optional(),
    offset: z.number().int().min(0).optional(),
  })
  .superRefine((input, ctx) => {
    const resource = resourceOf(input.resource);
    const fault = (message: string) => ctx.addIssue({ code: "custom", message });
    if (input.id !== undefined && !resource.item)
      // i18n-exempt: words served to the crew, which stay English
      fault(`${input.resource} has no single record to read by id.`);
    if (!resource.paged && (input.limit !== undefined || input.offset !== undefined))
      // i18n-exempt: words served to the crew, which stay English
      fault(`${input.resource} is not paged; leave out limit and offset.`);
    const names = new Set<string>();
    for (const key of Object.keys(input.filters ?? {})) {
      const name = FILTER_KEY.exec(key)?.[1];
      if (!name || !(resource.filters as readonly string[]).includes(name))
        fault(
          // i18n-exempt: words served to the crew, which stay English
          `${key} is not a filter of ${input.resource}; it takes ${resource.filters.join(", ") || "none"}.`,
        );
      else names.add(name);
    }
    if (input.id === undefined)
      // i18n-exempt: words served to the crew, which stay English
      for (const required of resource.required ?? [])
        if (!names.has(required)) fault(`${input.resource} needs the filter ${required}.`);
  });
export type EboekhoudenReadInput = z.infer<typeof readInput>;

const changeInput = z
  .strictObject({
    record: z.enum(EBOEKHOUDEN_WRITE_RECORDS),
    id: recordId.optional(),
    body: z.record(z.string(), z.unknown()),
  })
  .superRefine((input, ctx) => {
    const schemas = EBOEKHOUDEN_BODIES[input.record];
    const schema = input.id === undefined ? schemas.create : schemas.update;
    if (!schema) {
      ctx.addIssue({
        code: "custom",
        // i18n-exempt: words served to the crew, which stay English
        message: `A ${input.record} is only created; leave out id.`,
      });
      return;
    }
    // An invoice with `email` is mailed to the customer at once, which only send_invoice does.
    if (input.record === "invoice" && "email" in input.body)
      ctx.addIssue({
        code: "custom",
        // i18n-exempt: words served to the crew, which stay English
        message: "An invoice with email is mailed to the customer: create it with send_invoice.",
      });
    for (const message of checkAgainst(schema, input.body))
      ctx.addIssue({ code: "custom", message });
  });
export type EboekhoudenChangeInput = z.infer<typeof changeInput>;

const sendInvoiceInput = z
  .strictObject({ body: z.record(z.string(), z.unknown()) })
  .superRefine((input, ctx) => {
    if (typeof input.body.email !== "object" || input.body.email === null)
      ctx.addIssue({
        code: "custom",
        // i18n-exempt: words served to the crew, which stay English
        message: "send_invoice needs body.email, which names how the invoice is mailed.",
      });
    const schema = EBOEKHOUDEN_BODIES.invoice.create;
    if (schema)
      for (const message of checkAgainst(schema, input.body))
        ctx.addIssue({ code: "custom", message });
  });
export type EboekhoudenSendInvoiceInput = z.infer<typeof sendInvoiceInput>;

const removeInput = z.strictObject({
  record: z.enum(EBOEKHOUDEN_REMOVE_RECORDS),
  id: recordId,
});
export type EboekhoudenRemoveInput = z.infer<typeof removeInput>;

/** The route and query a read takes. */
export function readRequest(input: EboekhoudenReadInput): {
  path: string;
  query: Record<string, string>;
} {
  const resource = resourceOf(input.resource);
  const path =
    input.id !== undefined && resource.item
      ? resource.item.replace("{id}", String(input.id))
      : resource.list;
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.filters ?? {})) query[key] = String(value);
  if (input.limit !== undefined) query.limit = String(input.limit);
  if (input.offset !== undefined) query.offset = String(input.offset);
  return { path, query };
}

/** The route a create or update takes: `POST /v1/relation`, or `PATCH /v1/relation/{id}`. */
export function changeRequest(input: EboekhoudenChangeInput): {
  method: "POST" | "PATCH";
  path: string;
} {
  const base = EBOEKHOUDEN_WRITE_PATHS;
  return input.id === undefined
    ? { method: "POST", path: base[input.record] }
    : { method: "PATCH", path: `${base[input.record]}/${input.id}` };
}

export function removeRequest(input: EboekhoudenRemoveInput): { path: string } {
  return { path: `${EBOEKHOUDEN_WRITE_PATHS[input.record]}/${input.id}` };
}

function fieldWords(name: string, schema: JsonSchema, required: boolean): string {
  const types = [schema.type ?? "any"].flat().filter((type) => type !== "null");
  let kind = types.join("|");
  if (schema.enum) kind = schema.enum.join("|");
  else if (schema.format === "date") kind = "date";
  else if (schema.properties)
    // i18n-exempt: words served to the crew, which stay English
    kind = `object {${fieldList(schema)}}`;
  else if (schema.type === "array" && schema.items?.properties)
    // i18n-exempt: words served to the crew, which stay English
    kind = `array of {${fieldList(schema.items)}}`;
  else if (schema.maxLength !== undefined) kind = `${kind}<=${schema.maxLength}`;
  return `${name}${required ? "*" : ""}:${kind}`;
}

function fieldList(schema: JsonSchema, leaveOut: readonly string[] = []): string {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {})
    .filter(([name]) => !leaveOut.includes(name))
    .map(([name, child]) => fieldWords(name, child, required.has(name)))
    .join(", ");
}

/**
 * What the crew reads about the fields of a change before it writes one, worked out from the
 * schemas themselves so the words cannot drift from what is checked.
 */
export function eboekhoudenFieldGuide(): string {
  const lines = EBOEKHOUDEN_WRITE_RECORDS.map((record) => {
    const { create, update } = EBOEKHOUDEN_BODIES[record];
    // An invoice's email part is send_invoice's, which the change action refuses.
    const created = create
      ? // i18n-exempt: words served to the crew, which stay English
        `create (no id): ${fieldList(create, record === "invoice" ? ["email"] : [])}`
      : "";
    const sameFields =
      create &&
      update &&
      Object.keys(create.properties ?? {}).join() === Object.keys(update.properties ?? {}).join();
    const updated = !update
      ? // i18n-exempt: words served to the crew, which stay English
        "only created, never updated"
      : sameFields
        ? // i18n-exempt: words served to the crew, which stay English
          "update (with id) takes the same fields, all optional, and null clears a field that allows it"
        : // i18n-exempt: words served to the crew, which stay English
          `update (with id): ${fieldList(update)}`;
    return `${record}: ${[created, updated].filter(Boolean).join("; ")}`;
  });
  // i18n-exempt: words served to the crew, which stay English
  const invoice = EBOEKHOUDEN_BODIES.invoice.create;
  const mailed = invoice?.properties?.email;
  const sent = mailed
    ? // i18n-exempt: words served to the crew, which stay English
      `\nsend_invoice's body is an invoice (the fields above) with email: ${fieldWords("email", mailed, true)}`
    : "";
  // i18n-exempt: words served to the crew, which stay English
  return `Fields of a change's body (* is required, dates are 2026-12-31):\n${lines.join("\n")}${sent}`;
}

export function eboekhoudenActions(): readonly IntegrationActionSpec[] {
  const resources = EBOEKHOUDEN_RESOURCE_NAMES.map((name) => {
    const resource = resourceOf(name);
    const parts = [
      // i18n-exempt: words served to the crew, which stay English
      resource.item ? "by id or listed" : "listed",
      // i18n-exempt: words served to the crew, which stay English
      resource.filters.length > 0 ? `filters ${resource.filters.join(", ")}` : undefined,
      // i18n-exempt: words served to the crew, which stay English
      resource.required ? `requires ${resource.required.join(", ")}` : undefined,
    ].filter(Boolean);
    return `${name} (${parts.join("; ")})`;
  }).join("; ");
  return [
    {
      name: "read",
      label: m.integrationsEboekhoudenActionRead(),
      effect: "reads",
      // i18n-exempt: model-facing action description stays English
      description: `Read this administration's bookkeeping from e-Boekhouden. resource is one of: ${resources}. Give id to read one record. filters maps a filter to a value, and a filter may carry an operator as in name[like] with % wildcards, or name[not_eq]. Paged resources take limit (up to 2000) and offset. Answers are e-Boekhouden's own JSON.`,
      input: readInput,
    },
    {
      name: "change",
      label: m.integrationsEboekhoudenActionChange(),
      effect: "changes",
      // i18n-exempt: model-facing action description stays English
      description:
        "Create or update one record in e-Boekhouden: record is relation, product, ledger, cost_center, member, mutation or invoice. Without id it creates; with id it updates (a mutation and an invoice are only created). body holds the record's fields and is checked against e-Boekhouden's published schema before anything is sent. A change whose outcome is unclear is never sent again: read the record before trying again.",
      input: changeInput,
      scope: (input) => {
        const { record } = changeInput.parse(input);
        // i18n-exempt: words served to the crew, which stay English
        return { key: `record:${record}`, words: `changes to ${record.replace("_", " ")} records` };
      },
    },
    {
      name: "send_invoice",
      label: m.integrationsEboekhoudenActionSendInvoice(),
      effect: "sends",
      // i18n-exempt: model-facing action description stays English
      description:
        "Create one invoice in e-Boekhouden and email it to the customer's relation at once. body is the invoice with its email part (how it is mailed), checked against e-Boekhouden's published schema before anything is sent. An invoice without email is made with change. A send whose outcome is unclear is never sent again: read the invoice before trying again. After an answer about mail (SMTP_001 to 003, FACT_EMAIL_005) e-Boekhouden does not say whether the invoice was kept, so read the invoices before trying again.",
      input: sendInvoiceInput,
      scope: () => ({
        key: "invoice-email",
        // i18n-exempt: words served to the crew, which stay English
        words: "invoices emailed to customers",
      }),
    },
    {
      name: "remove",
      label: m.integrationsEboekhoudenActionRemove(),
      effect: "changes",
      startsOff: true,
      // Each deletion asks even once switched on: the card offers no lasting yes. Settings does not
      // yet refuse Always allowed for this action; that refusal for actions that are both noLasting
      // and startsOff lands with the Rentman connection, which this change merges after.
      noLasting: true,
      // i18n-exempt: model-facing action description stays English
      description:
        "Delete one cost_center or one product by id from e-Boekhouden. It starts switched off, since a deletion cannot be undone. A removal whose outcome is unclear is never sent again: read the record before trying again.",
      input: removeInput,
      scope: (input) => {
        const { record } = removeInput.parse(input);
        return {
          key: `record:${record}`,
          // i18n-exempt: words served to the crew, which stay English
          words: `removals of ${record.replace("_", " ")} records`,
        };
      },
    },
  ];
}
