import { readFileSync } from "node:fs";

export type OnePasswordVault = {
  id: string;
  name: string;
};

export type OnePasswordItemSummary = {
  id: string;
  title: string;
  category?: string;
  updatedAt?: number;
};

export type OnePasswordFieldSummary = {
  id: string;
  label: string;
  type?: string;
  sectionId?: string;
  sectionName?: string;
};

export type OnePasswordItemFields = {
  vaultId: string;
  vaultName: string;
  itemId: string;
  itemName: string;
  updatedAt?: number;
  fields: OnePasswordFieldSummary[];
};

export type OnePasswordFieldValue = {
  /** Live credential bytes; caller zero-fills after delivery. */
  value: Buffer;
  vaultName?: string;
  itemName?: string;
  itemUpdatedAt?: number;
};

/**
 * `signal` aborts when the caller stopped waiting: a call that was held up (1Password's
 * own prompt) starts no further SDK call once it is aborted and drops what it read.
 */
export type OnePasswordClient = {
  listVaults(token: Buffer, signal?: AbortSignal): Promise<OnePasswordVault[]>;
  listItems(
    token: Buffer,
    vaultId: string,
    signal?: AbortSignal,
  ): Promise<OnePasswordItemSummary[]>;
  getItemFields(
    token: Buffer,
    vaultId: string,
    itemId: string,
    signal?: AbortSignal,
  ): Promise<OnePasswordItemFields>;
  /**
   * Reads exactly one field, by its id or, for a linked field pasted as a reference,
   * its name, inside `sectionId` when given. No sibling field is read.
   */
  readFieldValue(
    token: Buffer,
    vaultId: string,
    itemId: string,
    fieldId: string,
    sectionId?: string,
    signal?: AbortSignal,
  ): Promise<OnePasswordFieldValue | undefined>;
};

export type ParsedSecretReference = {
  vault: string;
  item: string;
  section?: string;
  field: string;
};

/**
 * Parses a 1Password secret reference (`op://vault/item/field` or
 * `op://vault/item/section/field`). Strips any query string or surrounding
 * whitespace; returns undefined for anything else.
 */
export function parseSecretReference(input: string): ParsedSecretReference | undefined {
  const trimmed = input.trim();
  if (!trimmed.startsWith("op://")) return undefined;
  const withoutScheme = trimmed.slice("op://".length);
  const pathOnly = withoutScheme.split("?")[0] ?? "";
  const rawParts = pathOnly.split("/").map((part) => part.trim());
  if (rawParts.some((part) => part.length === 0)) return undefined;
  if (rawParts.length === 3) {
    const [vault, item, field] = rawParts as [string, string, string];
    return { vault, item, field };
  }
  if (rawParts.length === 4) {
    const [vault, item, section, field] = rawParts as [string, string, string, string];
    return { vault, item, section, field };
  }
  return undefined;
}

/** Shape of the JSON file read by `standInOnePasswordClient` in unpackaged E2E runs. */
export type StandInOnePasswordData = {
  token: string;
  /**
   * The own-account sign-in: calls made with this account name read the same
   * vaults. `prompt: "hang"` never answers, like a 1Password prompt nobody
   * approves; any other value answers at once.
   */
  desktop?: { account: string; prompt?: "hang" };
  vaults: Array<{
    id: string;
    name: string;
    items: Array<{
      id: string;
      title: string;
      category?: string;
      updatedAt?: number;
      fields: Array<{
        id: string;
        label: string;
        type?: string;
        sectionId?: string;
        sectionName?: string;
        value: string;
      }>;
    }>;
  }>;
};

/**
 * File-backed stand-in 1Password client for unpackaged E2E journeys
 * (`INFINITARY_STAND_IN_ONEPASSWORD`). Reads the file live on every call so
 * tests can rotate values or rename items with zero caching. Never enabled in
 * packaged builds.
 */
export function standInOnePasswordClient(
  filePath: string,
  mode: "service-account" | "desktop" = "service-account",
): OnePasswordClient {
  const readAuthorized = (token: Buffer): StandInOnePasswordData => {
    const data = JSON.parse(readFileSync(filePath, "utf8")) as StandInOnePasswordData;
    const expected = Buffer.from(
      mode === "desktop" ? (data.desktop?.account ?? "") : data.token,
      "utf8",
    );
    try {
      if (expected.length !== token.length || !expected.equals(token)) {
        throw new Error("Invalid 1Password service account token.");
      }
      return data;
    } finally {
      expected.fill(0);
    }
  };

  const prompt = async (token: Buffer): Promise<StandInOnePasswordData> => {
    const data = readAuthorized(token);
    if (mode === "desktop" && data.desktop?.prompt === "hang") await new Promise<never>(() => {});
    return data;
  };

  return {
    async listVaults(token) {
      const data = await prompt(token);
      return data.vaults.map(({ id, name }) => ({ id, name }));
    },
    async listItems(token, vaultId) {
      const data = await prompt(token);
      const vault = data.vaults.find((v) => v.id === vaultId);
      if (!vault) throw new Error("1Password vault not found.");
      return vault.items.map(({ id, title, category, updatedAt }) => ({
        id,
        title,
        ...(category !== undefined ? { category } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      }));
    },
    async getItemFields(token, vaultId, itemId) {
      const data = await prompt(token);
      const vault = data.vaults.find((v) => v.id === vaultId);
      const item = vault?.items.find((i) => i.id === itemId);
      if (!vault || !item) throw new Error("1Password item not found.");
      return {
        vaultId: vault.id,
        vaultName: vault.name,
        itemId: item.id,
        itemName: item.title,
        ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
        fields: item.fields.map(({ id, label, type, sectionId, sectionName }) => ({
          id,
          label,
          ...(type !== undefined ? { type } : {}),
          ...(sectionId !== undefined ? { sectionId } : {}),
          ...(sectionName !== undefined ? { sectionName } : {}),
        })),
      };
    },
    async readFieldValue(token, vaultId, itemId, fieldId, sectionId) {
      const data = await prompt(token);
      const vault = data.vaults.find((v) => v.id === vaultId);
      const item = vault?.items.find((i) => i.id === itemId);
      const field = item?.fields.find(
        (f) =>
          (f.id === fieldId || f.label === fieldId) && (!sectionId || f.sectionId === sectionId),
      );
      if (!vault || !item || !field) return undefined;
      return {
        value: Buffer.from(field.value, "utf8"),
        vaultName: vault.name,
        itemName: item.title,
        ...(item.updatedAt !== undefined ? { itemUpdatedAt: item.updatedAt } : {}),
      };
    },
  };
}
