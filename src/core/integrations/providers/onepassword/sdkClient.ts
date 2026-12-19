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
  /** Stops a call a caller no longer waits for before it starts another SDK call. */
  function live(signal: AbortSignal | undefined): void {
    if (signal?.aborted) throw new Error("1Password call abandoned");
  }

  async function connect(credential: Buffer, signal?: AbortSignal) {
    const text = credential.toString("utf8");
    const client = await createClient({
      auth: mode === "desktop" ? new DesktopAuth(text) : text,
      integrationName: "Infinitary",
      integrationVersion: version,
    });
    live(signal);
    return client;
  }

  return {
    async listVaults(token, signal) {
      const client = await connect(token, signal);
      // `@1password/sdk` exposes no API to identify the service account's own
      // accessor UUID, so we list accessible vaults only and show static
      // read-only guidance in Settings instead of inspecting other accessors.
      const overviews = await client.vaults.list({ decryptDetails: true });
      live(signal);
      return overviews.map((overview) => ({
        id: overview.id,
        name: overview.title || overview.id,
      }));
    },

    async listItems(token, vaultId, signal) {
      const client = await connect(token, signal);
      const items = await client.items.list(vaultId);
      live(signal);
      return items.map((item) => ({
        id: item.id,
        title: item.title || item.id,
        category: String(item.category),
        ...(item.updatedAt instanceof Date ? { updatedAt: item.updatedAt.getTime() } : {}),
      }));
    },

    async getItemFields(token, vaultId, itemId, signal) {
      // `items.get` is the SDK's only way to name an item's fields, and it loads their
      // values with it, so an own account never browses fields: it links by reference.
      if (mode === "desktop") throw new Error("Link an own-account item by its reference.");
      const client = await connect(token, signal);
      const [vault, item] = await Promise.all([
        client.vaults.getOverview(vaultId).catch(() => undefined),
        client.items.get(vaultId, itemId),
      ]);
      live(signal);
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

    async readFieldValue(token, vaultId, itemId, fieldId, sectionId, signal) {
      const client = await connect(token, signal);
      // Names first: the value is read last and returned at once, so no metadata wait can
      // outlast it, and nothing starts once the caller stopped waiting.
      const [vault, overviews] = await Promise.all([
        client.vaults.getOverview(vaultId).catch(() => undefined),
        client.items.list(vaultId).catch(() => []),
      ]);
      live(signal);
      const overview = overviews.find((one) => one.id === itemId);
      // Resolves the one field's reference, so no sibling field of the item is read here.
      const reference = ["op:/", vaultId, itemId, ...(sectionId ? [sectionId] : []), fieldId]
        .map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
        .join("/");
      const value = await client.secrets.resolve(reference).catch(() => undefined);
      if (signal?.aborted || typeof value !== "string" || value.length === 0) return undefined;
      return {
        value: Buffer.from(value, "utf8"),
        vaultName: vault?.title || vaultId,
        itemName: overview?.title || itemId,
        ...(overview?.updatedAt instanceof Date
          ? { itemUpdatedAt: overview.updatedAt.getTime() }
          : {}),
      };
    },
  };
}
