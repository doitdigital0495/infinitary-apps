import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { outlookRunsFor } from "@shared/outlook";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/** An existing Outlook row changes its ticked areas and shared mailboxes from its menu (docs/integrations.md, "Outlook"). */

const WORK_TENANT = "11111111-2222-3333-4444-555555555555";
const REVISION = "a".repeat(64);

const OUTLOOK_ROW: IntegrationView = {
  id: "mcp-outlook",
  kind: "mcp",
  name: "Outlook",
  account: "alex@contoso.example",
  runs: outlookRunsFor({ mailboxType: "work", tenantId: WORK_TENANT }),
  runsAt: { kind: "program" },
  signIn: true,
  health: "ok",
  paused: false,
  actions: [],
};

test("an Outlook row changes its ticked areas and shared mailboxes in place of a command line", async () => {
  await openSize();
  const bridge = fakeBridge(freshHome());
  const row: IntegrationView = {
    ...OUTLOOK_ROW,
    runs: outlookRunsFor({ mailboxType: "work", tenantId: WORK_TENANT, areas: ["calendar"] }),
    runsRevision: REVISION,
  };
  const view: IntegrationsView = { integrations: [row], addable: [] };
  bridge.answer("inf:integrations:list", () => view);
  bridge.answer("inf:integrations:configure", () => view);

  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  await userEvent.click(page.getByRole("button", { name: "Outlook actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Change what Outlook can reach" }));

  const form = page.getByRole("form", { name: "Change what Outlook can reach" });
  await expect.element(form).toBeVisible();
  expect(form.element().querySelector('input[type="text"][readonly]')).toBeNull();
  const ticked = () =>
    Array.from(
      form.element().querySelectorAll<HTMLInputElement>("[data-integration-outlook-area]"),
    ).map((box) => [box.dataset.integrationOutlookArea, box.checked]);
  expect(ticked()).toEqual([
    ["shared", false],
    ["people", false],
    ["calendar", true],
    ["settings", false],
  ]);
  // A keyboard user who opened the editor from the row menu lands on its first tick.
  expect(document.activeElement).toBe(
    form.element().querySelector("[data-integration-outlook-area]"),
  );
  const save = form.getByRole("button", { name: "Save", exact: true });
  await expect.element(save).toBeDisabled();

  await userEvent.click(form.getByLabelText(/^Shared mailboxes:/));
  // Shared ticked with no address: Save waits and the field says why.
  await expect.element(save).toBeDisabled();
  await expect
    .element(form.getByText("Add at least one address, or untick Shared mailboxes."))
    .toBeVisible();
  await userEvent.type(form.getByLabelText("Shared mailbox addresses"), "Team@Contoso.com");
  await expect.element(save).toBeEnabled();
  await userEvent.click(save);

  await expect.poll(() => bridge.requests("inf:integrations:configure").length).toBe(1);
  const [id, patch] = bridge.requests("inf:integrations:configure")[0] as [
    string,
    { runs: string; expected: string },
  ];
  expect(id).toBe("mcp-outlook");
  expect(patch).toEqual({
    runs: `infinitary-outlook-mcp --tenant ${WORK_TENANT} --areas shared,calendar --mailboxes team@contoso.com`,
    expected: REVISION,
  });
});
