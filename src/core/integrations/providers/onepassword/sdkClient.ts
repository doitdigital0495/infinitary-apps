import {
  CREATE_ITEMS,
  createClient,
  DELETE_ITEMS,
  IMPORT_ITEMS,
  MANAGE_VAULT,
  UPDATE_ITEM_HISTORY,
  UPDATE_ITEMS,
} from "@1password/sdk";
import type { OnePasswordClient, OnePasswordVault } from "./client";

const WRITE_PERMISSIONS =
  CREATE_ITEMS | UPDATE_ITEMS | DELETE_ITEMS | IMPORT_ITEMS | MANAGE_VAULT | UPDATE_ITEM_HISTORY;

/**
 * Live 1Password client backed by `@1password/sdk` in Infinitary's own process.
 * Creates a fresh SDK client per brokered operation from the token buffer and
 * never caches clients or credential values across uses.
 */
export function sdkOnePasswordClient(version: string): OnePasswordClient {
  async function connect(token: Buffer) {
    return createClient({
      auth: token.toString("utf8"),
      integrationName: "Infinitary",
      integrationVersion: version,
    });
  }

  return {
    async listVaults(token) {
      const client = await connect(token);
      const overviews = await client.vaults.list({ decryptDetails: true });
      const vaults: OnePasswordVault[] = [];
      for (const overview of overviews) {
        let writable: boolean | undefined;
        try {
          const detail = await client.vaults.get(overview.id, { accessors: true });
          if (detail.access && detail.access.length > 0) {
            writable = detail.access.some(
              (accessor) => (accessor.permissions & WRITE_PERMISSIONS) !== 0,
            );
          }
        } catch {
          // A read-only service account may not be permitted to list vault accessors.
        }
        vaults.push({
          id: overview.id,
          name: overview.title || overview.id,
          ...(writable !== undefined ? { writable } : {}),
        });
      }
      return vaults;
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
      const [vault, item, overview] = await Promise.all([
        client.vaults.getOverview(vaultId).catch(() => undefined),
        client.items.get(vaultId, itemId),
        client.items
          .list(vaultId)
          .then((list) => list.find((one) => one.id === itemId))
          .catch(() => undefined),
      ]);
      const field = item.fields.find((one) => one.id === fieldId);
      if (!field || typeof field.value !== "string" || field.value.length === 0) return undefined;
      return {
        value: Buffer.from(field.value, "utf8"),
        vaultName: vault?.title || vaultId,
        itemName: item.title || item.id,
        ...(overview?.updatedAt instanceof Date
          ? { itemUpdatedAt: overview.updatedAt.getTime() }
          : {}),
      };
    },
  };
}
