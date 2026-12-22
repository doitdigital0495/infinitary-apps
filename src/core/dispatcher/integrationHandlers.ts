import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";
import { SIGN_IN_RETURN_WORDS, type SignInReturns } from "../signInReturns";

type IntegrationHandlers = {
  [C in Extract<CoreInvokeChannel, `inf:integrations:${string}`>]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/** The core dispatcher validates requests and authority before these calls. */
export function integrationHandlers(
  services: Pick<CoreServices, "integrations" | "integrationInbox" | "onepassword">,
  signInReturns: SignInReturns | undefined,
  say: (text: string) => void,
): IntegrationHandlers {
  return {
    // Integrations (docs/integrations.md): Settings and app_change alike.
    "inf:integrations:list": () => services.integrations.view(),
    "inf:integrations:add": (server, how) =>
      services.integrations.add("mcp", server, how?.signIn === true, how?.attempt, how?.app),
    "inf:integrations:sign-in-again": (id) => services.integrations.signInAgain(id),
    "inf:integrations:sign-in-page": (only) => services.integrations.openSignInPage(only?.attempt),
    "inf:integrations:sign-in": async (kind, consent) => {
      const signedIn = await services.integrations.signIn(kind, consent);
      // Adding the inbox turns its rule on with it (docs/integrations.md, "The inbox").
      if (kind === "inbox") services.integrationInbox.added(say);
      return signedIn;
    },
    // What a browser on the computer the person is at brought back to a
    // sign-in waiting here (docs/view.md, "A sign-in that returns to the
    // first mate's computer").
    "inf:integrations:sign-in-return": ({ id, address }) => {
      if (!signInReturns) throw new Error(SIGN_IN_RETURN_WORDS.gone);
      return signInReturns.deliver(id, address);
    },
    "inf:integrations:sign-in-cancel": (only) => {
      services.integrations.cancelSignIn(only?.attempt);
      return services.integrations.view();
    },
    "inf:integrations:inbox-link": () => {
      services.integrationInbox.link();
      return services.integrations.changed();
    },
    "inf:integrations:configure": (id, patch) =>
      "runs" in patch
        ? services.integrations.editRuns(id, patch.runs, patch.expected)
        : services.integrations.configure(id, patch),
    "inf:integrations:rule": (id, action, allowed, expected) =>
      services.integrations.setRule(id, action, allowed, expected),
    "inf:integrations:rules": (id, choice) => services.integrations.setRules(id, choice),
    "inf:integrations:places": () => services.integrations.places(),
    "inf:integrations:forget-place": (id, action, scope) =>
      services.integrations.forgetPlace(id, action, scope),
    "inf:integrations:remove": (id) => services.integrations.remove(id),
    "inf:integrations:check": (id) => services.integrations.check(id),
    "inf:integrations:secret": (id, slot, value) =>
      services.integrations.setSecret(id, slot, value),
    "inf:integrations:client": (kind, file) => services.integrations.keepClient(kind, file),
    "inf:integrations:bank:prepare": () => services.integrations.bank.prepare(),
    "inf:integrations:bank:app": (input) => services.integrations.bank.saveApp(input),
    "inf:integrations:bank:aspsps": (country) => services.integrations.bank.aspsps(country),
    "inf:integrations:bank:link-start": (input) => services.integrations.bank.linkStart(input),
    "inf:integrations:bank:link-finish": (input) => services.integrations.bank.linkFinish(input),
    "inf:integrations:bank:link-cancel": (input) => services.integrations.bank.linkCancel(input),
    "inf:integrations:clickup:connect": async ({ token }) => {
      const secret = Buffer.from(token, "utf8");
      try {
        return await services.integrations.clickup.connect(secret);
      } finally {
        secret.fill(0);
      }
    },
    "inf:integrations:eboekhouden:connect": (input) =>
      services.integrations.eboekhouden.connect(input),
    "inf:integrations:onepassword:connect": async (input) => {
      if ("desktopAccount" in input) {
        await services.onepassword.connectDesktop(input.desktopAccount);
        return services.integrations.changed();
      }
      const token = Buffer.from(input.token, "utf8");
      try {
        if (input.replace) await services.onepassword.replaceToken(token);
        else await services.onepassword.connect(token);
      } finally {
        token.fill(0);
      }
      return services.integrations.changed();
    },
    "inf:integrations:onepassword:desktop": async () => services.onepassword.desktopSupport(),
    "inf:integrations:onepassword:vaults": () => services.onepassword.listVaults(),
    "inf:integrations:onepassword:items": ({ vaultId }) => services.onepassword.listItems(vaultId),
    "inf:integrations:onepassword:fields": ({ vaultId, itemId }) =>
      services.onepassword.getItemFields(vaultId, itemId),
    "inf:integrations:onepassword:resolve": ({ reference }) =>
      services.onepassword.resolveReference(reference),
  };
}
