import { generateKeyPairSync, sign } from "node:crypto";
import { GRANT_HOME_COMPUTER } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asAView } from "../askedFromAView";
import { hostEnv } from "../hostEnv";
import { type DecisionFields, decisionMessage } from "./approvals";
import type { ApprovalDevice } from "./authority";
import { SIGNED_SECRET_REMOVALS } from "./fromAWindow";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// Intent: INA-7's "saved and removed only under fresh confirmation" with the
// captain's choice for a home that cannot confirm you itself or a window on
// another computer: a paired computer that already approves uses signs the
// exact Always allowed change (docs/secrets.md, "Always allowed"). Custody and
// the approval key are disposable stand-ins; the signature is a real P-256 one.
async function setup() {
  const now = Date.now();
  let canConfirm = true;
  let macApproves = true;
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const device: ApprovalDevice = {
    device: "planning-mac-key",
    label: "Planning Mac",
    paired: "planning-mac-window",
    generation: 1,
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
  const backend = await ProtectedSecrets.open({
    dir: scratchDir("signed-grants-"),
    custody: disposableCustody(),
    initialize: true,
    environment: hostEnv,
    authentication: { available: async () => canConfirm, confirm: async () => true },
    now: () => now,
  });
  const settings = new SecretsSettings({
    open: async () => backend,
    approvingMac: (paired) => macApproves && paired === device.paired,
    now: () => now,
    raise: () => {},
    withdraw: () => {},
    changed: () => {},
    grantChoices: () => ({
      projects: [{ key: "WEB", name: "Website" }],
      computers: [{ id: GRANT_HOME_COMPUTER, label: "Studio" }],
    }),
  });
  await settings.put({
    ref: "deploy-key",
    label: "Deploy key",
    value: "invented-deploy-token",
    expectedVersion: 0,
    expectedRevision: null,
    environment: "",
  });
  const proposal = backend.proposeAuthority({ rules: [], devices: [device] });
  if (!proposal) throw new Error("No proposal");
  const proof = await backend.confirmAuthority(proposal.digest, now + 1_000, "Enroll the Mac");
  expect(await backend.saveAuthority(proposal.authority, proof)).toBe("stored");

  const fromMac = <T>(work: () => T, view = device.paired) =>
    asAView(work, { view, changes: [SIGNED_SECRET_REMOVALS] });
  const allow = async () => {
    const row = (await settings.view()).entries[0];
    if (!row) throw new Error("No row shown");
    return {
      kind: "allow-always" as const,
      ref: row.ref,
      version: row.version,
      revision: row.revision,
      projects: ["WEB"],
      computers: [GRANT_HOME_COMPUTER],
    };
  };
  const signed = (
    challenge: ({ nonce: string } & Record<string, unknown>) | undefined,
    generation = 1,
  ) => {
    if (!challenge) throw new Error("No challenge to sign");
    return {
      kind: "remote" as const,
      device: device.device,
      generation,
      nonce: challenge.nonce,
      signature: sign(
        "sha256",
        Buffer.from(
          decisionMessage({
            ...(challenge as unknown as DecisionFields),
            device: device.device,
            generation,
          }),
        ),
        pair.privateKey,
      ).toString("base64"),
    };
  };
  return {
    backend,
    settings,
    device,
    fromMac,
    allow,
    signed,
    withoutLocalConfirmation: () => {
      canConfirm = false;
    },
    withoutApprovingMac: () => {
      macApproves = false;
    },
    grants: () => backend.authority()?.grants ?? [],
  };
}

describe("an Always allowed change signed by an approving computer", () => {
  it("saves nothing until the paired computer's window signs the exact change, once", async () => {
    const { settings, fromMac, allow, signed, grants } = await setup();
    const asked = (await fromMac(async () => settings.action(await allow()))).question;
    if (!asked?.removal) throw new Error("Expected a signed question in the Mac's window");
    expect(grants()).toEqual([]);

    // Unsigned, and signed under an older enrollment, change nothing.
    await fromMac(() => settings.action({ kind: "answer", pass: asked.confirm.pass }));
    expect(grants()).toEqual([]);

    const again = (await fromMac(async () => settings.action(await allow()))).question;
    if (!again?.removal) throw new Error("Expected a signed question");
    await fromMac(() =>
      settings.action({
        kind: "answer",
        pass: again.confirm.pass,
        proof: signed(again.removal, 0),
      }),
    );
    expect(grants()).toEqual([]);

    const last = (await fromMac(async () => settings.action(await allow()))).question;
    if (!last?.removal) throw new Error("Expected a signed question");
    const proof = signed(last.removal);
    await fromMac(() => settings.action({ kind: "answer", pass: last.confirm.pass, proof }));
    expect(grants()).toMatchObject([
      { secret: "deploy-key", projects: ["WEB"], computers: [GRANT_HOME_COMPUTER] },
    ]);
    // A signature made for the first change does not confirm a later, different one.
    const stop = (
      await fromMac(() => settings.action({ kind: "stop-allow-always", ref: "deploy-key" }))
    ).question;
    if (!stop?.removal) throw new Error("Expected a signed question for the removal");
    await fromMac(() => settings.action({ kind: "answer", pass: stop.confirm.pass, proof }));
    expect(grants()).toHaveLength(1);
  });

  it("spends one signature on one change", async () => {
    const { backend, device, signed } = await setup();
    const grant = {
      id: "g1",
      secret: "deploy-key",
      projects: ["WEB"],
      computers: [GRANT_HOME_COMPUTER],
    };
    const change = backend.proposeAuthorityRemoval(
      { rules: [], devices: [device], grants: [grant] },
      device.paired ?? "",
      Date.now() + 300_000,
      { grants: true },
    );
    if (!change) throw new Error("No challenge");
    const before = backend.authority()?.revision ?? 0;
    const proof = signed(change.challenge);
    expect(await change.save(proof)).toBe(true);
    expect(await change.save(proof)).toBe(false);
    expect(backend.authority()?.revision).toBe(before + 1);
  });

  it("marks the question as a grant change, so answering it never reads as forgetting the secret", async () => {
    const { settings, fromMac, allow } = await setup();
    const asked = (await fromMac(async () => settings.action(await allow()))).question;
    expect(asked).toMatchObject({ grant: true, about: { kind: "forget", ref: "deploy-key" } });
  });

  it("shows the switch read-only, with its reason, where nothing can sign", async () => {
    const { settings, fromMac, withoutLocalConfirmation, withoutApprovingMac } = await setup();
    const readOnly = async (work: () => Promise<{ grantChoices?: { readOnly?: string } }>) =>
      (await work()).grantChoices?.readOnly;
    expect(await readOnly(() => settings.view())).toBeUndefined();
    expect(await readOnly(() => fromMac(() => settings.view()))).toBeUndefined();
    expect(await readOnly(() => fromMac(() => settings.view(), "other-window"))).toMatch(
      /approves uses/,
    );
    withoutLocalConfirmation();
    expect(await readOnly(() => settings.view())).toBeUndefined();
    withoutApprovingMac();
    expect(await readOnly(() => settings.view())).toMatch(/cannot confirm/);
  });

  it("removes the rule when the paired computer signs the removal", async () => {
    const { settings, fromMac, allow, signed, grants } = await setup();
    const save = (await fromMac(async () => settings.action(await allow()))).question;
    if (!save?.removal) throw new Error("Expected a signed question");
    await fromMac(() =>
      settings.action({ kind: "answer", pass: save.confirm.pass, proof: signed(save.removal) }),
    );
    expect(grants()).toHaveLength(1);
    const stop = (
      await fromMac(() => settings.action({ kind: "stop-allow-always", ref: "deploy-key" }))
    ).question;
    if (!stop?.removal) throw new Error("Expected a signed question");
    await fromMac(() =>
      settings.action({ kind: "answer", pass: stop.confirm.pass, proof: signed(stop.removal) }),
    );
    expect(grants()).toEqual([]);
  });

  it("hands the question to the paired computer from a home that cannot confirm you, and saves what it signs", async () => {
    const { settings, fromMac, allow, signed, grants, withoutLocalConfirmation } = await setup();
    const action = await allow();
    withoutLocalConfirmation();
    const home = await settings.action(action);
    expect(home.question).toBeNull();
    expect(grants()).toEqual([]);
    const delivered = (await fromMac(() => settings.view())).question;
    expect(delivered).toMatchObject({
      handedOff: true,
      about: { kind: "forget", ref: "deploy-key" },
    });
    if (!delivered?.removal) throw new Error("Expected a challenge on the paired computer");
    await fromMac(() =>
      settings.action({
        kind: "answer",
        pass: delivered.confirm.pass,
        proof: signed(delivered.removal),
      }),
    );
    expect(grants()).toHaveLength(1);
  });

  it("saves nothing when the credential was replaced before the signature", async () => {
    const { settings, fromMac, allow, signed, grants } = await setup();
    const asked = (await fromMac(async () => settings.action(await allow()))).question;
    if (!asked?.removal) throw new Error("Expected a signed question");
    const row = (await settings.view()).entries[0];
    if (!row) throw new Error("No row shown");
    await settings.put({
      ref: row.ref,
      label: row.label,
      value: "replacement-invented-token",
      expectedVersion: row.version,
      expectedRevision: row.revision,
      environment: "",
    });
    await fromMac(() =>
      settings.action({ kind: "answer", pass: asked.confirm.pass, proof: signed(asked.removal) }),
    );
    expect(grants()).toEqual([]);
  });

  it("cannot issue a challenge that adds a rule or device beside the grant, or changes no grant", async () => {
    const { backend, device } = await setup();
    const grant = {
      id: "g1",
      secret: "deploy-key",
      projects: ["WEB"],
      computers: [GRANT_HOME_COMPUTER],
    };
    const propose = (next: Parameters<typeof backend.proposeAuthorityRemoval>[0]) =>
      backend.proposeAuthorityRemoval(next, device.paired ?? "", Date.now() + 300_000, {
        grants: true,
      });
    const rule = { id: "r1", effect: "allow" as const, secret: "deploy-key", operation: "op" };
    expect(propose({ rules: [rule], devices: [device], grants: [grant] })).toBeUndefined();
    expect(propose({ rules: [], devices: [], grants: [grant] })).toBeUndefined();
    expect(propose({ rules: [], devices: [device], grants: [] })).toBeUndefined();
    expect(propose({ rules: [], devices: [device], grants: [grant] })).toBeDefined();
  });

  it("asks nothing of a window that is not an enrolled approving computer", async () => {
    const { settings, fromMac, allow, grants } = await setup();
    const view = await fromMac(async () => settings.action(await allow()), "other-window");
    expect(view.question).toBeNull();
    expect(grants()).toEqual([]);
  });
});
