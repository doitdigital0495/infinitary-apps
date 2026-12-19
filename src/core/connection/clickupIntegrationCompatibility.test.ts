import { describe, expect, it } from "vitest";
import { lookFor } from "./cardCompatibility";
import { unreadLook } from "./viewHello";

// Intent (INA-232 clickup-builtin: "cardCompatibility gating for a new kind"): an older
// desktop view that does not list `clickup-integration` reads the integrations list and
// push without ClickUp rows or addable entries, so its closed kind list keeps decoding.
describe("clickup-integration compatibility projection", () => {
  const listed = {
    integrations: [
      { id: "google", kind: "google", name: "Google", account: "a@b.c", health: "ok", actions: [] },
      {
        id: "clickup-9001",
        kind: "clickup",
        name: "ClickUp",
        account: "Daan · Acme",
        health: "ok",
        clickup: { workspaceId: "9001", workspace: "Acme" },
        actions: [],
      },
    ],
    addable: [
      { kind: "google", name: "Google" },
      { kind: "clickup", name: "ClickUp" },
    ],
  };

  it("drops ClickUp rows and addable entries on replies and pushes for older desktop views", () => {
    for (const channel of ["inf:integrations:list", "inf:integrations"] as const) {
      const projected = lookFor(channel, listed, ["clickupIntegration"]) as typeof listed;
      expect(projected.integrations.map((row) => row.kind)).toEqual(["google"]);
      expect(projected.addable.map((entry) => entry.kind)).toEqual(["google"]);
    }
  });

  it("keeps them for a view that lists clickup-integration", () => {
    const kept = lookFor("inf:integrations:list", listed, []) as typeof listed;
    expect(kept.integrations.map((row) => row.kind)).toEqual(["google", "clickup"]);
    expect(kept.addable.map((entry) => entry.kind)).toEqual(["google", "clickup"]);
  });

  it("marks clickupIntegration unread for older desktop views only, never for phones", () => {
    const hello = { protocolVersion: "16.0.0", changes: [] as string[] };
    expect(unreadLook({ ...hello, system: "darwin" })).toContain("clickupIntegration");
    expect(unreadLook({ ...hello, system: "ios" })).not.toContain("clickupIntegration");
    expect(unreadLook({ ...hello, system: "android" })).not.toContain("clickupIntegration");
    expect(
      unreadLook({ ...hello, system: "darwin", changes: ["clickup-integration"] }),
    ).not.toContain("clickupIntegration");
  });
});
