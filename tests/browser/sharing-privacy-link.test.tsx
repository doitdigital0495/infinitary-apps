import * as m from "@shared/i18n/messages.generated";
import { PRIVACY_POLICY_PAGE } from "@shared/sitePages";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openWindow } from "./window";

/**
 * Intent: the captain's "a different route for ... feedback and such to my
 * public repo". Settings, General, Sharing opens the privacy statement of the
 * build's own repository, and the request is intercepted so no browser opens.
 */
test("the Sharing section's privacy button opens the repository's privacy statement", async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:app:open-external", { ok: true });
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  const button = page.getByRole("button", { name: m.settingsSharingPrivacyPolicy(), exact: true });
  await button.element().scrollIntoView();
  await userEvent.click(button);
  await expect
    .poll(() => bridge.requests("inf:app:open-external"))
    .toEqual([[PRIVACY_POLICY_PAGE]]);
  expect(PRIVACY_POLICY_PAGE).toMatch(
    /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/main\/PRIVACY\.md$/,
  );
  expect(PRIVACY_POLICY_PAGE).not.toContain("infinitary-labs");
});
