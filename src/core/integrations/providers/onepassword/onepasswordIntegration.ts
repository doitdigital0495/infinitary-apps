import { randomUUID } from "node:crypto";
import type { ForgeSignInState } from "@shared/forges";
import type { IntegrationView } from "@shared/integrations";
import type { BrokerInput, SecretBroker } from "../../../secrets/brokers";
import { canonical, sha256 } from "../../../secrets/custody";
import { type LinkedSecretSource, LinkedSecretUnavailable } from "../../../secrets/linkedSource";
import { SECRET_REQUEST_LIFETIME_MS } from "../../../secrets/requests";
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
import { type OnePasswordDesktopState, onePasswordDesktopState } from "./desktopSupport";
import { type OnePasswordMode, type OnePasswordRecord, OnePasswordStore } from "./store";

export const ONEPASSWORD_ID = "onepassword";
export const ONEPASSWORD_BROKER = "onepassword-service-account";
export const ONEPASSWORD_DESKTOP_BROKER = "onepassword-desktop";
// i18n-exempt: internal broker label and product name
const KEY_LABEL = "1Password service account";
// i18n-exempt: internal broker label and product name
const DESKTOP_KEY_LABEL = "1Password account";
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

type BrokerOp = BrokerOpKind & { waitId?: string };
type BrokerOpKind =
  | { op: "list-vaults"; keyRef: string }
  | { op: "list-items"; keyRef: string; vaultId: string }
  | { op: "get-item-fields"; keyRef: string; vaultId: string; itemId: string }
  | {
      op: "read-field";
      keyRef: string;
      vaultId: string;
      itemId: string;
      fieldId: string;
      sectionId?: string;
    };

function parseBrokerOp(input: BrokerInput): BrokerOp | undefined {
  const op = parseBrokerOpKind(input);
  const { waitId } = (input ?? {}) as Record<string, unknown>;
  return op && typeof waitId === "string" && waitId.length > 0 ? { ...op, waitId } : op;
}

function parseBrokerOpKind(input: BrokerInput): BrokerOpKind | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const { op, keyRef, vaultId, itemId, fieldId, sectionId } = input as Record<string, unknown>;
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
    return {
      op,
      keyRef,
      vaultId,
      itemId,
      fieldId,
      ...(typeof sectionId === "string" && sectionId.length > 0 ? { sectionId } : {}),
    };
  return undefined;
}

/** Words a person reads in Settings when a picker call waited on 1Password's prompt for good. */
function promptWaitedWords(where: string, minutes: number): string {
  // i18n-exempt: error text, in English like the other errors thrown here
  return `1Password did not answer on ${where} within ${minutes} minutes. Open the 1Password app on ${where}, approve Infinitary's request, then try again.`;
}

/** A desktop call whose prompt got no answer in time. */
class PromptTimedOut extends Error {}

function unavailableDesktopWords(state: Exclude<OnePasswordDesktopState, "available">): string {
  if (state === "deferred")
    // i18n-exempt: error text, in English like the other errors thrown here
    return "Linking your own 1Password account is not offered yet. Use a service account instead.";
  // i18n-exempt: error text, in English like the other errors thrown here
  return state === "no-app"
    ? "The 1Password app is not installed on the computer that keeps Secrets. Use a service account instead."
    : "The computer that keeps Secrets has no screen for 1Password's approval prompt. Use a service account instead.";
}

