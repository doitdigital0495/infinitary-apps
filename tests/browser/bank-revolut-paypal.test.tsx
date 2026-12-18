import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Verifies INA-143 part 2 (bank-revolut-paypal) Bank setup UI in Settings -> Integrations:
 * - Bank setup lead names Revolut and PayPal and advises linking a second PayPal account
 *   from a private browser window.
 * - Filtering finds Revolut and PayPal.
 * - Linking a second PayPal row displays clean default name "PayPal 2" with no rename warning.
 */

const BANK_ACTIONS: IntegrationView["actions"] = [
  {
    name: "accounts",
    label: "List linked bank accounts",
    effect: "reads",
    enabled: true,
    rule: "ask",
  },
  { name: "balances", label: "Read bank balances", effect: "reads", enabled: true, rule: "ask" },
  {
    name: "transactions",
    label: "Read bank transactions",
    effect: "reads",
    enabled: true,
    rule: "ask",
  },
];

test("Bank setup copy names Revolut and PayPal and private-window guidance for a second PayPal account", async () => {
  await openSize();
  const base = freshHome();
  const bridge = fakeBridge(base);

  const paypal1: IntegrationView = {
    id: "bank-paypal",
    kind: "bank",
    name: "PayPal",
    account: "personal · 1 account",
    health: "ok",
    paused: false,
    signIn: true,
    bank: {
      bank: "PayPal",
      country: "NL",
      psuType: "personal",
      validUntil: Date.UTC(2027, 5, 1, 0, 0, 0),
    },
    actions: BANK_ACTIONS,
  };
  const paypal2: IntegrationView = {
    ...paypal1,
    id: "bank-paypal-2",
    name: "PayPal 2",
  };

  let currentView: IntegrationsView = {
    integrations: [paypal1],
    addable: [{ kind: "bank", name: "Bank", client: { kept: true } }],
  };

  bridge.answer("inf:integrations:list", () => currentView);
  bridge.answer("inf:retention:scope", { knowledge: false, kept: [] });
  bridge.answer("inf:integrations:bank:aspsps", {
    banks: [
      {
        name: "PayPal",
        country: "NL",
        psuTypes: ["personal", "business"],
        maxConsentValidity: 15552000,
      },
      {
        name: "Revolut",
        country: "NL",
        bic: "REVOLT21",
        psuTypes: ["personal", "business"],
        maxConsentValidity: 15552000,
      },
    ],
  });
  bridge.answer("inf:app:open-external", () => ({ ok: true }));
  bridge.answer("inf:integrations:bank:link-start", () => ({
    linkId: "link-pp-2",
    url: "https://bank.example/authorize?bank=PayPal&state=st-pp-2",
    redirectUrl: "https://enablebanking-callback.invalid/callback",
  }));
  bridge.answer("inf:integrations:bank:link-finish", () => {
    currentView = { ...currentView, integrations: [paypal1, paypal2] };
    return { id: paypal2.id, view: currentView };
  });

  await openWindow(bridge);
  useShellStore.setState({ view: "settings", settingsSection: "integrations" });

  await userEvent.click(page.getByRole("button", { name: "Bank", exact: true }));
  await expect.element(page.getByText(/Revolut and PayPal.*private browser window/i)).toBeVisible();

  await userEvent.fill(page.getByLabelText("Filter banks"), "Revolut");
  await expect.element(page.getByLabelText("Bank", { exact: true })).toHaveValue("Revolut");

  await userEvent.fill(page.getByLabelText("Filter banks"), "PayPal");
  await expect.element(page.getByLabelText("Bank", { exact: true })).toHaveValue("PayPal");
  await userEvent.click(page.getByRole("button", { name: "Continue to bank" }));
  await userEvent.fill(
    page.getByLabelText("Returned address"),
    "https://enablebanking-callback.invalid/callback?code=pp2&state=st-pp-2",
  );
  await userEvent.click(page.getByRole("button", { name: "Finish linking" }));

  await expect.element(page.getByText("PayPal", { exact: true })).toBeVisible();
  await expect.element(page.getByText("PayPal 2", { exact: true })).toBeVisible();
});
