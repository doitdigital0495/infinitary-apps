import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionGroup } from "@shared/integrations";

/**
 * The groups Google's actions sit in (docs/integrations.md, "Groups"), in
 * the order Settings and the crew's list draw them: Gmail's reads apart
 * from its changes and sends, then one group for each other service. A
 * label is a getter because the action lists are module constants, read
 * before the person's language is known and again after it changes.
 */
export const GOOGLE_GROUPS = {
  gmailRead: {
    id: "gmail_read",
    get label() {
      return m.integrationsGoogleGroupGmailRead();
    },
  },
  gmailChange: {
    id: "gmail_change",
    get label() {
      return m.integrationsGoogleGroupGmailChange();
    },
  },
  calendar: {
    id: "calendar",
    get label() {
      return m.integrationsGoogleGroupCalendar();
    },
  },
  drive: {
    id: "drive",
    get label() {
      return m.integrationsGoogleGroupDrive();
    },
  },
  docs: {
    id: "docs",
    get label() {
      return m.integrationsGoogleGroupDocs();
    },
  },
  sheets: {
    id: "sheets",
    get label() {
      return m.integrationsGoogleGroupSheets();
    },
  },
} as const satisfies Record<string, IntegrationActionGroup>;