export type OnePasswordStatus = {
  connected: boolean;
  mode?: OnePasswordMode;
  account?: string;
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
  /** Link the person's own account through 1Password's app; 1Password's prompt is the sign-in. */
  connectDesktop(accountName: string): Promise<OnePasswordStatus>;
  /** Whether 1Password's app and a screen for its prompt are on this computer. */
  desktopSupport(): Promise<{ state: OnePasswordDesktopState; computer: string }>;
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
    fieldName?: string;
    sectionId?: string;
    sectionName?: string;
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
  /** The client for the own-account sign-in; absent where it is not offered. */
  desktopClient?: OnePasswordClient;
  /** The computer that keeps Secrets, by its name, for words about where 1Password waits. */
  computerName?: () => string;
  desktopState?: () => OnePasswordDesktopState | Promise<OnePasswordDesktopState>;
  /** Whether a person's own session has a screen for 1Password's prompt (Linux only). */
  screen?: () => Promise<boolean>;
  /** How long a desktop call waits on 1Password's prompt; the request lifetime by default. */
  promptMs?: number;
  connectionRef: () => string | undefined;
  isPaused?: () => boolean;
  forgetLinks: (connection: string) => Promise<string[]>;
  /** A new connection is ready: links a restore brought here read through it from now on. */
  rejoinLinks?: () => Promise<void>;
  changed: () => void;
  now?: () => number;
}): OnePasswordBinding {
  const store = new OnePasswordStore(options.root);
  const promptMs = options.promptMs ?? SECRET_REQUEST_LIFETIME_MS;
  // i18n-exempt: stands in for a computer name inside error text
  const computer = () => options.computerName?.() ?? "the computer that keeps Secrets";
  const desktopState =
    options.desktopState ??
    (() => onePasswordDesktopState({ ...(options.screen ? { screen: options.screen } : {}) }));
  const clientFor = (mode: OnePasswordMode): OnePasswordClient => {
    if (mode === "service-account") return options.client;
    if (!options.desktopClient) throw new Error("1Password's own-account sign-in is not offered.");
    return options.desktopClient;
  };

  /**
   * A desktop call waits on 1Password's own prompt, which a person may never
   * answer: after `promptMs` the call is aborted, so it starts no further SDK
   * call and drops what 1Password gives later, and the use fails as timed out.
   * `waitId` names the use, since a failed broker run carries no reason of its own.
   */
  const timedOut = new Set<string>();
  /** Calls waiting on the prompt: Disconnect ends each at once, since a native wait never settles on abort. */
  const inflight = new Set<() => void>();
  function withPromptLimit<T>(
    waitId: string | undefined,
    call: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const abort = new AbortController();
    return new Promise((resolve, reject) => {
      let settled = false;
      const end = () => {
        if (settled) return;
        settled = true;
        abort.abort();
        clearTimeout(timer);
        inflight.delete(end);
        reject(notConnectedError());
      };
      inflight.add(end);
      const timer = setTimeout(() => {
        settled = true;
        abort.abort();
        inflight.delete(end);
        if (waitId) timedOut.add(waitId);
        reject(new PromptTimedOut());
      }, promptMs);
      call(abort.signal).then(
        (value) => {
          clearTimeout(timer);
          inflight.delete(end);
          if (settled) {
            const late = value as { value?: unknown } | undefined;
            if (late && Buffer.isBuffer(late.value)) late.value.fill(0);
            return;
          }
          settled = true;
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          inflight.delete(end);
          if (!settled) {
            settled = true;
            reject(error);
          }
        },
      );
    });
  }
  const now = options.now ?? Date.now;
  let health: ForgeSignInState = "ok";
  let disconnecting = false;
  let epoch = 0;

  function activeRecord(): OnePasswordRecord | undefined {
    return disconnecting ? undefined : store.read();
  }

  function brokerFor(mode: OnePasswordMode): SecretBroker {
    const desktop = mode === "desktop";
    return {
      id: desktop ? ONEPASSWORD_DESKTOP_BROKER : ONEPASSWORD_BROKER,
      signIn: true,
      async prepare(input) {
        const parsed = parseBrokerOp(input);
        if (!parsed) return undefined;
        return {
          facts: {
            broker: desktop ? ONEPASSWORD_DESKTOP_BROKER : ONEPASSWORD_BROKER,
            label: desktop ? DESKTOP_KEY_LABEL : KEY_LABEL,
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
            if (!token || token.length === 0) throw new Error("Missing 1Password credential.");
            const client = clientFor(mode);
            const call = (signal?: AbortSignal): Promise<unknown> => {
              if (parsed.op === "list-vaults") return client.listVaults(token, signal);
              if (parsed.op === "list-items")
                return client.listItems(token, parsed.vaultId, signal);
              if (parsed.op === "get-item-fields")
                return client.getItemFields(token, parsed.vaultId, parsed.itemId, signal);
              return client.readFieldValue(
                token,
                parsed.vaultId,
                parsed.itemId,
                parsed.fieldId,
                parsed.sectionId,
                signal,
              );
            };
            return desktop ? withPromptLimit(parsed.waitId, call) : call();
          },
        };
      },
    };
  }
  options.keys.registerBroker(brokerFor("service-account"));
  if (options.desktopClient) options.keys.registerBroker(brokerFor("desktop"));

  async function runBroker<T>(
    op: BrokerOp,
    reason: string,
    mode: OnePasswordMode = store.read()?.mode ?? "service-account",
  ): Promise<T> {
    const waitId = randomUUID();
    const used = await options.keys.use({
      id: `op-${op.op}-${waitId}`,
      broker: mode === "desktop" ? ONEPASSWORD_DESKTOP_BROKER : ONEPASSWORD_BROKER,
      reason,
      input: { ...op, waitId },
    });
    if (timedOut.delete(waitId)) throw new PromptTimedOut();
    if (used.state !== "completed") {
      throw new Error(
        mode === "desktop"
          ? "Could not reach 1Password through its app."
          : "Could not reach 1Password with the service account token.",
      );
    }
    return used.result as T;
  }

  /** A call Settings waits on: a prompt nobody answered ends with words naming where it waits. */
  async function picker<T>(op: BrokerOp, reason: string): Promise<T> {
    try {
      return await runBroker<T>(op, reason);
    } catch (error) {
      if (error instanceof PromptTimedOut) {
        throw new Error(promptWaitedWords(computer(), Math.round(promptMs / 60_000)));
      }
      throw error;
    }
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
      mode: record.mode,
      ...(record.account ? { account: record.account } : {}),
      ...(connection ? { connection } : {}),
      vaults: record.vaults,
      multiVault: record.multiVault,
      health,
    };
  }

  async function validateAndSave(
    token: Buffer,
    replaceExisting: boolean,
    mode: OnePasswordMode = "service-account",
    account?: string,
  ): Promise<OnePasswordStatus> {
    if (!options.keys.shown()) throw noSecretsError();
    if (disconnecting) throw notConnectedError();
    if (token.length === 0) {
      throw new Error(
        mode === "desktop"
          ? "Give the account name your 1Password app shows."
          : "Paste a 1Password service account token.",
      );
    }
    if (mode === "desktop") {
      if (!options.desktopClient)
        throw new Error("1Password's own-account sign-in is not offered.");
      const state = await desktopState();
      if (state !== "available") throw new Error(unavailableDesktopWords(state));
    }
    const startEpoch = epoch;
    const existing = activeRecord();
    if (replaceExisting && !existing) throw notConnectedError();
    if (replaceExisting && existing?.mode === "desktop") {
      throw new Error("Your own account has no token to replace. Disconnect it to link again.");
    }
    if (!replaceExisting && existing) {
      throw new Error("1Password is already connected. Replace its token instead.");
    }
    const copy = Buffer.from(token);
    let keyRef: string | undefined;
    try {
      keyRef = await options.keys.keepHidden({
        label: mode === "desktop" ? DESKTOP_KEY_LABEL : KEY_LABEL,
        value: copy,
      });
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
        mode === "desktop"
          ? "Verify the 1Password account and list vaults"
          : "Verify 1Password service account and list vaults",
        mode,
      );
    } catch (error) {
      await options.keys.forgetHidden(keyRef).catch(() => {});
      if (error instanceof PromptTimedOut) {
        throw new Error(promptWaitedWords(computer(), Math.round(promptMs / 60_000)));
      }
      throw error instanceof Error
        ? error
        : new Error("Could not verify the 1Password service account token.");
    }
    if (disconnecting || epoch !== startEpoch) {
      await options.keys.forgetHidden(keyRef).catch(() => {});
      throw notConnectedError();
    }
    // A desktop call can wait minutes on a prompt, long enough for another Settings window to
    // finish connecting, so the one-connection rule is checked again just before the save.
    const latest = activeRecord();
    if (replaceExisting ? latest?.keyRef !== existing?.keyRef : latest) {
      await options.keys.forgetHidden(keyRef).catch(() => {});
      throw new Error("1Password was connected from another window while this one waited.");
    }
    // An own account reaches every vault in it; Infinitary narrows that to linked items, so no
    // vault list or multi-vault warning is kept for it.
    const multiVault = mode === "service-account" && vaults.length > 1;
    store.write({
      mode,
      ...(account ? { account } : {}),
      keyRef,
      connectedAt: existing?.connectedAt ?? now(),
      vaults: mode === "desktop" ? [] : vaults,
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
            ...(target.sectionId ? { sectionId: target.sectionId } : {}),
          },
          // i18n-exempt: internal broker audit reason
          "Read linked 1Password credential for an approved run",
          record.mode,
        );
        if (!result || !Buffer.isBuffer(result.value) || result.value.length === 0)
          return undefined;
        if (disconnecting || epoch !== startEpoch) {
          result.value.fill(0);
          return undefined;
        }
        health = "ok";
        return result;
      } catch (error) {
        // The use ends unavailable and the crew is told where 1Password waits.
        if (error instanceof PromptTimedOut) {
          throw new LinkedSecretUnavailable("onepassword-prompt", computer());
        }
        return undefined;
      }
    },
  };

  async function listVaults(): Promise<OnePasswordVault[]> {
    assertNotPaused();
    const record = activeRecord();
    if (!record) return [];
    return picker<OnePasswordVault[]>(
      { op: "list-vaults", keyRef: record.keyRef },
      // i18n-exempt: internal broker audit reason
      "List 1Password vaults for linking",
    );
  }

  async function listItems(vaultId: string): Promise<OnePasswordItemSummary[]> {
    assertNotPaused();
    const record = currentRecord();
    return picker<OnePasswordItemSummary[]>(
      { op: "list-items", keyRef: record.keyRef, vaultId },
      // i18n-exempt: internal broker audit reason
      "List 1Password items for linking",
    );
  }

  async function getItemFields(vaultId: string, itemId: string): Promise<OnePasswordItemFields> {
    assertNotPaused();
    const record = currentRecord();
    if (record.mode === "desktop") {
      throw new Error(
        // i18n-exempt: error text, in English like the other errors thrown here
        "Link an item from your own account by pasting its reference, like op://Vault/Item/field.",
      );
    }
    return picker<OnePasswordItemFields>(
      { op: "get-item-fields", keyRef: record.keyRef, vaultId, itemId },
      // i18n-exempt: internal broker audit reason
      "List 1Password item fields for linking",
    );
  }

  async function verifyTarget(target: {
    vaultId: string;
    itemId: string;
    fieldId: string;
    fieldName?: string;
    sectionId?: string;
    sectionName?: string;
  }): Promise<ResolvedOnePasswordTarget> {
    assertNotPaused();
    if (disconnecting) throw notConnectedError();
    const connection = options.connectionRef();
    if (!connection) throw notConnectedError();
    if (currentRecord().mode === "desktop") {
      // Metadata only: the vault and the item exist, and the field stays as the person named it
      // (see `resolveReference`); no value is read before a use is allowed.
      const vault = (await listVaults()).find((v) => v.id === target.vaultId);
      if (!vault) throw new Error("No accessible 1Password vault matched that link.");
      const item = (await listItems(vault.id)).find((i) => i.id === target.itemId);
      if (!item) throw new Error(`No item matched that link in vault "${vault.name}".`);
      return {
        connection,
        vaultId: vault.id,
        vaultName: vault.name,
        itemId: item.id,
        itemName: item.title,
        fieldId: target.fieldId,
        fieldName: target.fieldName ?? target.fieldId,
        ...(target.sectionId ? { sectionId: target.sectionId } : {}),
        ...((target.sectionName ?? target.sectionId)
          ? { sectionName: target.sectionName ?? target.sectionId }
          : {}),
      };
    }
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
    if (currentRecord().mode === "desktop") {
      // The SDK names an item's fields only together with their values, which Infinitary
      // never loads before a use is allowed: the link keeps the field and section as pasted,
      // which 1Password resolves at each use, so a renamed field makes the use unavailable.
      return {
        connection,
        vaultId: vault.id,
        vaultName: vault.name,
        itemId: item.id,
        itemName: item.title,
        fieldId: parsed.field,
        fieldName: parsed.field,
        ...(parsed.section ? { sectionId: parsed.section, sectionName: parsed.section } : {}),
      };
    }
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
            ...(record.mode === "desktop"
              ? { mode: record.mode, ...(record.account ? { account: record.account } : {}) }
              : {}),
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
      if (record.mode === "desktop") {
        // A check never calls 1Password: that would raise its approval prompt unasked.
        health = (await desktopState()) === "available" ? "ok" : "needs_reauth";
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
      for (const end of [...inflight]) end();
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
    connectDesktop: (accountName) => {
      const name = Buffer.from(accountName.trim(), "utf8");
      return validateAndSave(name, false, "desktop", accountName.trim()).finally(() =>
        name.fill(0),
      );
    },
    desktopSupport: async () => ({
      state: options.desktopClient ? await desktopState() : "no-app",
      computer: computer(),
    }),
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
