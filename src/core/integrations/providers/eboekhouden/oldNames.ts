import { z } from "zod";
import type { IntegrationSplit } from "../../binding";
import {
  EBOEKHOUDEN_REMOVE_RECORDS,
  EBOEKHOUDEN_RESOURCE_NAMES,
  EBOEKHOUDEN_RESOURCES,
  EBOEKHOUDEN_WRITE_RECORDS,
  type EboekhoudenResource,
  type EboekhoudenResourceName,
  mutationType,
} from "./openapi";
import { EBOEKHOUDEN_READS, filterMap, MAX_PAGE, recordId } from "./reads";
import { EBOEKHOUDEN_WRITES } from "./writes";

/**
 * The three broad actions e-Boekhouden had before its named ones (docs/integrations.md, "Splitting an
 * action"): `read`, `change` and `remove`. `send_invoice` kept its name, its input and what it does,
 * so it is an action still and never one of these. Each `was` text is the one that shipped, letter
 * for letter: a yes is bound to it.
 */

const readInput = z.strictObject({
  resource: z.enum(EBOEKHOUDEN_RESOURCE_NAMES),
  id: recordId.optional(),
  filters: filterMap.optional(),
  limit: z.number().int().min(1).max(MAX_PAGE).optional(),
  offset: z.number().int().min(0).optional(),
});
const changeInput = z.strictObject({
  record: z.enum(EBOEKHOUDEN_WRITE_RECORDS),
  id: recordId.optional(),
  body: z.record(z.string(), z.unknown()),
});
const removeInput = z.strictObject({ record: z.enum(EBOEKHOUDEN_REMOVE_RECORDS), id: recordId });

/** `read` named every resource and its filters, so its shipped text is worked out as it was then. */
function readDescription(): string {
  const resources = EBOEKHOUDEN_RESOURCE_NAMES.map((name) => {
    const resource: EboekhoudenResource = EBOEKHOUDEN_RESOURCES[name];
    const filters = Object.keys(resource.filters);
    const parts = [
      // i18n-exempt: words served to the crew, which stay English
      resource.item ? "by id or listed" : "listed",
      // i18n-exempt: words served to the crew, which stay English
      filters.length > 0 ? `filters ${filters.join(", ")}` : undefined,
      // i18n-exempt: words served to the crew, which stay English
      resource.required ? `requires ${resource.required.join(", ")}` : undefined,
    ].filter(Boolean);
    return `${name} (${parts.join("; ")})`;
  }).join("; ");
  // i18n-exempt: model-facing action description stays English
  return `Read this administration's bookkeeping from e-Boekhouden. resource is one of: ${resources}. Give id to read one record. filters maps a filter to a value, and a filter may carry an operator as in name[like] with % wildcards, or name[not_eq]. Paged resources take limit (up to 2000) and offset. Answers are e-Boekhouden's own JSON.`;
}

const unfit = (error: z.ZodError) => ({
  // i18n-exempt: words served to the crew, which stay English
  refused: `This input names none of them: ${error.issues
    .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
    .join("; ")}`,
});

const readFor = (resource: EboekhoudenResourceName, one: boolean, side?: unknown) =>
  EBOEKHOUDEN_READS.find(
    (read) =>
      read.resource === resource &&
      Boolean(read.one) === one &&
      (read.fixed === undefined || read.fixed.credDeb === side),
  );

function resolveRead(value: unknown): ReturnType<IntegrationSplit["resolve"]> {
  const old = readInput.safeParse(value);
  if (!old.success) return unfit(old.error);
  const { resource, id, ...listed } = old.data;
  if (id !== undefined) {
    const read = readFor(resource, true);
    // i18n-exempt: words served to the crew, which stay English
    if (!read) return { refused: `${resource} has no single record to read by id.` };
    // A record is found by its id alone; only a ledger's balance takes filters beside it.
    const filters = read.fields && listed.filters ? { filters: listed.filters } : {};
    return { action: read.name, input: { id, ...filters } };
  }
  if (resource !== "outstanding_invoice") {
    const read = readFor(resource, false);
    return read
      ? { action: read.name, input: listed }
      : // i18n-exempt: words served to the crew, which stay English
        { refused: `${resource} is not listed.` };
  }
  const { credDeb, ...filters } = listed.filters ?? {};
  const read = readFor(resource, false, credDeb);
  if (!read)
    return {
      // i18n-exempt: words served to the crew, which stay English
      refused:
        "outstanding_invoice needs the filter credDeb: D for list_unpaid_sales_invoices, C for list_unpaid_purchase_invoices.",
    };
  // The old read left the page to e-Boekhouden, whose own is 100; the new action's is larger.
  return {
    action: read.name,
    input: { limit: 100, ...listed, ...(listed.filters ? { filters } : {}) },
  };
}

const writeFor = (record: string, method: string) =>
  EBOEKHOUDEN_WRITES.find((write) => write.record === record && write.method === method)?.name;

function resolveChange(value: unknown): ReturnType<IntegrationSplit["resolve"]> {
  const old = changeInput.safeParse(value);
  if (!old.success) return unfit(old.error);
  const { record, id, body } = old.data;
  if (record === "mutation" && id === undefined) {
    const booking = mutationType(body.type);
    return booking
      ? { action: booking.action, input: { body } }
      : // i18n-exempt: words served to the crew, which stay English
        { refused: "A mutation needs body.type from 1 to 7, which says what it books." };
  }
  // An invoice with `email` reaches create_invoice too, which refuses it and names send_invoice.
  const action = writeFor(record, id === undefined ? "POST" : "PATCH");
  return action
    ? { action, input: id === undefined ? { body } : { id, body } }
    : // i18n-exempt: words served to the crew, which stay English
      { refused: `A ${record} is only created; leave out id.` };
}

function resolveRemove(value: unknown): ReturnType<IntegrationSplit["resolve"]> {
  const old = removeInput.safeParse(value);
  if (!old.success) return unfit(old.error);
  return { action: `delete_${old.data.record}`, input: { id: old.data.id } };
}

const writes = (keep: (write: (typeof EBOEKHOUDEN_WRITES)[number]) => boolean) =>
  EBOEKHOUDEN_WRITES.filter(keep).map((write) => write.name);

export function eboekhoudenSplits(): readonly IntegrationSplit[] {
  return [
    {
      name: "read",
      was: { descriptions: [readDescription()], effect: "reads" },
      covers: EBOEKHOUDEN_READS.map((read) => read.name),
      resolve: resolveRead,
    },
    {
      name: "change",
      // i18n-exempt: model-facing action description stays English
      was: {
        descriptions: [
          "Create or update one record in e-Boekhouden: record is relation, product, ledger, cost_center, member, mutation or invoice. Without id it creates; with id it updates (a mutation and an invoice are only created). body holds the record's fields and is checked against e-Boekhouden's published schema before anything is sent. A change whose outcome is unclear is never sent again: read the record before trying again.",
        ],
        effect: "changes",
      },
      covers: writes((write) => write.effect === "changes" && write.method !== "DELETE"),
      resolve: resolveChange,
    },
    {
      name: "remove",
      // i18n-exempt: model-facing action description stays English
      was: {
        descriptions: [
          "Delete one cost_center or one product by id from e-Boekhouden. It starts switched off, since a deletion cannot be undone. A removal whose outcome is unclear is never sent again: read the record before trying again.",
        ],
        effect: "changes",
      },
      covers: writes((write) => write.method === "DELETE"),
      resolve: resolveRemove,
    },
  ];
}
