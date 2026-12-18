import { describe, expect, it } from "vitest";
import { lookFor } from "./cardCompatibility";
import { unreadLook } from "./viewHello";

/**
 * Verifies that older desktop views that do not list `bank-integration`
 * receive `inf:integrations:list` and `inf:integrations` without `kind: "bank"`
 * rows or addable entries, while updated views receive them intact.
 */
describe("bank-integration compatibility projection", () => {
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
        id: "bank-rabobank",
        kind: "bank",
        name: "Rabobank",
        account: "personal · 1 account",
        health: "ok",
        paused: false,
        signIn: true,
        bank: {
          bank: "Rabobank",
          country: "NL",
          psuType: "personal",
          validUntil: 1_800_000_000_000,
        },
        actions: [],
      },
    ],
    addable: [
      { kind: "google", name: "Google" },
      { kind: "bank", name: "Bank", client: { kept: true } },
    ],
  };

  it("drops bank rows and addable entries on both inf:integrations:list replies and inf:integrations pushes for older desktop views", () => {
    for (const channel of ["inf:integrations:list", "inf:integrations"] as const) {
      const projected = lookFor(channel, listed, ["bankIntegration"]) as typeof listed;
      expect(projected.integrations.map((r) => r.kind)).toEqual(["google"]);
      expect(projected.addable.map((a) => a.kind)).toEqual(["google"]);
    }
  });

  it("keeps bank rows and addable entries on both replies and pushes for views that list bank-integration", () => {
    for (const channel of ["inf:integrations:list", "inf:integrations"] as const) {
      const kept = lookFor(channel, listed, []) as typeof listed;
      expect(kept.integrations.map((r) => r.kind)).toEqual(["google", "bank"]);
      expect(kept.addable.map((a) => a.kind)).toEqual(["google", "bank"]);
    }
  });

  it("never marks bankIntegration unread for iOS or Android phones, while still stripping it for older desktop views", () => {
    expect(unreadLook({ protocolVersion: "16.0.0", system: "ios", changes: [] })).not.toContain(
      "bankIntegration",
    );
    expect(unreadLook({ protocolVersion: "16.0.0", system: "android", changes: [] })).not.toContain(
      "bankIntegration",
    );
    expect(unreadLook({ protocolVersion: "16.0.0", system: "darwin", changes: [] })).toContain(
      "bankIntegration",
    );
    expect(
      unreadLook({ protocolVersion: "16.0.0", system: "darwin", changes: ["bank-integration"] }),
    ).not.toContain("bankIntegration");
  });
});
