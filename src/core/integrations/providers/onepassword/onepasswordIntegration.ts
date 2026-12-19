import { randomUUID } from "node:crypto";
import type { ForgeSignInState } from "@shared/forges";
import type { IntegrationView } from "@shared/integrations";
import type { BrokerInput, SecretBroker } from "../../../secrets/brokers";
import { canonical, sha256 } from "../../../secrets/custody";
import type { LinkedSecretSource } from "../../../secrets/linkedSource";
import type { IntegrationBinding } from "../../binding";
import type { IntegrationKeys } from "../../secrets";
import {
  type OnePasswordClient,
  type OnePasswordFieldValue,
  type OnePasswordItemFields,
  type OnePasswordItemSummary,
  type OnePasswordVault,
  parseSecretReference,
} from "./client";
import { type OnePasswordRecord, OnePasswordStore } from "./store";

export const ONEPASSWORD_ID = "onepassword";
export const ONEPASSWORD_BROKER = "onepassword-service-account";
// i18n-exempt: internal broker label and product name
const KEY_LABEL = "1Password service account";
// i18n-exempt: product name
const DESTINATION = "1Password";

function noSecretsError(): Error {
  return new Error(
    "1Password keeps its service account token in Secrets, which this computer does not offer.",
  );
}

function notConnectedError(): Error {
  return new Error(
    "1Password is not connected. Connect a service account in Settings -> Integrations.",
  );
}

type BrokerOp =
  | { op: "list-vaults"; keyRef: string }
  | { op: "list-items"; keyRef: string; vaultId: string }
  | { op: "get-item-fields"; keyRef: string; vaultId: string; itemId: string }
  | { op: "read-field"; keyRef: string; vaultId: string; itemId: string; fieldId: string };

function parseBrokerOp(input: BrokerInput): BrokerOp | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const { op, keyRef, vaultId, itemId, fieldId } = input as Record<string, unknown>;
  if (typeof keyRef !== "string" || keyRef.length === 0) return undefined;
  if (op === "list-vaults") return { op, keyRef };
  if (op === "list-items" && typeof vaultId === "string" && vaultId.length > 0)
    return { op, keyRef, vaultId };
  if (
    op === "get-item-fields" &&
    typeof vaultId === "string" &&
    vaultId.length > 0 &&
    typeof itemId === "string" &&
    itemId.length > 0
  )
    return { op, keyRef, vaultId, itemId };
  if (
    op === "read-field" &&
    typeof vaultId === "string" &&
    vaultId.length > 0 &&
    typeof itemId === "string" &&
    itemId.length > 0 &&
    typeof fieldId === "string" &&
    fieldId.length > 0
  )
    return { op, keyRef, vaultId, itemId, fieldId };
  return undefined;
}

export type OnePasswordStatus = {
  connected: boolean;
  connection?: string;
  vaults: OnePasswordVault[];
  multiVault: boolean;
  health?: ForgeSignInState;
};

export type ResolvedOnePasswordTarget = {
  connection: string;
  vaultId: string;
  vaultName: string;
  itemId: string;
  itemName: string;
  fieldId: string;
  fieldName: string;
  sectionId?: string;
  sectionName?: string;
};

export type OnePasswordBinding = IntegrationBinding & {
  connect(token: Buffer): Promise<OnePasswordStatus>;
  replaceToken(token: Buffer): Promise<OnePasswordStatus>;
  status(): OnePasswordStatus;
  listVaults(): Promise<OnePasswordVault[]>;
  listItems(vaultId: string): Promise<OnePasswordItemSummary[]>;
  getItemFields(vaultId: string, itemId: string): Promise<OnePasswordItemFields>;
  resolveReference(reference: string): Promise<ResolvedOnePasswordTarget>;
  verifyTarget(target: {
    vaultId: string;
    itemId: string;
    fieldId: string;
  }): Promise<ResolvedOnePasswordTarget>;
  readonly linkedSource: LinkedSecretSource;
};

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * 1Password as an Integrations kind with no agent actions.
 * The service account token is kept as a hidden Secrets entry and used only
 * through a `signIn` broker inside Infinitary's own process. Linked credentials
 * are read live at use time via `linkedSource`, never cached.
 */
