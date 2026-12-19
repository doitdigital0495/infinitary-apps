import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { placedSecretUseAnswerSchema } from "../../shared/workSecrets";
import { hostEnv } from "../hostEnv";
import { DELIVERY_WORDS } from "../orchestrator/deliveryWakes";
import type { FreshAuthentication } from "./approvals";
import { SECRETS_CHECK_WORDS } from "./commandWords";
import { forOlderComputer, withoutPromptReason } from "./elsewhere";
import { type LinkedSecretSource, LinkedSecretUnavailable } from "./linkedSource";
import { ProtectedSecrets } from "./protected";
import { SecretRequests } from "./requests";

// Intent: a use waiting on 1Password's prompt ends unavailable after the request
// lifetime with words naming the computer where 1Password waits (INA-7 part
// second-connection), and a computer that runs work hears the typed reason only
// when it lists `secrets-onepassword-desktop`.
const auth: FreshAuthentication = { available: async () => true, confirm: async () => true };

async function endedUse(read: LinkedSecretSource["read"]) {
  const dir = scratchDir("secrets-prompt-");
  const cwd = realpathSync(scratchDir("secrets-prompt-cwd-"));
  const script = join(cwd, "run.sh");
  writeFileSync(script, "#!/bin/sh\nexit 0\n");
  chmodSync(script, 0o755);
  const owner = await ProtectedSecrets.open({
    dir,
    custody: disposableCustody(),
    authentication: auth,
    environment: hostEnv,
    initialize: true,
    linkedSources: [{ id: "onepassword", read }],
  });
  await owner.putLink(
    "grafana-token",
    "Grafana token",
    {
      source: "onepassword",
      connection: "c-op-1",
      vaultId: "v",
      vaultName: "Personal",
      itemId: "i",
      itemName: "Grafana",
      fieldId: "f",
      fieldName: "credential",
    },
    { environment: "Dev", discoverable: true },
  );
  const requests = new SecretRequests(owner);
  const waiting = await requests.inject({
    id: "use-1",
    reason: "Check the dashboard",
    env: { API_TOKEN: "grafana-token" },
    argv: [script],
    cwd,
  });
  const pending = requests.pending(waiting.request);
  if (!pending) throw new Error("the use did not wait");
  const proof = await owner.confirmUse(waiting.request, pending.digest, pending.expires, "Allow");
  return requests.approve(waiting.request, proof);
}

describe("a linked use that waits on 1Password's prompt", () => {
  it("ends unavailable with the prompt reason and the computer where 1Password waits", async () => {
    const receipt = await endedUse(async () => {
      throw new LinkedSecretUnavailable("onepassword-prompt", "Test Workstation");
    });
    expect(receipt).toMatchObject({
      state: "unavailable",
      reason: "onepassword-prompt",
      where: "Test Workstation",
    });
    expect(SECRETS_CHECK_WORDS.onePasswordPrompt("Test Workstation")).toContain(
      "waited on Test Workstation",
    );
  });

  it("ends unavailable with no reason when 1Password simply has no value", async () => {
    const receipt = await endedUse(async () => undefined);
    expect(receipt?.state).toBe("unavailable");
    expect(receipt?.reason).toBeUndefined();
  });

  it("reaches a computer that runs work only where it lists the change", () => {
    const answer = {
      receipt: {
        request: "r1",
        state: "unavailable" as const,
        reason: "onepassword-prompt" as const,
        where: "Test Workstation",
      },
    };
    expect(placedSecretUseAnswerSchema.parse(answer)).toEqual(answer);
    expect(withoutPromptReason(answer)).toEqual({
      receipt: { request: "r1", state: "unavailable" },
    });
    expect(forOlderComputer(answer)).toEqual({ receipt: { request: "r1", state: "unavailable" } });
    // A refusal that is not the prompt keeps its own reason for a computer that reads it.
    const confirmation = {
      receipt: { request: "r2", state: "unavailable" as const, reason: "confirmation" as const },
    };
    expect(withoutPromptReason(confirmation)).toEqual(confirmation);
  });

  it("says where 1Password waits in the completion notice a crew member hears", () => {
    const words = DELIVERY_WORDS["secrets-use-ended"](
      {
        kind: "secrets-use-ended",
        receipt: {
          request: "r1",
          state: "unavailable",
          reason: "onepassword-prompt",
          where: "Test Workstation",
        },
      },
      { ways: [], text: "" },
    );
    expect(words).toContain(SECRETS_CHECK_WORDS.onePasswordPrompt("Test Workstation"));
  });
});
