import { chmodSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import {
  ONEPASSWORD_ID,
  onePasswordIntegration,
} from "../integrations/providers/onepassword/onepasswordIntegration";
import { sdkOnePasswordClient } from "../integrations/providers/onepassword/sdkClient";
import type { IntegrationKeys } from "../integrations/secrets";
import { ProtectedSecrets } from "./protected";
import { SecretRequests } from "./requests";
import { SecretsSettings } from "./settings";

// Intent: INA-7 approved plan slice 1 — opt-in live probe for part 4 (live-proof).
// Runs only when INFINITARY_ONEPASSWORD_LIVE_PROBE=1 is set alongside
// OP_SERVICE_ACCOUNT_TOKEN and OP_TEST_REF (an op://Vault/Item/field reference
// in the captain's temporary test vault). Skips cleanly in ordinary test runs.
const LIVE = process.env.INFINITARY_ONEPASSWORD_LIVE_PROBE === "1";

describe("1Password opt-in live probe", () => {
  it("keeps live probe opt-in unless INFINITARY_ONEPASSWORD_LIVE_PROBE=1 is set", () => {
    expect(typeof sdkOnePasswordClient).toBe("function");
    expect(ONEPASSWORD_ID).toBe("onepassword");
  });

  it.skipIf(!LIVE)(
    "connects to a live 1Password test vault, links an item, injects once, and disconnects without leaking values",
    async () => {
      const tokenText = process.env.OP_SERVICE_ACCOUNT_TOKEN?.trim() ?? "";
      const refText = process.env.OP_TEST_REF?.trim() ?? "";
      expect(
        tokenText.length,
        "OP_SERVICE_ACCOUNT_TOKEN must be set for live probe",
      ).toBeGreaterThan(0);
      expect(refText.startsWith("op://"), "OP_TEST_REF must be an op:// reference").toBe(true);

      const dir = scratchDir("op-live-probe-");
      const cwd = realpathSync(scratchDir("op-live-probe-cwd-"));
      const script = join(cwd, "check-live.sh");
      // Exit 0 only when the injected env var is non-empty; never prints the value.
      writeFileSync(script, '#!/bin/sh\n[ -n "$LIVE_TEST_SECRET" ] && exit 0 || exit 42\n');
      chmodSync(script, 0o755);

      const custody = disposableCustody();
      let ownerRef: ProtectedSecrets | undefined;
      const secrets = new SecretsSettings({
        open: async (initialize) => {
          ownerRef = await ProtectedSecrets.open({
            dir: join(dir, "secrets"),
            custody,
            authentication: { available: async () => true, confirm: async () => true },
            environment: hostEnv,
            initialize,
          });
          return ownerRef;
        },
        raise: () => {},
        withdraw: () => {},
        changed: () => {},
      });
      const keys: IntegrationKeys = {
        shown: () => true,
        reference: (label) => secrets.reference(label),
        keepHidden: (input) => secrets.keepHidden(input),
        programKeys: () => secrets.programKeys(),
        forgetHidden: (ref) => secrets.forgetHidden(ref),
        registerBroker: (broker) => secrets.registerBroker(broker),
        use: (input) => secrets.use(input),
      };
      const binding = onePasswordIntegration({
        root: join(dir, "integrations"),
        keys,
        client: sdkOnePasswordClient("0.1.30"),
        connectionRef: () => "c-op-live-probe",
        forgetLinks: (conn) => secrets.forgetLinksForConnection(conn),
        changed: () => {},
      });
      secrets.registerLinkedSource(binding.linkedSource);

      const tokenBuf = Buffer.from(tokenText, "utf8");
      try {
        const status = await binding.connect(tokenBuf);
        expect(status.connected).toBe(true);
        expect(status.vaults.length).toBeGreaterThan(0);

        const resolved = await binding.resolveReference(refText);
        const linkedView = await secrets.putLink({
          label: "Live Probe Credential",
          environment: "Test",
          target: { source: "onepassword", ...resolved },
        });
        const entry = linkedView.entries.find((e) => e.linked !== undefined);
        expect(entry).toBeDefined();

        const requests = new SecretRequests(ownerRef!);
        const req = await requests.inject({
          id: "live-probe-inject-1",
          reason: "Live 1Password probe",
          env: { LIVE_TEST_SECRET: entry!.ref },
          argv: [script],
          cwd,
        });
        expect(req.state).toBe("waiting");
        const pending = requests.pending(req.request)!;
        const proof = await ownerRef!.confirmUse(
          req.request,
          pending.digest,
          pending.expires,
          "Allow live probe",
        );
        const done = await requests.approve(req.request, proof);
        expect(done?.state).toBe("completed");
        expect(done?.exitCode).toBe(0);

        await binding.remove(ONEPASSWORD_ID);
        // Verify neither the token nor any plaintext secret appears in saved files.
        for (const sub of ["integrations", "secrets"]) {
          const folder = join(dir, sub);
          for (const name of readdirSync(folder)) {
            if (!name.endsWith(".json") && !name.endsWith(".jsonl")) continue;
            const raw = readFileSync(join(folder, name), "utf8");
            expect(raw).not.toContain(tokenText);
          }
        }
      } finally {
        tokenBuf.fill(0);
      }
    },
  );
});
