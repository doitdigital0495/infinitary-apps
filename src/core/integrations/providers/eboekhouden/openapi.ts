/**
 * e-Boekhouden's published OpenAPI v1 (https://api.e-boekhouden.nl/openapi/v1.json), reduced to what
 * the broker may send: the 23 GET routes by resource and the 14 write routes, whose request bodies
 * are checked against `EBOEKHOUDEN_BODIES` before anything leaves (docs/integrations.md,
 * "e-Boekhouden"). The two session routes are the broker's own and are not listed here.
 * Written from the description's schemas with prose and examples removed; a route the description
 * adds later is refused until this file lists it.
 */

import type { JsonSchema } from "./jsonSchema";

/**
 * The operators a query name takes, by the format the description gives it: `filter-string`,
 * `filter-int64`, `filter-date`, or none. e-Boekhouden documents no error for one it does not know,
 * so a filter it may drop without a word is refused here and never read as an answer to it.
 */
export const EBOEKHOUDEN_FILTER_OPERATORS = {
  text: ["eq", "not_eq", "like", "not_like"],
  number: ["eq", "not_eq", "gt", "gte", "lt", "lte", "range"],
  date: ["eq", "not_eq", "gt", "gte", "lt", "lte", "range"],
  exact: [],
} as const satisfies Record<string, readonly string[]>;
export type EboekhoudenFilterKind = keyof typeof EBOEKHOUDEN_FILTER_OPERATORS;

export type EboekhoudenResource = {
  /** The list route, or the only route of a resource with no id. */
  list: string;
  /** The route for one record, with `{id}` in place of its id. */
  item?: string;
  /** Whether the list takes `limit` and `offset`. */
  paged: boolean;
  /** The query names the list takes, each with the operators it takes, as `name[like]`. */
  filters: Readonly<Record<string, EboekhoudenFilterKind>>;
  /** Query names the route refuses to run without. */
  required?: readonly string[];
};

export const EBOEKHOUDEN_RESOURCES = {
  administration: { list: "/v1/administration", paged: true, filters: {} },
  linked_administration: { list: "/v1/administration/linked", paged: true, filters: {} },
  cost_center: {
    list: "/v1/costcenter",
    item: "/v1/costcenter/{id}",
    paged: true,
    filters: { parentId: "text", description: "text" },
  },
  email_template: { list: "/v1/emailtemplate", paged: true, filters: {} },
  invoice: {
    list: "/v1/invoice",
    item: "/v1/invoice/{id}",
    paged: true,
    filters: { invoiceNumber: "text", relationId: "exact", date: "date" },
  },
  invoice_template: {
    list: "/v1/invoicetemplate",
    paged: true,
    filters: { name: "text", type: "exact", active: "exact" },
  },
  ledger: {
    list: "/v1/ledger",
    item: "/v1/ledger/{id}",
    paged: true,
    filters: { code: "text", category: "text" },
  },
  ledger_balance: {
    list: "/v1/ledger/balances",
    item: "/v1/ledger/{id}/balance",
    paged: false,
    filters: { costCenterId: "exact", from: "exact", to: "exact" },
  },
  member: {
    list: "/v1/member",
    item: "/v1/member/{id}",
    paged: true,
    filters: { memberNumber: "text", name: "text", email: "text", city: "text" },
  },
  mutation: {
    list: "/v1/mutation",
    item: "/v1/mutation/{id}",
    paged: true,
    filters: {
      type: "exact",
      id: "number",
      description: "text",
      invoiceNumber: "text",
      date: "date",
    },
  },
  outstanding_invoice: {
    list: "/v1/mutation/invoice/outstanding",
    paged: true,
    filters: { credDeb: "exact", invoiceNumber: "text" },
    required: ["credDeb"],
  },
  product: {
    list: "/v1/product",
    item: "/v1/product/{id}",
    paged: true,
    filters: { code: "text", groupCode: "text" },
  },
  product_group: { list: "/v1/product/groups", paged: false, filters: {} },
  relation: {
    list: "/v1/relation",
    item: "/v1/relation/{id}",
    paged: true,
    filters: {
      code: "text",
      type: "text",
      email: "text",
      name: "text",
      contact: "text",
      city: "text",
    },
  },
  unit: { list: "/v1/unit", paged: true, filters: { singular: "text", plural: "text" } },
} as const satisfies Record<string, EboekhoudenResource>;

