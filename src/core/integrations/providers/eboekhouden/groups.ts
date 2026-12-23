import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionGroup } from "@shared/integrations";

/** The approved groups of e-Boekhouden's actions, in the order Settings and the crew's list show them. */
export const eboekhoudenGroups = {
  administration: () => ({
    id: "read_administration",
    label: m.integrationsEboekhoudenGroupAdministration(),
  }),
  bookings: () => ({ id: "read_bookings", label: m.integrationsEboekhoudenGroupBookings() }),
  invoices: () => ({ id: "read_invoices", label: m.integrationsEboekhoudenGroupInvoices() }),
  relations: () => ({ id: "read_relations", label: m.integrationsEboekhoudenGroupRelations() }),
  book: () => ({ id: "book", label: m.integrationsEboekhoudenGroupBook() }),
  makeInvoices: () => ({
    id: "make_invoices",
    label: m.integrationsEboekhoudenGroupMakeInvoices(),
  }),
  records: () => ({ id: "change_records", label: m.integrationsEboekhoudenGroupRecords() }),
  remove: () => ({ id: "delete", label: m.integrationsEboekhoudenGroupDelete() }),
} satisfies Record<string, () => IntegrationActionGroup>;
