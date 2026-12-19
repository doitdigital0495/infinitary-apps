import type {
  IntegrationSettingsPatch,
  IntegrationsView,
  IntegrationView,
} from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// INA-287: someone with two PayPal sign-ins gives each bank row in
// Settings -> Integrations a name of their own. The rows are the three a
// person with a personal and a business PayPal account and a Rabobank account
// sees, with the numbered name the core gives a second sign-in at one bank.

function bankRow(id: string, name: string, psuType: "personal" | "business"): IntegrationView {
  const bank = name.replace(/ \d+$/, "");
  return {
    id,
    kind: "bank",
    name,
    account: `${psuType} · 1 account`,
    health: "ok",
    paused: false,
    signIn: true,
    bank: { bank, country: "NL", psuType, validUntil: Date.UTC(2027, 5, 1, 0, 0, 0) },
    actions: [
      {
        name: "accounts",
        label: "List linked bank accounts",
        effect: "reads",
        enabled: true,
        rule: "ask",
      },
      {
        name: "balances",
        label: "Read bank balances",
        effect: "reads",
        enabled: true,
        rule: "ask",
      },
      {
        name: "transactions",
        label: "Read bank transactions",
        effect: "reads",
        enabled: true,
        rule: "ask",
      },
    ],
  };
}

const DEFAULT_NAMES: Record<string, string> = {
  "bank-paypal": "PayPal",
  "bank-paypal-2": "PayPal 2",
  "bank-rabobank": "Rabobank",
};

/** The window over a core that renames as the service does: a taken name is refused, `null` goes back to the default. */
async function openBankRows() {
  await openSize();
  const bridge = fakeBridge(freshHome());
  let view: IntegrationsView = {
    integrations: [
      bankRow("bank-paypal", "PayPal", "personal"),
      bankRow("bank-paypal-2", "PayPal 2", "business"),
      bankRow("bank-rabobank", "Rabobank", "personal"),
    ],
    addable: [{ kind: "bank", name: "Bank", client: { kept: true } }],
  };
  bridge.answer("inf:integrations:list", () => view);
  bridge.answer("inf:retention:scope", { knowledge: false, kept: [] });
  bridge.answer("inf:integrations:configure", (id, patch) => {
    if (!("name" in patch)) throw new Error("A bank row's Rename sends only a name");
    const name = patch.name === null ? DEFAULT_NAMES[id] : patch.name;
    const holder = view.integrations.find((row) => row.id !== id && row.name === name);
    if (holder)
      throw new Error(`An integration is already named ${holder.name}. Choose another name.`);
    view = {
      ...view,
      integrations: view.integrations.map((row) =>
        row.id === id && name !== undefined ? { ...row, name } : row,
      ),
    };
    return view;
  });
  await openWindow(bridge);
  useShellStore.setState({ view: "settings", settingsSection: "integrations" });
  const connections = page.getByRole("region", { name: "Connections" });
  await expect.element(connections.getByText("PayPal 2", { exact: true })).toBeVisible();
  return { bridge, connections };
}

/** Opens a row's menu from its button by keys and picks Rename, the item under Paused. */
async function renameByKeys(menuButton: HTMLElement) {
  // A menu picked from a moment ago still fades out, and one reopened during
  // its fade keeps focus on its button, so this waits as a person's pace would.
  await expect.poll(() => document.querySelector('[role="menu"]')).toBeNull();
  menuButton.focus();
  await userEvent.keyboard("{Enter}");
  const focused = () => document.activeElement?.getAttribute("data-menu-item");
  await expect.poll(focused).toBe("pause");
  await userEvent.keyboard("{ArrowDown}");
  expect(focused()).toBe("rename");
  await userEvent.keyboard("{Enter}");
}

test("a bank row's Rename gives the second PayPal a name of its own by keys, keeps a refused name with the core's words, and goes back to the given name when emptied", async () => {
  const { bridge, connections } = await openBankRows();
  const menuButton = connections.getByRole("button", { name: "PayPal 2 actions" });
  await renameByKeys(menuButton.element() as HTMLElement);

  const field = page.getByRole("form", { name: "Rename PayPal 2" }).getByLabelText("Name");
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveValue("PayPal 2");

  // Escape closes the form alone: nothing is sent and focus is back on the menu button.
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("form", { name: "Rename PayPal 2" })).not.toBeInTheDocument();
  await expect.element(menuButton).toHaveFocus();
  expect(bridge.requests("inf:integrations:configure")).toEqual([]);

  await renameByKeys(menuButton.element() as HTMLElement);
  await expect.element(field).toHaveFocus();
  // The field opens with the whole name selected, so typing replaces it.
  await userEvent.keyboard("PayPal business{Enter}");

  await expect.element(connections.getByText("PayPal business", { exact: true })).toBeVisible();
  expect(bridge.requests("inf:integrations:configure")).toEqual([
    ["bank-paypal-2", { name: "PayPal business" }],
  ]);
  await expect.element(connections.getByText("PayPal 2", { exact: true })).not.toBeInTheDocument();
  await expect.element(connections.getByText("PayPal", { exact: true })).toBeVisible();
  const renamedButton = connections.getByRole("button", { name: "PayPal business actions" });
  await expect.element(renamedButton).toHaveFocus();

  // A name another row holds is refused: the core's words stay under the field with what was typed.
  await userEvent.click(renamedButton);
  await userEvent.click(page.getByRole("menuitem", { name: "Rename" }));
  const form = page.getByRole("form", { name: "Rename PayPal business" });
  await userEvent.fill(form.getByLabelText("Name"), "Rabobank");
  await userEvent.click(form.getByRole("button", { name: "Save" }));
  await expect
    .element(form.getByRole("status"))
    .toHaveTextContent("An integration is already named Rabobank. Choose another name.");
  await expect.element(form.getByLabelText("Name")).toHaveValue("Rabobank");
  await expect.element(connections.getByText("PayPal business", { exact: true })).toBeVisible();

  // An empty name sends null, which the core turns back into the numbered name it gave.
  await userEvent.clear(form.getByLabelText("Name"));
  await userEvent.click(form.getByRole("button", { name: "Save" }));
  await expect.element(connections.getByText("PayPal 2", { exact: true })).toBeVisible();
  await expect.element(form).not.toBeInTheDocument();

  expect(bridge.requests("inf:integrations:configure")).toEqual([
    ["bank-paypal-2", { name: "PayPal business" }],
    ["bank-paypal-2", { name: "Rabobank" }],
    ["bank-paypal-2", { name: null }],
  ]);
});