export type EboekhoudenResourceName = keyof typeof EBOEKHOUDEN_RESOURCES;
export const EBOEKHOUDEN_RESOURCE_NAMES = Object.keys(EBOEKHOUDEN_RESOURCES) as [
  EboekhoudenResourceName,
  ...EboekhoudenResourceName[],
];

/** The record types a change creates (POST) or updates (PATCH); a mutation and an invoice are only created. */
export const EBOEKHOUDEN_WRITE_RECORDS = [
  "relation",
  "product",
  "ledger",
  "cost_center",
  "member",
  "mutation",
  "invoice",
] as const;
export type EboekhoudenWriteRecord = (typeof EBOEKHOUDEN_WRITE_RECORDS)[number];

/** Where each record type's create and update go, as the route's path without its id. */
export const EBOEKHOUDEN_WRITE_PATHS: Record<EboekhoudenWriteRecord, string> = {
  relation: "/v1/relation",
  product: "/v1/product",
  ledger: "/v1/ledger",
  cost_center: "/v1/costcenter",
  member: "/v1/member",
  mutation: "/v1/mutation",
  invoice: "/v1/invoice",
};

/**
 * What each mutation type is, in the API's own words (`typeName` on a booking), and the one action
 * that books it (docs/integrations.md, "e-Boekhouden").
 */
// i18n-exempt: e-Boekhouden's own type names, served to the crew, which stay English
export const EBOEKHOUDEN_MUTATION_TYPES = {
  "1": { name: "Invoice received", action: "book_purchase_invoice" },
  "2": { name: "Invoice sent", action: "book_sales_invoice" },
  "3": { name: "Invoice payment received", action: "book_customer_payment" },
  "4": { name: "Invoice payment sent", action: "book_supplier_payment" },
  "5": { name: "Money received", action: "book_money_received" },
  "6": { name: "Money sent", action: "book_money_sent" },
  "7": { name: "General journal entry", action: "book_journal_entry" },
} as const;
export type EboekhoudenMutationType = keyof typeof EBOEKHOUDEN_MUTATION_TYPES;

export function mutationType(value: unknown) {
  return Object.hasOwn(EBOEKHOUDEN_MUTATION_TYPES, String(value))
    ? EBOEKHOUDEN_MUTATION_TYPES[String(value) as EboekhoudenMutationType]
    : undefined;
}

/** The two records a remove deletes. */
export const EBOEKHOUDEN_REMOVE_RECORDS = ["cost_center", "product"] as const;

export const EBOEKHOUDEN_BODIES: Record<
  EboekhoudenWriteRecord,
  { create?: JsonSchema; update?: JsonSchema }
