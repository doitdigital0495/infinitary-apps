import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import {
  OUTLOOK_ENTRA_REGISTER_PAGE,
  OUTLOOK_WORK_REVOKE_PAGE,
  outlookRunsFor,
} from "@shared/outlook";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Settings -> Integrations Outlook read-and-draft guided setup, keyboard
 * reachability, GroupedPills mailbox selector, connected row display, and
 * post-remove Microsoft consent revocation notice.
 */

const WORK_TENANT = "11111111-2222-3333-4444-555555555555";
const CLIENT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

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
  actions: [
    { name: "list_mail", label: "List Outlook mail", effect: "reads", enabled: true, rule: "ask" },
    {
      name: "read_mail",
      label: "Read an Outlook message",
      effect: "reads",
      enabled: true,
      rule: "ask",
    },
    {
      name: "create_draft",
      label: "Save an Outlook draft",
      effect: "changes",
      enabled: true,
      rule: "ask",
    },
  ],
};

test("Outlook setup validates single tenant and client ID, submits without client secret, and shows Microsoft revocation guidance after remove", async () => {
  await openSize();
  const bridge = fakeBridge(freshHome());
  let view: IntegrationsView = {
    integrations: [],
    addable: [{ kind: "mcp", name: "MCP server" }],
  };
  bridge.answer("inf:integrations:list", () => view);
  bridge.answer("inf:integrations:add", () => {
    view = { ...view, integrations: [OUTLOOK_ROW] };
    bridge.push("inf:integrations", view);
    return { id: OUTLOOK_ROW.id, view };
  });
  bridge.answer("inf:integrations:remove", () => {
    view = { ...view, integrations: [] };
    bridge.push("inf:integrations", view);
    return view;
  });
  bridge.answer("inf:app:open-external", () => ({ ok: true }));

  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));

  const chip = page.getByRole("button", { name: "Add Outlook", exact: true });
  await expect.element(chip).toBeVisible();
  await userEvent.click(chip);

  const form = page.getByRole("form", { name: /Connect Outlook/i });
  await expect.element(form).toBeVisible();

  // Escape closes the Outlook setup form and returns keyboard focus to the Outlook chip.
  await userEvent.keyboard("{Escape}");
  await expect.element(form).not.toBeInTheDocument();
  expect(document.activeElement).toBe(chip.element());

  // Reopen via keyboard Enter on the focused Outlook chip.
  await userEvent.keyboard("{Enter}");
  await expect.element(form).toBeVisible();

  // Work/school is default in GroupedPills; no client secret input exists; setup text uses plain sign-in vocabulary.
  expect(document.querySelector('input[type="password"]')).toBeNull();
  const accountGroup = form.getByRole("radiogroup", { name: "Account type" });
  await expect.element(accountGroup).toBeVisible();
  expect(accountGroup.element().querySelectorAll("[data-grouped-pill]").length).toBe(2);
  await expect.element(form.getByText(/keeps your Microsoft sign-in in Secrets/i)).toBeVisible();
  expect((form.element() as HTMLElement).innerText).not.toMatch(/\btoken\b/i);
  await userEvent.click(form.getByRole("button", { name: "Open Microsoft Entra", exact: true }));
  expect(bridge.requests("inf:app:open-external")).toContainEqual([OUTLOOK_ENTRA_REGISTER_PAGE]);
  const connectBtn = form.getByRole("button", { name: "Connect", exact: true });
  await expect.element(connectBtn).toBeDisabled();

  // Reject multi-tenant "common" shortcut.
  const tenantInput = form.getByLabelText("Directory (tenant) ID");
  const clientInput = form.getByLabelText("Application (client) ID");
  await userEvent.type(tenantInput, "common");
  await expect.element(form.getByText(/not common or organizations/i)).toBeVisible();
  await expect.element(connectBtn).toBeDisabled();

  // Switch to Personal hides Tenant ID; switch back to Work restores it.
  await userEvent.click(form.getByLabelText("Personal (Outlook.com)"));
  expect(document.querySelector("[data-integration-outlook-tenant-id]")).toBeNull();
  await userEvent.click(form.getByLabelText("Work or school (Microsoft 365)"));

  // The four optional areas start ticked and are keyboard reachable; shared mailbox addresses are asked for only while shared is ticked.
  const areaBoxes = Array.from(
    form.element().querySelectorAll<HTMLInputElement>("[data-integration-outlook-area]"),
  );
  expect(areaBoxes.map((box) => [box.dataset.integrationOutlookArea, box.checked])).toEqual([
    ["shared", true],
    ["people", true],
    ["calendar", true],
    ["settings", true],
  ]);
  await userEvent.type(
    form.getByLabelText("Shared mailbox addresses"),
    "Team@Contoso.com, not-an-address",
  );
  await expect.element(form.getByText(/Enter up to 20 email addresses/)).toBeVisible();
  await expect.element(connectBtn).toBeDisabled();
  await userEvent.clear(form.getByLabelText("Shared mailbox addresses"));
  await userEvent.type(form.getByLabelText("Shared mailbox addresses"), "Team@Contoso.com");
  await userEvent.click(form.getByLabelText(/^Calendar:/));
  await expect.element(form.getByText(/Calendars\.Read(?!\.)/)).not.toBeInTheDocument();

  // Fill valid single work tenant + client GUID and submit.
  await userEvent.clear(form.getByLabelText("Directory (tenant) ID"));
  await userEvent.type(form.getByLabelText("Directory (tenant) ID"), WORK_TENANT);
  await userEvent.type(clientInput, CLIENT_ID);
  await expect.element(connectBtn).toBeEnabled();
  await userEvent.click(connectBtn);

  await expect.poll(() => bridge.requests("inf:integrations:add").length).toBe(1);
  const [serverArg, howArg] = bridge.requests("inf:integrations:add")[0] as [
    { name: string; runs: string },
    { signIn?: boolean; app?: { clientId?: string; clientSecret?: string } },
  ];
  expect(serverArg).toEqual({
    name: "Outlook",
    runs: `infinitary-outlook-mcp --tenant ${WORK_TENANT} --areas shared,people,settings --mailboxes team@contoso.com`,
  });
  expect(howArg?.signIn).toBe(true);
  expect(howArg?.app).toEqual({ clientId: CLIENT_ID });

  // Connected row opens showing bound account and all 3 actions at Asks you.
  await expect.element(page.getByText(/as alex@contoso\.example/)).toBeVisible();
  await expect.element(page.getByText("List Outlook mail")).toBeVisible();
  await expect.element(page.getByText("Read an Outlook message")).toBeVisible();
  await expect.element(page.getByText("Save an Outlook draft")).toBeVisible();

  // Removing Outlook surfaces the Microsoft consent revocation notice and opens revocation link.
  await userEvent.click(page.getByRole("button", { name: "Outlook actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Remove" }));
  await expect.poll(() => bridge.requests("inf:integrations:remove").length).toBe(1);

  const revokeBtn = page.getByRole("button", { name: "Open Microsoft consent settings" });
  await expect.element(revokeBtn).toBeVisible();
  await userEvent.click(revokeBtn);
  expect(bridge.requests("inf:app:open-external")).toContainEqual([OUTLOOK_WORK_REVOKE_PAGE]);
});
