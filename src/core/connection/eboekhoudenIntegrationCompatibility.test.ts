import { describe, expect, it } from "vitest";
import { lookFor } from "./cardCompatibility";
import { unreadLook } from "./viewHello";

// Intent: an older desktop view that does not list `eboekhouden-integration` gets no e-Boekhouden
// rows or addable entry on either integrations reply, while phones keep drawing the rows.
describe("eboekhouden-integration compatibility projection", () => {
  const listed = {
    integrations: [
      {
        id: "google",
        kind: "google",
        name: "Google",
        account: "a@b.c",
        health: "ok",
        paused: false,
        actions: [],
      },
      {
        id: "eboekhouden",
        kind: "eboekhouden",
        name: "e-Boekhouden",
        account: "Invented Boekhouding BV",
        health: "ok",
        paused: false,
        actions: [],
      },
    ],
    addable: [
      { kind: "google", name: "Google" },
      { kind: "eboekhouden", name: "e-Boekhouden" },
    ],
  };

  it("drops the rows and the addable entry for older desktop views", () => {
    for (const channel of ["inf:integrations:list", "inf:integrations"] as const) {
      const projected = lookFor(channel, listed, ["eboekhoudenIntegration"]) as typeof listed;
      expect(projected.integrations.map((r) => r.kind)).toEqual(["google"]);
      expect(projected.addable.map((a) => a.kind)).toEqual(["google"]);
    }
  });

  it("keeps them for views that list the change", () => {
    const kept = lookFor("inf:integrations:list", listed, []) as typeof listed;
    expect(kept.integrations.map((r) => r.kind)).toEqual(["google", "eboekhouden"]);
    expect(kept.addable.map((a) => a.kind)).toEqual(["google", "eboekhouden"]);
  });

  it("never marks the change unread for phones, only for older desktop views", () => {
    for (const system of ["ios", "android"] as const)
      expect(unreadLook({ protocolVersion: "16.0.0", system, changes: [] })).not.toContain(
        "eboekhoudenIntegration",
      );
    expect(unreadLook({ protocolVersion: "16.0.0", system: "darwin", changes: [] })).toContain(
      "eboekhoudenIntegration",
    );
    expect(
      unreadLook({
        protocolVersion: "16.0.0",
        system: "darwin",
        changes: ["eboekhouden-integration"],
      }),
    ).not.toContain("eboekhoudenIntegration");
  });
});