> = {
  cost_center: {
    create: {
      properties: {
        description: { maxLength: 50, type: "string" },
        parentId: { type: "integer", format: "int32" },
        active: { type: "boolean" },
      },
    },
    update: {
      properties: {
        description: { maxLength: 50, type: "string" },
        active: { type: ["null", "boolean"] },
      },
    },
  },
  invoice: {
    create: {
      required: ["relationId", "termOfPayment", "templateId", "items"],
      properties: {
        invoiceNumber: { maxLength: 50, type: ["null", "string"] },
        relationId: { type: "integer", format: "int32" },
        date: { type: "string", format: "date" },
        termOfPayment: { minimum: 0, type: "integer", format: "int32" },
        inExVat: { enum: ["IN", "EX"], type: "string" },
        templateId: { type: "integer", format: "int32" },
        emailTemplateId: { type: "integer", format: "int32" },
        reference: { maxLength: 50, type: "string" },
        text: { maxLength: 35000, type: "string" },
        print: { type: "boolean" },
        email: {
          properties: {
            fromEmail: { type: "string" },
            fromName: { type: "string" },
            subject: { type: "string" },
            body: { type: "string" },
            attachUbl: { type: "boolean" },
            invoiceUbl: { type: "boolean" },
          },
        },
        directDebit: {
          required: ["iban"],
          properties: {
            iban: { maxLength: 150, type: "string" },
            mandateType: { maxLength: 1, enum: ["O", "E", "R", "D"], type: "string" },
            mandateId: { maxLength: 35, type: "string" },
            mandateSignedDate: { type: "string", format: "date" },
            name: { maxLength: 150, type: "string" },
            city: { maxLength: 150, type: "string" },
            descriptionLine1: { maxLength: 50, type: "string" },
            descriptionLine2: { maxLength: 50, type: "string" },
            descriptionLine3: { maxLength: 50, type: "string" },
          },
        },
        mutation: {
          properties: {
            description: { maxLength: 200, type: "string" },
            checkPaymentReference: { type: "boolean" },
            paymentReference: { maxLength: 50, type: "string" },
            ledgerId: { type: "integer", format: "int32" },
          },
        },
        items: {
          maxItems: 500,
          type: "array",
          items: {
            required: ["description", "vatCode", "ledgerId"],
            properties: {
              quantity: { type: "number" },
              amount: { type: "number" },
              unitId: { type: ["null", "integer"], format: "int32" },
              code: { maxLength: 50, type: "string" },
              productId: { type: ["null", "integer"], format: "int32" },
              description: { type: "string" },
              pricePerUnit: { type: "number" },
              vatCode: {
                enum: [
                  "HOOG_VERK_21",
                  "LAAG_VERK_9",
                  "VERL_VERK",
                  "VERL_VERK_L9",
                  "AFW",
                  "BU_EU_VERK",
                  "BI_EU_VERK",
                  "BI_EU_VERK_D",
                  "AFST_VERK",
                  "LAAG_INK_9",
                  "HOOG_INK_21",
                  "VERL_INK",
                  "AFW_VERK",
                  "BU_EU_INK",
                  "BI_EU_INK",
                  "GEEN",
                ],
                type: "string",
              },
              vatAmount: { type: "number" },
              ledgerId: { type: "integer", format: "int32" },
              costCenterId: { type: ["null", "integer"], format: "int32" },
              discountAmount: { type: ["null", "number"] },
              discountPercentage: { type: ["null", "number"] },
            },
          },
        },
      },
    },
  },
  ledger: {
    create: {
      required: ["code", "description"],
      properties: {
        code: { type: "string" },
        description: { type: "string" },
        category: {
          enum: ["BAL", "VW", "AF6", "AF19", "AFOVERIG", "VOOR", "BTWRC", "FIN", "DEB", "CRED"],
          type: "string",
        },
        group: { type: "string" },
      },
    },
    update: {
      properties: {
        code: { maxLength: 10, type: "string" },
        description: { maxLength: 100, type: "string" },
        category: {
          enum: ["BAL", "VW", "AF6", "AF19", "AFOVERIG", "VOOR", "BTWRC", "FIN", "DEB", "CRED"],
          type: "string",
        },
        group: { maxLength: 50, type: "string" },
      },
    },
  },
  member: {
    update: {
      required: ["name"],
      properties: {
        memberNumber: { maxLength: 30, type: "string" },
        name: { maxLength: 100, type: "string" },
        salutation: { maxLength: 50, type: "string" },
        gender: { maxLength: 1, enum: ["m", "v", "a"], type: "string" },
        address: { maxLength: 150, type: "string" },
        postalCode: { maxLength: 50, type: "string" },
        city: { maxLength: 50, type: "string" },
        country: { maxLength: 50, type: "string" },
        phoneNumber: { maxLength: 50, type: "string" },
        mobilePhoneNumber: { maxLength: 50, type: "string" },
        faxNumber: { maxLength: 50, type: "string" },
        emailAddress: { maxLength: 150, type: "string" },
        emailAddressInvoice: { maxLength: 150, type: "string" },
        emailAddressReminder: { maxLength: 150, type: "string" },
        note: { maxLength: 40000, type: "string" },
        termOfPayment: { type: ["null", "integer"], format: "int32" },
        iban: { maxLength: 50, type: "string" },
        bic: { maxLength: 20, type: "string" },
        freeText1: { maxLength: 100, type: "string" },
        freeText2: { maxLength: 100, type: "string" },
        freeText3: { maxLength: 100, type: "string" },
        freeText4: { maxLength: 100, type: "string" },
        freeText5: { maxLength: 100, type: "string" },
        freeText6: { maxLength: 100, type: "string" },
        freeText7: { maxLength: 100, type: "string" },
        freeText8: { maxLength: 100, type: "string" },
        freeText9: { maxLength: 100, type: "string" },
        freeText10: { maxLength: 100, type: "string" },
        doNotReceiveNewsletters: { type: ["null", "boolean"] },
        ledgerId: { type: ["null", "integer"], format: "int32" },
        mandate: { type: "boolean" },
        mandateType: { maxLength: 1, enum: ["E", "D"], type: "string" },
        mandateId: { maxLength: 35, type: "string" },
        mandateSignedDate: { type: ["null", "string"], format: "date" },
      },
    },
    create: {
      required: ["name"],
      properties: {
        memberNumber: { maxLength: 30, type: "string" },
        name: { maxLength: 100, type: "string" },
        salutation: { maxLength: 50, type: "string" },
        gender: { maxLength: 1, enum: ["m", "v", "a"], type: "string" },
        address: { maxLength: 150, type: "string" },
        postalCode: { maxLength: 50, type: "string" },
        city: { maxLength: 50, type: "string" },
        country: { maxLength: 50, type: "string" },
        phoneNumber: { maxLength: 50, type: "string" },
        mobilePhoneNumber: { maxLength: 50, type: "string" },
        faxNumber: { maxLength: 50, type: "string" },
        emailAddress: { maxLength: 150, type: "string" },
        emailAddressInvoice: { maxLength: 150, type: "string" },
        emailAddressReminder: { maxLength: 150, type: "string" },
        note: { maxLength: 40000, type: "string" },
        termOfPayment: { type: ["null", "integer"], format: "int32" },
        iban: { maxLength: 50, type: "string" },
        bic: { maxLength: 20, type: "string" },
        freeText1: { maxLength: 100, type: "string" },
        freeText2: { maxLength: 100, type: "string" },
        freeText3: { maxLength: 100, type: "string" },
        freeText4: { maxLength: 100, type: "string" },
        freeText5: { maxLength: 100, type: "string" },
        freeText6: { maxLength: 100, type: "string" },
        freeText7: { maxLength: 100, type: "string" },
        freeText8: { maxLength: 100, type: "string" },
        freeText9: { maxLength: 100, type: "string" },
        freeText10: { maxLength: 100, type: "string" },
        doNotReceiveNewsletters: { type: ["null", "boolean"] },
        ledgerId: { type: ["null", "integer"], format: "int32" },
        mandate: { type: "boolean" },
        mandateType: { maxLength: 1, enum: ["E", "D"], type: "string" },
        mandateId: { maxLength: 35, type: "string" },
        mandateSignedDate: { type: ["null", "string"], format: "date" },
      },
    },
  },
  mutation: {
    create: {
      required: ["type", "date", "ledgerId"],
      properties: {
        type: { enum: ["1", "2", "3", "4", "5", "6", "7"], type: "string" },
        date: { type: "string", format: "date" },
        ledgerId: { type: "integer", format: "int32" },
        invoiceNumber: { maxLength: 50, type: "string" },
        entryNumber: { maxLength: 50, type: "string" },
        termOfPayment: { type: "integer", format: "int32" },
        checkPaymentReference: { type: "boolean" },
        paymentReference: { type: "string" },
        inExVat: { type: "string" },
        description: { maxLength: 50, type: "string" },
        relationId: { type: "integer", format: "int32" },
        rows: {
          maxItems: 500,
          type: "array",
          items: {
            required: ["vatCode", "amount"],
            properties: {
              ledgerId: { type: "integer", format: "int32" },
              vatCode: {
                enum: [
                  "HOOG_VERK_21",
                  "LAAG_VERK_9",
                  "VERL_VERK",
                  "VERL_VERK_L9",
                  "AFW",
                  "BU_EU_VERK",
                  "BI_EU_VERK",
                  "BI_EU_VERK_D",
                  "AFST_VERK",
                  "LAAG_INK_9",
                  "HOOG_INK_21",
                  "VERL_INK",
                  "AFW_VERK",
                  "BU_EU_INK",
                  "BI_EU_INK",
                  "GEEN",
                ],
                type: "string",
              },
              vatAmount: { type: "number" },
              costCenterId: { type: "integer", format: "int32" },
              amount: { type: "number" },
              description: { type: "string" },
              invoiceNumber: { type: "string" },
              relationId: { type: "integer", format: "int32" },
            },
          },
        },
      },
    },
  },
  product: {
    create: {
      required: ["code", "description", "vat", "ledgerId"],
      properties: {
        code: { maxLength: 20, type: "string" },
        description: { maxLength: 35000, type: "string" },
        unitId: { type: "integer", format: "int32" },
        active: { type: "boolean" },
        groupId: { type: "integer", format: "int32" },
        purchasePriceExcl: { type: "number" },
        priceExcl: { type: "number" },
        priceIncl: { type: "number" },
        vat: { type: "string" },
        ledgerId: { type: "integer", format: "int32" },
        costCenterId: { type: "integer", format: "int32" },
        inStockManagement: { type: "boolean" },
      },
    },
    update: {
      properties: {
        code: { type: "string" },
        description: { type: "string" },
        unitId: { type: "integer", format: "int32" },
        active: { type: "boolean" },
        groupId: { type: "integer", format: "int32" },
        purchasePriceExcl: { type: "number" },
        priceExcl: { type: "number" },
        priceIncl: { type: "number" },
        vat: { type: "string" },
        ledgerId: { type: "integer", format: "int32" },
        costCenterId: { type: "integer", format: "int32" },
        inStockManagement: { type: "boolean" },
        updateSubscriptions: { enum: ["0", "1", "2"], type: "string" },
      },
    },
  },
  relation: {
    update: {
      required: ["name"],
      properties: {
        type: { maxLength: 1, enum: ["B", "P"], type: "string" },
        code: { maxLength: 30, type: "string" },
        name: { maxLength: 100, type: "string" },
        salutation: { maxLength: 50, type: "string" },
        contact: { maxLength: 50, type: "string" },
        gender: { maxLength: 1, enum: ["m", "v", "a"], type: "string" },
        address: { maxLength: 150, type: "string" },
        postalCode: { maxLength: 50, type: "string" },
        city: { maxLength: 50, type: "string" },
        country: { maxLength: 50, type: "string" },
        address2: { maxLength: 150, type: "string" },
        postalCode2: { maxLength: 50, type: "string" },
        city2: { maxLength: 50, type: "string" },
        country2: { maxLength: 50, type: "string" },
        phoneNumber: { maxLength: 50, type: "string" },
        mobilePhoneNumber: { maxLength: 50, type: "string" },
        faxNumber: { maxLength: 50, type: "string" },
        emailAddress: { maxLength: 150, type: "string" },
        emailAddressInvoice: { maxLength: 150, type: "string" },
        emailAddressReminder: { maxLength: 150, type: "string" },
        website: { maxLength: 50, type: "string" },
        note: { maxLength: 40000, type: "string" },
        vatNumber: { maxLength: 50, type: "string" },
        inactive: { type: ["null", "boolean"] },
        termOfPayment: { type: ["null", "integer"], format: "int32" },
        companyRegistrationNumber: { maxLength: 50, type: "string" },
        iban: { maxLength: 50, type: "string" },
        bic: { maxLength: 20, type: "string" },
        freeText1: { maxLength: 100, type: "string" },
        freeText2: { maxLength: 100, type: "string" },
        freeText3: { maxLength: 100, type: "string" },
        freeText4: { maxLength: 100, type: "string" },
        freeText5: { maxLength: 100, type: "string" },
        freeText6: { maxLength: 100, type: "string" },
        freeText7: { maxLength: 100, type: "string" },
        freeText8: { maxLength: 100, type: "string" },
        freeText9: { maxLength: 100, type: "string" },
        freeText10: { maxLength: 100, type: "string" },
        doNotReceiveNewsletters: { type: ["null", "boolean"] },
        ledgerId: { type: ["null", "integer"], format: "int32" },
        mandate: { type: "boolean" },
        mandateType: { maxLength: 1, enum: ["E", "D"], type: "string" },
        mandateId: { maxLength: 35, type: "string" },
        mandateSignedDate: { type: ["null", "string"], format: "date" },
      },
    },
    create: {
      required: ["name"],
      properties: {
        type: { maxLength: 1, enum: ["B", "P"], type: "string" },
        code: { maxLength: 30, type: "string" },
        name: { maxLength: 100, type: "string" },
        salutation: { maxLength: 50, type: "string" },
        contact: { maxLength: 50, type: "string" },
        gender: { maxLength: 1, enum: ["m", "v", "a"], type: "string" },
        address: { maxLength: 150, type: "string" },
        postalCode: { maxLength: 50, type: "string" },
        city: { maxLength: 50, type: "string" },
        country: { maxLength: 50, type: "string" },
        address2: { maxLength: 150, type: "string" },
        postalCode2: { maxLength: 50, type: "string" },
        city2: { maxLength: 50, type: "string" },
        country2: { maxLength: 50, type: "string" },
        phoneNumber: { maxLength: 50, type: "string" },
        mobilePhoneNumber: { maxLength: 50, type: "string" },
        faxNumber: { maxLength: 50, type: "string" },
        emailAddress: { maxLength: 150, type: "string" },
        emailAddressInvoice: { maxLength: 150, type: "string" },
        emailAddressReminder: { maxLength: 150, type: "string" },
        website: { maxLength: 50, type: "string" },
        note: { maxLength: 40000, type: "string" },
        vatNumber: { maxLength: 50, type: "string" },
        inactive: { type: ["null", "boolean"] },
        termOfPayment: { type: ["null", "integer"], format: "int32" },
        companyRegistrationNumber: { maxLength: 50, type: "string" },
        iban: { maxLength: 50, type: "string" },
        bic: { maxLength: 20, type: "string" },
        freeText1: { maxLength: 100, type: "string" },
        freeText2: { maxLength: 100, type: "string" },
        freeText3: { maxLength: 100, type: "string" },
        freeText4: { maxLength: 100, type: "string" },
        freeText5: { maxLength: 100, type: "string" },
        freeText6: { maxLength: 100, type: "string" },
        freeText7: { maxLength: 100, type: "string" },
        freeText8: { maxLength: 100, type: "string" },
        freeText9: { maxLength: 100, type: "string" },
        freeText10: { maxLength: 100, type: "string" },
        doNotReceiveNewsletters: { type: ["null", "boolean"] },
        ledgerId: { type: ["null", "integer"], format: "int32" },
        mandate: { type: "boolean" },
        mandateType: { maxLength: 1, enum: ["E", "D"], type: "string" },
        mandateId: { maxLength: 35, type: "string" },
        mandateSignedDate: { type: ["null", "string"], format: "date" },
      },
    },
  },
} as const;
