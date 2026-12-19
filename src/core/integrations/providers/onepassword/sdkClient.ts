import { createClient, DesktopAuth } from "@1password/sdk";
import type { OnePasswordClient } from "./client";

/**
 * Live 1Password client backed by `@1password/sdk` in Infinitary's own process.
 * Creates a fresh SDK client per brokered operation from the credential buffer
 * and never caches clients or credential values across uses.
 *
 * `desktop` reads the buffer as the account name of the person's own 1Password
 * app: the SDK loads that app's library (`process.dlopen`, which Electron's main
 * process allows) and 1Password itself asks the person to approve Infinitary,
 * so no password or Secret Key ever reaches this code. A call waits on that
 * prompt with no limit of its own; the caller bounds it.
 */
export function sdkOnePasswordClient(
  version: string,
  mode: "service-account" | "desktop" = "service-account",
): OnePasswordClient {
  async function connect(credential: Buffer) {
    const text = credential.toString("utf8");
    return createClient({
      auth: mode === "desktop" ? new DesktopAuth(text) : text,
      integrationName: "Infinitary",
      integrationVersion: version,
    });
  }

  return {
    async listVaults(token) {
      const client = await connect(token);
      // `@1password/sdk` exposes no API to identify the service account's own
      // accessor UUID, so we list accessible vaults only and show static
      // read-only guidance in Settings instead of inspecting other accessors.
      const overviews = await client.vaults.list({ decryptDetails: true });
      return overviews.map((overview) => ({
        id: overview.id,
        name: overview.title || overview.id,
      }));
    },

    async listItems(token, vaultId) {
      const client = await connect(token);
      const items = await client.items.list(vaultId);
      return items.map((item) => ({
        id: item.id,
        title: item.title || item.id,
        category: String(item.category),
        ...(item.updatedAt instanceof Date ? { updatedAt: item.updatedAt.getTime() } : {}),
      }));
    },

    async getItemFields(token, vaultId, itemId) {
      const client = await connect(token);
      const [vault, item] = await Promise.all([
        client.vaults.getOverview(vaultId).catch(() => undefined),
        client.items.get(vaultId, itemId),
      ]);
      const sections = new Map(item.sections.map((section) => [section.id, section.title]));
      return {
        vaultId,
        vaultName: vault?.title || vaultId,
        itemId: item.id,
        itemName: item.title || item.id,
        // Metadata only: never return `field.value` to the picker or renderer.
        fields: item.fields.map((field) => {
          const sectionName = field.sectionId ? sections.get(field.sectionId) : undefined;
          return {
            id: field.id,
            label: field.title || field.id,
            type: String(field.fieldType),
            ...(field.sectionId ? { sectionId: field.sectionId } : {}),
            ...(sectionName ? { sectionName } : {}),
          };
        }),
      };
    },

    async readFieldValue(token, vaultId, itemId, fieldId) {
      const client = await connect(token);
      const [vault, item] = await Promise.all([
        client.vaults.getOverview(vaultId).catch(() => undefined),
        client.items.get(vaultId, itemId),
      ]);
      const field = item.fields.find((one) => one.id === fieldId);
      if (!field || typeof field.value !== "string" || field.value.length === 0) return undefined;
      return {
        value: Buffer.from(field.value, "utf8"),
        vaultName: vault?.title || vaultId,
        itemName: item.title || item.id,
        ...(item.updatedAt instanceof Date ? { itemUpdatedAt: item.updatedAt.getTime() } : {}),
      };
    },
  };
}
