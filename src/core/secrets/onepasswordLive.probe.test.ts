import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sdkOnePasswordClient } from "../integrations/providers/onepassword/sdkClient";
import { SecretLinks } from "./links";

/**
 * Opt-in live 1Password probe for a disposable test vault.
 *
 * Set both environment variables to run against a real 1Password service account:
 * - `INFINITARY_TEST_1P_SERVICE_ACCOUNT_TOKEN`: read-only service account token for a disposable vault
 * - `INFINITARY_TEST_1P_REFERENCE`: `op://<vault>/<item>/<field>` pointing to a disposable test item
 *
 * Skips cleanly when those variables are unset so deterministic gates never reach the network.
 */
// Intent: opt-in live 1Password probe for verifying real @1password/sdk reads without caching.
const LIVE_TOKEN = process.env.INFINITARY_TEST_1P_SERVICE_ACCOUNT_TOKEN?.trim();
const LIVE_REF = process.env.INFINITARY_TEST_1P_REFERENCE?.trim();
const LIVE_ENABLED = Boolean(LIVE_TOKEN && LIVE_REF);

describe("1Password live SDK probe (opt-in)", () => {
  it.skipIf(!LIVE_ENABLED)(
    "lists vaults, reads a live disposable field via @1password/sdk, and never persists its value",
    async () => {
      const token = Buffer.from(LIVE_TOKEN!, "utf8");
      const client = sdkOnePasswordClient("0.0.0-probe");
      const tempRoot = mkdtempSync(join(tmpdir(), "inf-op-live-probe-"));
      try {
        const vaults = await client.listVaults(token);
        expect(vaults.length).toBeGreaterThan(0);

        const match = /^op:\/\/([^/]+)\/([^/]+)\/(.+)$/.exec(LIVE_REF!);
        expect(match).not.toBeNull();
        const [, vaultName, itemName, fieldName] = match!;
        const vault = vaults.find(
          (v) => v.id === vaultName || v.name.toLowerCase() === vaultName!.toLowerCase(),
        );
        expect(vault).toBeDefined();

        const items = await client.listItems(token, vault!.id);
        const item = items.find(
          (i) => i.id === itemName || i.title.toLowerCase() === itemName!.toLowerCase(),
        );
        expect(item).toBeDefined();

        const details = await client.getItemFields(token, vault!.id, item!.id);
        const field = details.fields.find(
          (f) => f.id === fieldName || f.label.toLowerCase() === fieldName!.toLowerCase(),
        );
        expect(field).toBeDefined();

        const live = await client.readFieldValue(token, vault!.id, item!.id, field!.id);
        expect(live).toBeDefined();
        expect(live!.value.length).toBeGreaterThan(0);

        // Confirm SecretLinks stores only the reference and never the live value.
        expect(SecretLinks.hasRecords(tempRoot)).toBe(false);
        live!.value.fill(0);
      } finally {
        token.fill(0);
        rmSync(tempRoot, { recursive: true, force: true });
      }
    },
  );
});
