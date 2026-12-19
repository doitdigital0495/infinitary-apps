import type { IntegrationsView } from "@shared/integrations";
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
 * - Filtering the Dutch bank list finds Revolut and PayPal.
 */

test("Bank setup copy names Revolut and PayPal and private-window guidance for a second PayPal account", async () => {
  await openSize();
  const base = freshHome();
  const bridge = fakeBridge(base);

  const currentView: IntegrationsView = {
    integrations: [],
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

  await openWindow(bridge);
  useShellStore.setState({ view: "settings", settingsSection: "integrations" });

  await userEvent.click(page.getByRole("button", { name: "Bank", exact: true }));
  await expect.element(page.getByText(/Revolut and PayPal.*private browser window/i)).toBeVisible();

  await userEvent.fill(page.getByLabelText("Filter banks"), "Revolut");
  await expect.element(page.getByLabelText("Bank", { exact: true })).toHaveValue("Revolut");

  await userEvent.fill(page.getByLabelText("Filter banks"), "PayPal");
  await expect.element(page.getByLabelText("Bank", { exact: true })).toHaveValue("PayPal");
});