export function onePasswordIntegration(options: {
  root: string;
  keys: IntegrationKeys;
  client: OnePasswordClient;
  connectionRef: () => string | undefined;
  isPaused?: () => boolean;
  forgetLinks: (connection: string) => Promise<string[]>;
  /** A new connection is ready: links a restore brought here read through it from now on. */
  rejoinLinks?: () => Promise<void>;
  changed: () => void;
  now?: () => number;
}): OnePasswordBinding {
  const store = new OnePasswordStore(options.root);
  const now = options.now ?? Date.now;
  let health: ForgeSignInState = "ok";
  let disconnecting = false;
  let epoch = 0;

  function activeRecord(): OnePasswordRecord | undefined {
    return disconnecting ? undefined : store.read();
  }

  const broker: SecretBroker = {
    id: ONEPASSWORD_BROKER,
    signIn: true,
    async prepare(input) {
      const parsed = parseBrokerOp(input);
      if (!parsed) return undefined;
      return {
        facts: {
          broker: ONEPASSWORD_BROKER,
          label: KEY_LABEL,
          destination: DESTINATION,
          operation: parsed.op,
          inputDigest: sha256(canonical(parsed)),
          read: true,
          // i18n-exempt: internal broker fact description
          result: parsed.op === "read-field" ? "Live linked credential" : "1Password metadata",
          secrets: { token: parsed.keyRef },
        },
        async run(values) {
          const token = values.token;
          if (!token || token.length === 0) throw new Error("Missing 1Password token.");
          if (parsed.op === "list-vaults") return options.client.listVaults(token);
          if (parsed.op === "list-items") return options.client.listItems(token, parsed.vaultId);
          if (parsed.op === "get-item-fields")
            return options.client.getItemFields(token, parsed.vaultId, parsed.itemId);
          return options.client.readFieldValue(
            token,
            parsed.vaultId,
            parsed.itemId,
            parsed.fieldId,
          );
        },
      };
    },
  };
  options.keys.registerBroker(broker);

  async function runBroker<T>(op: BrokerOp, reason: string): Promise<T> {
    const used = await options.keys.use({
      id: `op-${op.op}-${randomUUID()}`,
      broker: ONEPASSWORD_BROKER,
      reason,
      input: op,
    });
    if (used.state !== "completed") {
      throw new Error("Could not reach 1Password with the service account token.");
    }
    return used.result as T;
  }

  function currentRecord(): OnePasswordRecord {
    const record = activeRecord();
    if (!record) throw notConnectedError();
    return record;
  }

  function assertNotPaused(): void {
    if (options.isPaused?.()) {
      throw new Error("1Password is paused. Resume it in Settings -> Integrations first.");
    }
  }

  function status(): OnePasswordStatus {
    const record = activeRecord();
    if (!record) {
      return { connected: false, vaults: [], multiVault: false };
    }
    const connection = options.connectionRef();
    return {
      connected: true,
      ...(connection ? { connection } : {}),
      vaults: record.vaults,
      multiVault: record.multiVault,
      health,
    };
  }

  async function validateAndSave(
    token: Buffer,
    replaceExisting: boolean,
  ): Promise<OnePasswordStatus> {
    if (!options.keys.shown()) throw noSecretsError();
    if (disconnecting) throw notConnectedError();
    if (token.length === 0) throw new Error("Paste a 1Password service account token.");
    const startEpoch = epoch;
    const existing = activeRecord();
    if (replaceExisting && !existing) throw notConnectedError();
    if (!replaceExisting && existing) {
      throw new Error("1Password is already connected. Replace its token instead.");
    }
    const copy = Buffer.from(token);
    let keyRef: string | undefined;
    try {
      keyRef = await options.keys.keepHidden({ label: KEY_LABEL, value: copy });
    } finally {
      copy.fill(0);
    }
    if (!keyRef) {
      throw new Error(
        "Secrets is locked or unavailable. Unlock or set it up in Settings -> Secrets first.",
      );
    }
    if (disconnecting || epoch !== startEpoch) {
      await options.keys.forgetHidden(keyRef).catch(() => {});
      throw notConnectedError();
    }
    let vaults: OnePasswordVault[];
    try {
      vaults = await runBroker<OnePasswordVault[]>(
        { op: "list-vaults", keyRef },
        // i18n-exempt: internal broker audit reason
        "Verify 1Password service account and list vaults",
      );
    } catch (error) {
      await options.keys.forgetHidden(keyRef).catch(() => {});
      throw error instanceof Error
        ? error
        : new Error("Could not verify the 1Password service account token.");
    }
    if (disconnecting || epoch !== startEpoch) {
      await options.keys.forgetHidden(keyRef).catch(() => {});
      throw notConnectedError();
    }
    const multiVault = vaults.length > 1;
    store.write({
      keyRef,
      connectedAt: existing?.connectedAt ?? now(),
      vaults,
      multiVault,
    });
    if (existing && existing.keyRef !== keyRef) {
      await options.keys.forgetHidden(existing.keyRef).catch(() => {});
    }
    health = "ok";
    // The connection's reference exists only once the service has seen this change.
    options.changed();
    if (!existing) await options.rejoinLinks?.();
    return status();
  }

  const linkedSource: LinkedSecretSource = {
    id: "onepassword",
    hasConnection(connection) {
      return !disconnecting && Boolean(activeRecord()) && options.connectionRef() === connection;
    },
    connection: () => (!disconnecting && activeRecord() ? options.connectionRef() : undefined),
    async read(target) {
      if (options.isPaused?.()) return undefined;
      const startEpoch = epoch;
      const record = activeRecord();
      const connection = options.connectionRef();
      if (!record || !connection || target.connection !== connection) return undefined;
      try {
        const result = await runBroker<OnePasswordFieldValue | undefined>(
          {
            op: "read-field",
            keyRef: record.keyRef,
            vaultId: target.vaultId,
            itemId: target.itemId,
            fieldId: target.fieldId,
          },
          // i18n-exempt: internal broker audit reason
          "Read linked 1Password credential for an approved run",
        );
        if (!result || !Buffer.isBuffer(result.value) || result.value.length === 0)
          return undefined;
        if (disconnecting || epoch !== startEpoch) {
          result.value.fill(0);
          return undefined;
        }
        health = "ok";
        return result;
      } catch {
        return undefined;
      }
    },
  };

  async function listVaults(): Promise<OnePasswordVault[]> {
    assertNotPaused();
    const record = activeRecord();
    if (!record) return [];
    return runBroker<OnePasswordVault[]>(
      { op: "list-vaults", keyRef: record.keyRef },
      // i18n-exempt: internal broker audit reason
      "List 1Password vaults for linking",
    );
  }

  async function listItems(vaultId: string): Promise<OnePasswordItemSummary[]> {
    assertNotPaused();
    const record = currentRecord();
    return runBroker<OnePasswordItemSummary[]>(
      { op: "list-items", keyRef: record.keyRef, vaultId },
      // i18n-exempt: internal broker audit reason
      "List 1Password items for linking",
    );
  }

  async function getItemFields(vaultId: string, itemId: string): Promise<OnePasswordItemFields> {
    assertNotPaused();
    const record = currentRecord();
    return runBroker<OnePasswordItemFields>(
      { op: "get-item-fields", keyRef: record.keyRef, vaultId, itemId },
      // i18n-exempt: internal broker audit reason
      "List 1Password item fields for linking",
    );
  }

  async function verifyTarget(target: {
    vaultId: string;
    itemId: string;
    fieldId: string;
  }): Promise<ResolvedOnePasswordTarget> {
    assertNotPaused();
    if (disconnecting) throw notConnectedError();
    const connection = options.connectionRef();
    if (!connection) throw notConnectedError();
    const details = await getItemFields(target.vaultId, target.itemId);
    const field = details.fields.find((f) => f.id === target.fieldId);
    if (!field)
      throw new Error(`No field matched "${target.fieldId}" on item "${details.itemName}".`);
    return {
      connection,
      vaultId: details.vaultId,
      vaultName: details.vaultName,
      itemId: details.itemId,
      itemName: details.itemName,
      fieldId: field.id,
      fieldName: field.label,
      ...(field.sectionId ? { sectionId: field.sectionId } : {}),
      ...(field.sectionName ? { sectionName: field.sectionName } : {}),
    };
  }

  async function resolveReference(reference: string): Promise<ResolvedOnePasswordTarget> {
    assertNotPaused();
    const parsed = parseSecretReference(reference);
    if (!parsed) {
      throw new Error("Paste a 1Password secret reference like op://Vault/Item/field.");
    }
    if (disconnecting) throw notConnectedError();
    const connection = options.connectionRef();
    if (!connection) throw notConnectedError();
    const vaults = await listVaults();
    const vault = vaults.find((v) => v.id === parsed.vault || sameName(v.name, parsed.vault));
    if (!vault) throw new Error(`No accessible 1Password vault matched "${parsed.vault}".`);
    const items = await listItems(vault.id);
    const item = items.find((i) => i.id === parsed.item || sameName(i.title, parsed.item));
    if (!item) throw new Error(`No item matched "${parsed.item}" in vault "${vault.name}".`);
    const details = await getItemFields(vault.id, item.id);
    const field = details.fields.find((f) => {
      if (parsed.section) {
        const sectionMatches =
          f.sectionId === parsed.section ||
          (f.sectionName !== undefined && sameName(f.sectionName, parsed.section));
        if (!sectionMatches) return false;
      }
      return f.id === parsed.field || sameName(f.label, parsed.field);
    });
    if (!field) throw new Error(`No field matched "${parsed.field}" on item "${item.title}".`);
    return {
      connection,
      vaultId: vault.id,
      vaultName: vault.name,
      itemId: item.id,
      itemName: item.title,
      fieldId: field.id,
      fieldName: field.label,
      ...(field.sectionId ? { sectionId: field.sectionId } : {}),
      ...(field.sectionName ? { sectionName: field.sectionName } : {}),
    };
  }

  const binding: OnePasswordBinding = {
    kind: "onepassword",
    // i18n-exempt: product name
    identity: { id: ONEPASSWORD_ID, name: DESTINATION },
    connections() {
      const record = activeRecord();
      if (!record) return [];
      return [
        {
          id: ONEPASSWORD_ID,
          kind: "onepassword",
          name: DESTINATION,
          account: null,
          health,
          actions: [],
          events: [],
          onepassword: {
            vaults: record.vaults,
            multiVault: record.multiVault,
          },
        },
      ];
    },
    async check(id) {
      if (id !== ONEPASSWORD_ID) return;
      const startEpoch = epoch;
      const record = activeRecord();
      if (!record) {
        if (disconnecting || epoch !== startEpoch) return;
        health = "needs_reauth";
        options.changed();
        return;
      }
      try {
        const vaults = await runBroker<OnePasswordVault[]>(
          { op: "list-vaults", keyRef: record.keyRef },
          // i18n-exempt: internal broker audit reason
          "Check 1Password service account",
        );
        if (disconnecting || epoch !== startEpoch) return;
        const multiVault = vaults.length > 1;
        store.write({ ...record, vaults, multiVault });
        health = "ok";
        options.changed();
      } catch {
        if (disconnecting || epoch !== startEpoch) return;
        health = "needs_reauth";
        options.changed();
      }
    },
    async call() {
      return {
        // i18n-exempt: refusal served to the agent, which reads English
        text: "1Password has no agent actions. Link items in Settings -> Secrets instead.",
        refused: "refused",
      };
    },
    async remove(id, ref) {
      if (id !== ONEPASSWORD_ID) return;
      const record = store.read();
      const connection = ref ?? options.connectionRef();
      disconnecting = true;
      epoch += 1;
      try {
        if (connection) {
          await options.forgetLinks(connection).catch(() => {});
        }
        if (record) {
          await options.keys.forgetHidden(record.keyRef).catch(() => {});
        }
        store.clear();
        health = "ok";
      } finally {
        disconnecting = false;
        options.changed();
      }
    },
    connect: (token) => validateAndSave(token, false),
    replaceToken: (token) => validateAndSave(token, true),
    status,
    listVaults,
    listItems,
    getItemFields,
    resolveReference,
    verifyTarget,
    linkedSource,
  };

  return binding;
}

export type OnePasswordIntegrationView = NonNullable<IntegrationView["onepassword"]>;
