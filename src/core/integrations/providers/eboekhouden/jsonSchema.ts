/**
 * The part of JSON Schema e-Boekhouden's OpenAPI v1 request bodies use: object, array, string,
 * integer, number and boolean, with `enum`, `maxLength`, `minimum`, `maxItems`, `required` and the
 * `int32` and `date` formats. Anything else a schema names is refused when this file is read, so a
 * description that grows a keyword fails a test instead of being checked less than it says.
 */
export type JsonSchema = {
  type?: string | readonly string[];
  format?: string;
  enum?: readonly (string | number)[];
  maxLength?: number;
  minimum?: number;
  maxItems?: number;
  required?: readonly string[];
  properties?: { readonly [name: string]: JsonSchema };
  items?: JsonSchema;
};

const KEYWORDS = new Set([
  "type",
  "format",
  "enum",
  "maxLength",
  "minimum",
  "maxItems",
  "required",
  "properties",
  "items",
]);

/** The keywords in `schema` this checker does not read; none for a schema it checks whole. */
export function unreadKeywords(schema: JsonSchema, path = "$"): string[] {
  const unread = Object.keys(schema)
    .filter((key) => !KEYWORDS.has(key))
    .map((key) => `${path}.${key}`);
  for (const [name, child] of Object.entries(schema.properties ?? {}))
    unread.push(...unreadKeywords(child, `${path}.${name}`));
  if (schema.items) unread.push(...unreadKeywords(schema.items, `${path}[]`));
  return unread;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INT32_MAX = 2_147_483_647;

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/**
 * What is wrong with `value` against `schema`, one line per fault with its path, empty when it
 * fits. A property the schema does not list is a fault, so a misspelled field is refused rather than
 * dropped by the service.
 */
export function checkAgainst(schema: JsonSchema, value: unknown, path = "body"): string[] {
  const types = schema.type === undefined ? undefined : [schema.type].flat();
  const actual = typeOf(value);
  if (types && !types.includes(actual) && !(actual === "integer" && types.includes("number")))
    // i18n-exempt: words served to the crew, which stay English
    return [`${path} must be ${types.join(" or ")}, not ${actual}`];
  const faults: string[] = [];
  if (schema.enum && !schema.enum.includes(value as string | number))
    // i18n-exempt: words served to the crew, which stay English
    faults.push(`${path} must be one of ${schema.enum.join(", ")}`);
  if (typeof value === "string") {
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      // i18n-exempt: words served to the crew, which stay English
      faults.push(`${path} is longer than ${schema.maxLength} characters`);
    if (schema.format === "date" && !(DATE.test(value) && !Number.isNaN(Date.parse(value))))
      // i18n-exempt: words served to the crew, which stay English
      faults.push(`${path} must be a date like 2026-12-31`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      // i18n-exempt: words served to the crew, which stay English
      faults.push(`${path} must be at least ${schema.minimum}`);
    if (schema.format === "int32" && Math.abs(value) > INT32_MAX)
      // i18n-exempt: words served to the crew, which stay English
      faults.push(`${path} does not fit a 32-bit integer`);
  }
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      // i18n-exempt: words served to the crew, which stay English
      faults.push(`${path} holds more than ${schema.maxItems} items`);
    const { items } = schema;
    if (items)
      for (const [at, item] of value.entries())
        faults.push(...checkAgainst(items, item, `${path}[${at}]`));
  }
  if (actual === "object") {
    const record = value as Record<string, unknown>;
    // i18n-exempt: words served to the crew, which stay English
    for (const name of schema.required ?? [])
      if (record[name] === undefined) faults.push(`${path}.${name} is required`);
    for (const [name, child] of Object.entries(record)) {
      const known = schema.properties?.[name];
      if (!known) {
        // i18n-exempt: words served to the crew, which stay English
        faults.push(`${path}.${name} is not a field of this record`);
        continue;
      }
      faults.push(...checkAgainst(known, child, `${path}.${name}`));
    }
  }
  return faults;
}
