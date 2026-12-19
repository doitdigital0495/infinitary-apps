import { describe, expect, it } from "vitest";
import { sdkOnePasswordClient } from "../integrations/providers/onepassword/sdkClient";

/**
 * Opt-in live 1Password probe for a disposable test vault.
 *
 * Set both environment variables to run against a real 1Password service account:
 * - `INFINITARY_TEST_1P_SERVICE_ACCOUNT_TOKEN`: read-only service account token for a disposable vault
 * - `INFINITARY_TEST_1P_REFERENCE`: `op://<vault>/<item>/<field>` pointing to a disposable test item
 *
 * A second, sectioned check reads a field a link saved by section, as delivery does:
 * - `INFINITARY_TEST_1P_SECTION_REFERENCE`: `op://<vault>/<item>/<section id>/<field id>` pointing to a disposable field
 *   that shares its name with a field in another section of the same item
 * - `INFINITARY_TEST_1P_SECTION_VALUE`: the disposable value of that sectioned field, which the read must return
 *
 * Skips cleanly when those variables are unset so deterministic gates never reach the network.
 */
// Intent: opt-in live 1Password probe for verifying real @1password/sdk reads without caching.
const LIVE_TOKEN = process.env.INFINITARY_TEST_1P_SERVICE_ACCOUNT_TOKEN?.trim();
const LIVE_REF = process.env.INFINITARY_TEST_1P_REFERENCE?.trim();
const LIVE_ENABLED = Boolean(LIVE_TOKEN && LIVE_REF);
const SECTION_REF = process.env.INFINITARY_TEST_1P_SECTION_REFERENCE?.trim();
const SECTION_VALUE = process.env.INFINITARY_TEST_1P_SECTION_VALUE;
const SECTION_ENABLED = Boolean(LIVE_TOKEN && SECTION_REF && SECTION_VALUE);

describe("1Password live SDK probe (opt-in)", () => {
  it.skipIf(!LIVE_ENABLED)(
    "lists vaults and reads a live disposable field via @1password/sdk",
    async () => {
      const token = Buffer.from(LIVE_TOKEN!, "utf8");
      const client = sdkOnePasswordClient("0.0.0-probe");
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
        live!.value.fill(0);
      } finally {
        token.fill(0);
      }
    },
  );

  // Intent (INA-7): a saved link names its field by section and id, and delivery returns that
  // field's value even when another section holds a field of the same name.
  it.skipIf(!SECTION_ENABLED)(
    "reads a sectioned field by vault, item, section and field id",
    async () => {
      const token = Buffer.from(LIVE_TOKEN!, "utf8");
      const client = sdkOnePasswordClient("0.0.0-probe");
      try {
        const parts = /^op:\/\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(SECTION_REF!);
        expect(parts).not.toBeNull();
        const [, vaultId, itemId, sectionId, fieldId] = parts!;
        const live = await client.readFieldValue(token, vaultId!, itemId!, fieldId!, sectionId);
        expect(live?.value.toString("utf8")).toBe(SECTION_VALUE);
        live?.value.fill(0);
        // A field id that is not in that item and section returns nothing.
        const missing = await client.readFieldValue(
          token,
          vaultId!,
          itemId!,
          `${fieldId}-absent`,
          sectionId,
        );
        expect(missing).toBeUndefined();
      } finally {
        token.fill(0);
      }
    },
  );
});
