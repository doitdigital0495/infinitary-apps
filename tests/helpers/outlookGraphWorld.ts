import {
  OUTLOOK_AREAS,
  type OutlookAccess,
  type OutlookArea,
  outlookScopesFor,
} from "@shared/outlook";
import { executeOutlookGraph } from "../../src/core/integrations/providers/mcp/outlookGraph";
import { signInToOutlook } from "../../src/core/integrations/providers/mcp/outlookSignIn";
import { startOutlookStandIn } from "./outlookStandIn";

/** The shared mailbox the stand-in's person has Full Access to. */
export const SHARED_MAILBOX = "team@contoso.example";

/** What a sign-in for these ticked areas may reach, as the bridge records it. */
export function outlookAccessFor(
  areas: readonly OutlookArea[],
  mailboxType: "work" | "personal" = "work",
  mailboxes: string[] = [],
): OutlookAccess {
  return {
    account: "alex@contoso.example",
    mailboxType,
    scopes: outlookScopesFor(areas, mailboxType).map((scope) => scope.toLowerCase()),
    areas: [...areas],
    mailboxes,
  };
}

/**
 * One signed-in stand-in Microsoft and `run`, which calls an action the way
 * the host does for the connector's child. The caller closes `standIn`.
 */
export async function outlookGraphWorld(
  access: OutlookAccess = outlookAccessFor(OUTLOOK_AREAS, "work", [SHARED_MAILBOX]),
) {
  const standIn = await startOutlookStandIn();
  const issued = await signInToOutlook({
    name: "Outlook",
    config:
      access.mailboxType === "work"
        ? {
            mailboxType: "work",
            tenantId: standIn.workTenantId,
            areas: [...OUTLOOK_AREAS],
            mailboxes: [...access.mailboxes],
          }
        : {
            mailboxType: "personal",
            tenantId: "consumers",
            areas: [...OUTLOOK_AREAS],
            mailboxes: [],
          },
    clientId: standIn.clientId,
    authBaseUrl: standIn.origin,
    signal: AbortSignal.timeout(10_000),
    now: Date.now,
    open: async (url) => {
      await standIn.completeAuthorize(url);
    },
  });
  const run = async (op: string, input: unknown) =>
    JSON.parse(
      await executeOutlookGraph(op, input, issued.accessToken, {
        graphBaseUrl: standIn.origin,
        access,
      }),
    ) as Record<string, unknown>;
  return { standIn, run };
}
