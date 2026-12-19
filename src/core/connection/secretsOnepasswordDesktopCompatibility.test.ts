import { describe, expect, it } from "vitest";
import { lookFor } from "./cardCompatibility";

// Intent: an older view's strict 1Password row never meets `mode` or `account`
// (`secrets-onepassword-desktop.md`), and a view that lists the change reads them.
const view = {
  integrations: [
    {
      id: "onepassword",
      kind: "onepassword",
      name: "1Password",
      account: null,
      health: "ok",
      paused: false,
      actions: [],
      onepassword: { vaults: [], multiVault: false, mode: "desktop", account: "team" },
    },
  ],
  addable: [],
};

describe("1Password own-account compatibility", () => {
  it("drops mode and account for a view that predates the change, keeping the row", () => {
    const seen = lookFor("inf:integrations:list", view, ["onepasswordDesktop"]) as typeof view;
    expect(seen.integrations[0]?.onepassword).toEqual({ vaults: [], multiVault: false });
  });

  it("keeps them for a view that lists the change", () => {
    expect(lookFor("inf:integrations:list", view, [])).toEqual(view);
  });
});
