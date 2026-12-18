import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Verifies the read-only Bank accounts UI in Settings -> Integrations (INA-105):
 * - + Bank chip opens Enable Banking app setup (certificate + redirect URL + app ID)
 * - Dutch bank picker (/aspsps) -> paste callback address -> linked Rabobank & Knab rows
 * - 7-day consent-ending notice and needs_reauth with Sign in again
 * - Data section lists bank data beside Google content
 */

const RABOBANK_ROW: IntegrationView = {
  id: "bank-rabobank",
  kind: "bank",
  name: "Rabobank",
  account: "personal · 2 accounts",
  health: "ok",
  paused: false,
  signIn: true,
  bank: {
    bank: "Rabobank",
    country: "NL",
    psuType: "personal",
    validUntil: Date.UTC(2027, 5, 1, 0, 0, 0),
  },
  actions: [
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
  ],
};

const KNAB_ENDING_ROW: IntegrationView = {
  id: "bank-knab",
  kind: "bank",
  name: "Knab",
  account: "business · 1 account",
  health: "ok",
  paused: false,
  signIn: true,
  bank: {
    bank: "Knab",
    country: "NL",
    psuType: "business",
    validUntil: Date.UTC(2026, 11, 22, 0, 0, 0),
    renewingSoon: true,
  },
  actions: [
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
  ],
};

test("Settings -> Integrations links a read-only bank through setup, picker, and pasted callback", async () => {
  await openSize();
  const base = freshHome();
  const bridge = fakeBridge(base);

  let currentView: IntegrationsView = {
    integrations: [],
    addable: [
      { kind: "google", name: "Google", client: { kept: false } },
      { kind: "bank", name: "Bank", client: { kept: false } },
      { kind: "mcp", name: "MCP server" },
    ],
  };

  bridge.answer("inf:integrations:list", () => currentView);
  bridge.answer("inf:retention:scope", {
    knowledge: false,
    kept: [
      { label: "google-data", days: 30, what: "Google content" },
      { label: "bank-data", days: 30, what: "bank data" },
    ],
  });
  bridge.answer("inf:integrations:bank:prepare", {
    certificate: "-----BEGIN CERTIFICATE-----\nTESTCERT\n-----END CERTIFICATE-----\n",
    redirectUrl: "https://enablebanking-callback.invalid/callback",
  });
  bridge.answer("inf:integrations:bank:app", () => {
    currentView = {
      ...currentView,
      addable: currentView.addable.map((a) =>
        a.kind === "bank" ? { ...a, client: { kept: true } } : a,
      ),
    };
    return currentView;
  });
  bridge.answer("inf:integrations:bank:aspsps", {
    banks: [
      {
        name: "Knab",
        country: "NL",
        bic: "KNABNL2H",
        psuTypes: ["personal", "business"],
        maxConsentValidity: 15552000,
      },
      {
        name: "Rabobank",
        country: "NL",
        bic: "RABONL2U",
        psuTypes: ["personal", "business"],
        maxConsentValidity: 15552000,
      },
    ],
  });
  const openedUrls: string[] = [];
  bridge.answer("inf:app:open-external", (url) => {
    openedUrls.push(url);
    return { ok: true };
  });
  let linkCount = 0;
  const linkStarts: Array<{ bank: string; country: string; psuType: string }> = [];
  bridge.answer("inf:integrations:bank:link-start", (input) => {
    linkCount += 1;
    const req = input as { bank: string; country: string; psuType: string };
    linkStarts.push(req);
    return {
      linkId: `link-${linkCount}`,
      url: `https://bank.example/authorize?bank=${encodeURIComponent(req.bank)}&state=st-${linkCount}`,
      redirectUrl: "https://enablebanking-callback.invalid/callback",
    };
  });
  bridge.answer("inf:integrations:bank:link-finish", (input) => {
    const linkId = (input as { linkId: string }).linkId;
    if (linkId === "link-1") {
      currentView = {
        ...currentView,
        integrations: [RABOBANK_ROW],
      };
      return { id: RABOBANK_ROW.id, view: currentView };
    }
    currentView = {
      ...currentView,
      integrations: [RABOBANK_ROW, KNAB_ENDING_ROW],
    };
    return { id: KNAB_ENDING_ROW.id, view: currentView };
  });

  await openWindow(bridge);
  useShellStore.setState({ view: "settings", settingsSection: "integrations" });

  // + Bank chip and Data section listing bank data
  const bankChip = page.getByRole("button", { name: "Bank" });
  await expect.element(bankChip).toBeVisible();
  await expect.element(page.getByText("Delete Google content and bank data")).toBeVisible();

  // Step 1: Click + Bank -> prepares key in Secrets, shows redirect URL + cert copy + App ID input
  await userEvent.click(bankChip);
  await expect
    .element(page.getByText("https://enablebanking-callback.invalid/callback"))
    .toBeVisible();
  await userEvent.fill(page.getByLabelText("Application ID"), "eb-app-123");
  await userEvent.click(page.getByRole("button", { name: "Save and continue" }));

  // Step 2: Dutch bank picker -> filter and select Rabobank -> Continue to bank
  await expect.element(page.getByLabelText("Filter banks")).toBeVisible();
  await userEvent.fill(page.getByLabelText("Filter banks"), "Rabo");
  await expect.element(page.getByLabelText("Bank", { exact: true })).toHaveValue("Rabobank");
  await userEvent.click(page.getByRole("button", { name: "Continue to bank" }));

  // Step 3: Paste returned address -> Finish linking Rabobank
  await expect.element(page.getByLabelText("Returned address")).toBeVisible();
  expect(openedUrls).toEqual(["https://bank.example/authorize?bank=Rabobank&state=st-1"]);
  await userEvent.fill(
    page.getByLabelText("Returned address"),
    "https://enablebanking-callback.invalid/callback?code=c1&state=st-1",
  );
  await userEvent.click(page.getByRole("button", { name: "Finish linking" }));
  await expect.element(page.getByText("Rabobank", { exact: true })).toBeVisible();

  // Step 4: Click + Bank again (app already set up -> skips straight to picker) -> link Knab (Business)
  await userEvent.click(page.getByRole("button", { name: "Bank", exact: true }));
  await expect.element(page.getByLabelText("Filter banks")).toBeVisible();
  await userEvent.fill(page.getByLabelText("Filter banks"), "Knab");
  await expect.element(page.getByLabelText("Bank", { exact: true })).toHaveValue("Knab");
  await userEvent.selectOptions(page.getByLabelText("Account type"), "business");
  await userEvent.click(page.getByRole("button", { name: "Continue to bank" }));
  await expect.element(page.getByLabelText("Returned address")).toBeVisible();
  expect(linkStarts).toEqual([
    { bank: "Rabobank", country: "NL", psuType: "personal" },
    { bank: "Knab", country: "NL", psuType: "business" },
  ]);
  expect(openedUrls).toEqual([
    "https://bank.example/authorize?bank=Rabobank&state=st-1",
    "https://bank.example/authorize?bank=Knab&state=st-2",
  ]);
  await userEvent.fill(
    page.getByLabelText("Returned address"),
    "https://enablebanking-callback.invalid/callback?code=c2&state=st-2",
  );
  await userEvent.click(page.getByRole("button", { name: "Finish linking" }));

  // Linked rows render: Rabobank healthy, Knab showing 7-day consent-ending notice + Sign in again
  await expect.element(page.getByText("Rabobank", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Knab", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
});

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
    actions: RABOBANK_ROW.actions,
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
