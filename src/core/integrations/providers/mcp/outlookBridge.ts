import { randomUUID } from "node:crypto";
import { ProtocolError } from "@modelcontextprotocol/client";
import * as m from "@shared/i18n/messages.generated";
import {
  isOutlookRuns,
  type OutlookAccess,
  type OutlookRunsConfig,
  type OutlookToolName,
  outlookPermissionWords,
  parseOutlookRuns,
} from "@shared/outlook";
import type { HostChildSpawner } from "../../../host";
import { type HttpCredential, httpSecretBroker } from "../../../secrets/httpBroker";
import type { SignInReturnTo } from "../../../signInReturns";
import { IntegrationOutcomeUnknown, type IntegrationSignInHandle } from "../../binding";
import { type IntegrationKeys, REDACTED } from "../../secrets";
import {
  executeOutlookGraph,
  OutlookGraphError,
  OutlookInvalidInputError,
  OutlookUnauthorizedError,
  verifyOutlookMailboxAccess,
} from "./outlookGraph";
import type { OutlookBridgeErrorCode } from "./outlookProtocol";
import {
  OUTLOOK_SIGN_IN_TIMEOUT_MS,
  OutlookSignInError,
  outlookAuthorityOf,
  parseOutlookTokenBody,
  signInToOutlook,
} from "./outlookSignIn";
import { type OutlookSavedSignIn, OutlookSignInStore } from "./outlookStore";
import { OutlookChildTransport } from "./outlookTransport";

/**
 * Trusted host-side coordinator for built-in local Outlook
 * connections (`docs/integrations.md`, "Outlook"):
 *
 * - Owns `outlook-sign-ins.json` (non-secret metadata only) and in-memory
 *   access tokens.
 * - Keeps each connection's refresh token in a hidden Secrets entry and
 *   rotates it in place through a `signIn: true` Secrets HTTP broker.
 * - Executes fixed Microsoft Graph v1.0 operations for bound MCP child
 *   processes without ever handing tokens to the child.
 * - Redacts every in-memory access token from answers and errors.
 */

const OUTLOOK_SIGN_IN_BROKER = "outlook-sign-in";
const RENEW_EARLY_MS = 30_000;

export type OutlookPendingSignIn = {
  record: OutlookSavedSignIn;
  token: string;
};

export type OutlookBridgeOptions = {
  root: string;
  keys?: IntegrationKeys;
  open?: (url: string, to: SignInReturnTo) => Promise<void>;
  spawner?: HostChildSpawner;
  now: () => number;
  authBaseUrl?: string;
  graphBaseUrl?: string;
  fetch?: typeof fetch;
  loopbackPort?: number;
  nameOf: (id: string) => string;
  /** The row's saved `runs` line, which names the shared mailboxes its actions may reach. */
  runsOf?: (id: string) => string | undefined;
  setHealth: (id: string, health: "ok" | "needs_reauth" | "unavailable") => void;
  onSignedOut: (id: string) => Error;
  isSignedOutError: (error: unknown) => boolean;
  onConnectError: (message: string) => Error;
};

/** Extract a structured Outlook bridge error code from an MCP JSON-RPC error, if present. */
export function outlookErrorCode(error: unknown): OutlookBridgeErrorCode | undefined {
  if (!ProtocolError.isInstance(error)) return undefined;
  const data = error.data as { outlookCode?: unknown } | undefined;
  const code = data?.outlookCode;
  if (
    code === "invalid" ||
    code === "refused" ||
    code === "signed_out" ||
    code === "unavailable" ||
    code === "outcome_unknown"
  ) {
    return code;
  }
  return undefined;
}

export class OutlookSecretsLockedError extends Error {}

export class OutlookBridge {
  private readonly store: OutlookSignInStore;
  private readonly launched: OutlookSavedSignIn[] | undefined;
  private signIns: OutlookSavedSignIn[];
  private leftUnreadable = false;
  private readonly pending = new Map<string, OutlookSavedSignIn>();
  private readonly access = new Map<string, { token: string; expiresAt: number }>();
  private readonly renewing = new Map<string, Promise<void>>();
  private brokerRegistered = false;

  constructor(private readonly options: OutlookBridgeOptions) {
    this.store = new OutlookSignInStore(options.root);
    this.launched = this.store.read();
    this.signIns = this.launched ?? [];
  }

  private saveSignIns(next: OutlookSavedSignIn[]): void {
    this.signIns = next;
    if (this.launched !== undefined) {
      this.store.write(this.signIns);
      return;
    }
    if (!this.leftUnreadable) {
      this.leftUnreadable = true;
      console.warn(
        "[integrations] the Outlook sign-ins file could not be read; leaving it as it is",
      );
    }
  }

  signInOf(id: string): OutlookSavedSignIn | undefined {
    return this.pending.get(id) ?? this.signIns.find((entry) => entry.id === id);
  }

  savedSignInOf(id: string): OutlookSavedSignIn | undefined {
    return this.signIns.find((entry) => entry.id === id);
  }

  accountOf(id: string): string | null {
    return this.savedSignInOf(id)?.account ?? null;
  }

  /** What the row's recorded sign-in lets its actions reach; nothing before it has one. */
  rowFacts(id: string): Pick<OutlookAccess, "mailboxType" | "scopes" | "areas"> {
    const signIn = this.signInOf(id);
    return {
      mailboxType: signIn?.mailboxType ?? "work",
      scopes: signIn?.scopes ?? [],
      areas: parseOutlookRuns(this.options.runsOf?.(id))?.areas ?? [],
    };
  }

  hasSignIn(id: string): boolean {
    return this.savedSignInOf(id) !== undefined;
  }

  redact(text: string): string {
    let out = text;
    for (const { token } of this.access.values()) {
      if (token) out = out.split(token).join(REDACTED);
    }
    return out;
  }

  private registerBroker(keys: IntegrationKeys): void {
    if (this.brokerRegistered) return;
    this.brokerRegistered = true;
    keys.registerBroker(
      httpSecretBroker({
        id: OUTLOOK_SIGN_IN_BROKER,
        // i18n-exempt: broker label shown in Secrets logs
        label: "Outlook sign-in",
        signIn: true,
        resolve: (input) => {
          if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
          const { server: id, op } = input as { server?: unknown; op?: unknown };
          if (typeof id !== "string" || op !== "renew") return undefined;
          const signIn = this.signInOf(id);
          if (!signIn?.key || !signIn.tokenEndpoint) return undefined;
          // Re-derive the pinned Microsoft token endpoint from mailboxType/tenantId rather
          // than trusting a disk URL so tampering with outlook-sign-ins.json cannot redirect
          // refresh tokens to another host.
          let expectedEndpoint: string;
          try {
            const config =
              signIn.mailboxType === "personal"
                ? { mailboxType: "personal" as const, tenantId: "consumers" }
                : { mailboxType: "work" as const, tenantId: signIn.tenantId };
            expectedEndpoint = outlookAuthorityOf(config, this.options.authBaseUrl).tokenEndpoint;
          } catch {
            return undefined;
          }
          if (signIn.tokenEndpoint !== expectedEndpoint) return undefined;
          const name = this.options.nameOf(id);
          const credentials: Record<string, HttpCredential> = {
            refresh: {
              ref: signIn.key,
              delivery: { kind: "form", name: "refresh_token" },
            },
          };
          return {
            url: expectedEndpoint,
            method: "POST",
            headers: { accept: "application/json" },
            form: {
              client_id: signIn.clientId,
              grant_type: "refresh_token",
              // The permissions recorded at sign-in, never this build's wider list: asking for
              // more than an older sign-in was granted makes Microsoft refuse the renewal.
              scope: [
                ...new Set(["offline_access", ...signIn.scopes.map(outlookPermissionWords)]),
              ].join(" "),
            },
            credentials,
            operation: m.integrationsMcpRenewOperation({ name }),
            read: false,
            result: m.integrationsMcpRenewResult({ name }),
          };
        },
        send: (url, init) =>
          (this.options.fetch ?? fetch)(url, {
            ...init,
            redirect: "error",
            credentials: "omit",
            signal: AbortSignal.timeout(OUTLOOK_SIGN_IN_TIMEOUT_MS),
          }),
      }),
    );
  }

  private stillNamed(ref: string): boolean {
    return [...this.signIns, ...this.pending.values()].some((entry) => entry.key === ref);
  }

  /** Map an MCP child JSON-RPC error carrying an Outlook bridge code to a host exception. */
  rethrowToolError(id: string, error: unknown): void {
    const code = outlookErrorCode(error);
    if (code === "signed_out") {
      const out = this.options.onSignedOut(id);
      if (error instanceof Error && error.message) out.message = error.message;
      throw out;
    }
    if (code === "outcome_unknown") {
      throw new IntegrationOutcomeUnknown(error instanceof Error ? error.message : String(error));
    }
    if (code === "unavailable") {
      throw this.options.onConnectError(error instanceof Error ? error.message : String(error));
    }
  }

  /** Validate saved Outlook sign-in state before re-authenticating. */
  prepareSignInAgain(
    id: string,
    name: string,
    runs: string,
  ): {
    config: OutlookRunsConfig;
    earlier: OutlookSavedSignIn;
  } {
    const config = parseOutlookRuns(runs);
    const earlier = this.savedSignInOf(id);
    if (!config || !earlier) {
      throw this.options.onConnectError(`${name} has no saved Outlook sign-in to renew.`);
    }
    return { config, earlier };
  }

  /** Validate and parse an Outlook `add` call's arguments before starting sign-in. */
  validateAdd(
    name: string,
    runs: string,
    signIn: IntegrationSignInHandle | undefined,
  ): { config: OutlookRunsConfig; clientId: string; handle: IntegrationSignInHandle } {
    const config = parseOutlookRuns(runs);
    if (!config) {
      throw this.options.onConnectError(
        "Invalid Outlook configuration. Connect Outlook from Settings → Integrations → Outlook.",
      );
    }
    if (!signIn) {
      throw this.options.onConnectError(
        `${name} asks for a Microsoft sign-in. Connect Outlook from Settings → Integrations → Outlook.`,
      );
    }
    if (!signIn.app?.clientId) {
      throw this.options.onConnectError(
        `${name} needs your Microsoft Entra Application (client) ID. Connect Outlook from Settings → Integrations → Outlook.`,
      );
    }
    if (signIn.app.clientSecret) {
      throw this.options.onConnectError(
        `${name} uses a public Microsoft Entra client with no client secret.`,
      );
    }
    return { config, clientId: signIn.app.clientId, handle: signIn };
  }

  /**
   * Run browser PKCE sign-in for a new or re-authenticating Outlook row,
   * verify live Mail.ReadWrite access, store the refresh token in hidden Secrets,
   * and hold the pending record until committed.
   */
  async signInFor(
    id: string,
    name: string,
    config: OutlookRunsConfig,
    clientId: string,
    handle: IntegrationSignInHandle,
  ): Promise<OutlookPendingSignIn> {
    const open = this.options.open;
    const keys = this.options.keys;
    if (!open || !keys?.shown()) {
      throw this.options.onConnectError(
        `${name} keeps its sign-in in Secrets, which is not offered on this computer.`,
      );
    }
    const issued = await signInToOutlook({
      name,
      config,
      clientId,
      signal: handle.signal,
      now: this.options.now,
      ...(this.options.authBaseUrl ? { authBaseUrl: this.options.authBaseUrl } : {}),
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
      ...(this.options.loopbackPort !== undefined
        ? { loopbackPort: this.options.loopbackPort }
        : {}),
      open: async (page, to) => {
        await open(page, to);
        handle.opened({ page, again: () => open(page, to) });
      },
    });
    // Confirm the signed-in account can actually read Inbox before saving anything.
    await verifyOutlookMailboxAccess(issued.accessToken, {
      ...(this.options.graphBaseUrl ? { graphBaseUrl: this.options.graphBaseUrl } : {}),
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
    const ref = await keys.keepHidden({
      label: `${name} sign-in`,
      value: Buffer.from(issued.refreshToken, "utf8"),
    });
    if (!ref) {
      throw this.options.onConnectError(
        "Infinitary keeps Outlook's sign-in in Secrets, which is locked, not set up or cannot open now. Unlock or set it up in Settings → Secrets.",
      );
    }
    const record: OutlookSavedSignIn = {
      id,
      mailboxType: config.mailboxType,
      tenantId: config.tenantId,
      boundTenantId: issued.identity.boundTenantId,
      accountId: issued.identity.accountId,
      account: issued.identity.account,
      clientId: clientId.trim(),
      authority: issued.authority,
      tokenEndpoint: issued.tokenEndpoint,
      key: ref,
      scopes: issued.scopes,
      signedInAt: this.options.now(),
    };
    if (handle.signal.aborted) {
      await keys.forgetHidden(ref).catch(() => false);
      handle.signal.throwIfAborted();
    }
    this.pending.set(id, record);
    this.access.set(id, { token: issued.accessToken, expiresAt: issued.expiresAt });
    return { record, token: issued.accessToken };
  }

  commitPending(id: string): OutlookSavedSignIn | undefined {
    const made = this.pending.get(id);
    if (!made) return undefined;
    const earlier = this.signIns.find((entry) => entry.id === id);
    this.saveSignIns([...this.signIns.filter((entry) => entry.id !== id), made]);
    this.pending.delete(id);
    return earlier;
  }

  async dropPending(id: string, mine: OutlookPendingSignIn | undefined): Promise<void> {
    if (!mine || this.signIns.includes(mine.record)) return;
    if (this.pending.get(id) === mine.record) this.pending.delete(id);
    if (this.access.get(id)?.token === mine.token) this.access.delete(id);
    if (this.options.keys && !this.stillNamed(mine.record.key)) {
      await this.options.keys.forgetHidden(mine.record.key).catch(() => false);
    }
  }

  async forgetRecord(record: OutlookSavedSignIn | undefined): Promise<void> {
    if (!record || !this.options.keys) return;
    if (!this.stillNamed(record.key)) {
      await this.options.keys.forgetHidden(record.key).catch(() => false);
    }
  }

  async remove(id: string): Promise<void> {
    this.access.delete(id);
    this.pending.delete(id);
    const signIn = this.signIns.find((entry) => entry.id === id);
    if (!signIn) return;
    this.saveSignIns(this.signIns.filter((entry) => entry.id !== id));
    await this.forgetRecord(signIn);
  }

  clearAccess(id: string): void {
    this.access.delete(id);
  }

  async reconcileOrphans(
    liveServerIds: ReadonlySet<string>,
    serversLoaded: boolean,
  ): Promise<void> {
    const keys = this.options.keys;
    if (!keys?.shown() || !serversLoaded || this.launched === undefined || this.pending.size > 0) {
      return;
    }
    for (const signIn of [...this.signIns]) {
      if (liveServerIds.has(signIn.id)) continue;
      this.saveSignIns(this.signIns.filter((entry) => entry.id !== signIn.id));
      await this.forgetRecord(signIn);
    }
  }

  /** Renew an access token inside Secrets, rotating the refresh token in place. */
  async renew(id: string): Promise<void> {
    const running = this.renewing.get(id);
    if (running) return running;
    const made = (async () => {
      const signIn = this.signInOf(id);
      const name = this.options.nameOf(id);
      if (!signIn?.key) throw this.signedOut(id);
      const keys = this.options.keys;
      if (!keys?.shown()) {
        throw this.options.onConnectError(
          `${name} keeps its sign-in in Secrets, which this computer does not offer, so it cannot connect here.`,
        );
      }
      this.registerBroker(keys);
      const used = await keys.use({
        id: randomUUID(),
        reason: m.integrationsMcpRenewReason({ name }),
        broker: OUTLOOK_SIGN_IN_BROKER,
        input: { server: id, op: "renew" },
      });
      if (used.state === "unavailable") {
        this.access.delete(id);
        this.options.setHealth(id, "unavailable");
        throw new OutlookSecretsLockedError(
          `${name} could not renew its sign-in: Secrets is locked. Unlock it in Settings → Secrets.`,
        );
      }
      const response = used.state === "completed" ? used.result : undefined;
      if (!(response instanceof Response)) {
        this.options.setHealth(id, "unavailable");
        throw this.options.onConnectError(`Could not reach Microsoft to renew ${name}'s sign-in.`);
      }
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        if (response.status === 400 || response.status === 401) throw this.signedOut(id);
        this.options.setHealth(id, "unavailable");
        throw this.options.onConnectError(
          `${name}'s Microsoft sign-in did not renew (status ${response.status}).`,
        );
      }
      let parsed: ReturnType<typeof parseOutlookTokenBody>;
      try {
        parsed = parseOutlookTokenBody(body, this.options.now(), {
          clientId: signIn.clientId,
          mailboxType: signIn.mailboxType,
          tenantId: signIn.tenantId,
          boundTenantId: signIn.boundTenantId,
          accountId: signIn.accountId,
          requireRefreshToken: false,
          requireIdentity: false,
        });
      } catch (error) {
        // Scope escalation (e.g. Mail.Send) or account/tenant mismatch fails closed.
        throw error instanceof OutlookSignInError
          ? this.signedOutWithWords(id, error.message)
          : this.signedOut(id);
      }
      this.access.set(id, { token: parsed.accessToken, expiresAt: parsed.expiresAt });
      // Rotate refresh token in place under the same hidden Secrets reference.
      if (parsed.refreshToken) {
        const saved = await keys.keepHidden({
          ref: signIn.key,
          label: `${name} sign-in`,
          value: Buffer.from(parsed.refreshToken, "utf8"),
        });
        if (!saved) {
          this.access.delete(id);
          this.options.setHealth(id, "unavailable");
          throw new OutlookSecretsLockedError(
            `${name} could not save its rotated sign-in in Secrets: Secrets is locked. Unlock it in Settings → Secrets.`,
          );
        }
      }
    })().finally(() => {
      this.renewing.delete(id);
    });
    this.renewing.set(id, made);
    return made;
  }

  private signedOut(id: string): Error {
    this.access.delete(id);
    this.options.setHealth(id, "needs_reauth");
    return this.options.onSignedOut(id);
  }

  private signedOutWithWords(id: string, message: string): Error {
    this.access.delete(id);
    this.options.setHealth(id, "needs_reauth");
    const err = this.options.onSignedOut(id);
    err.message = message;
    return err;
  }

  private async accessTokenFor(id: string): Promise<string> {
    const held = this.access.get(id);
    if (!held || held.expiresAt - this.options.now() < RENEW_EARLY_MS) {
      await this.renew(id);
    }
    const fresh = this.access.get(id)?.token;
    if (!fresh) throw this.signedOut(id);
    return fresh;
  }

  /**
   * Spawn the packaged Outlook MCP child bound to this host bridge for `id`.
   * Rejects if the host has no Outlook MCP child spawner or no sign-in exists.
   */
  createTransport(id: string, runs: string): OutlookChildTransport {
    if (!isOutlookRuns(runs) || !parseOutlookRuns(runs)) {
      throw this.options.onConnectError("Invalid Outlook connector configuration.");
    }
    if (!this.options.spawner) {
      throw this.options.onConnectError(
        "The built-in Outlook connector is not available on this host.",
      );
    }
    if (!this.signInOf(id)) {
      throw this.signedOut(id);
    }
    return new OutlookChildTransport(this.options.spawner, (op, input) =>
      this.executeForChild(id, op, input),
    );
  }

  /** Verify live access for `check(id)` by ensuring a valid token and pinging Inbox. */
  async verifyConnection(id: string): Promise<void> {
    const token = await this.accessTokenFor(id);
    try {
      await verifyOutlookMailboxAccess(token, {
        ...(this.options.graphBaseUrl ? { graphBaseUrl: this.options.graphBaseUrl } : {}),
        ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
      });
    } catch (error) {
      if (error instanceof OutlookUnauthorizedError) {
        this.access.delete(id);
        await this.renew(id);
        const renewed = this.access.get(id)?.token;
        if (!renewed) throw this.signedOut(id);
        try {
          await verifyOutlookMailboxAccess(renewed, {
            ...(this.options.graphBaseUrl ? { graphBaseUrl: this.options.graphBaseUrl } : {}),
            ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
          });
        } catch (retryError) {
          if (retryError instanceof OutlookUnauthorizedError) throw this.signedOut(id);
          throw retryError;
        }
        return;
      }
      throw error;
    }
  }

  private async executeForChild(
    id: string,
    op: OutlookToolName,
    input: unknown,
  ): Promise<
    { ok: true; text: string } | { ok: false; code: OutlookBridgeErrorCode; message: string }
  > {
    const graphOptions = {
      ...(this.options.graphBaseUrl ? { graphBaseUrl: this.options.graphBaseUrl } : {}),
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    };
    const signIn = this.signInOf(id);
    if (!signIn)
      return { ok: false, code: "signed_out", message: this.redact(this.signedOut(id).message) };
    const access: OutlookAccess = {
      account: signIn.account,
      mailboxType: signIn.mailboxType,
      scopes: signIn.scopes,
      areas: parseOutlookRuns(this.options.runsOf?.(id))?.areas ?? [],
      mailboxes: parseOutlookRuns(this.options.runsOf?.(id))?.mailboxes ?? [],
    };
    const runOnce = async (token: string) =>
      executeOutlookGraph(op, input, token, { ...graphOptions, access });
    try {
      const token = await this.accessTokenFor(id);
      try {
        const text = await runOnce(token);
        return { ok: true, text: this.redact(text) };
      } catch (error) {
        if (error instanceof OutlookUnauthorizedError) {
          this.access.delete(id);
          await this.renew(id);
          const renewed = this.access.get(id)?.token;
          if (!renewed) throw this.signedOut(id);
          try {
            const text = await runOnce(renewed);
            return { ok: true, text: this.redact(text) };
          } catch (retryError) {
            if (retryError instanceof OutlookUnauthorizedError) throw this.signedOut(id);
            throw retryError;
          }
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof IntegrationOutcomeUnknown) {
        return { ok: false, code: "outcome_unknown", message: this.redact(error.message) };
      }
      if (error instanceof OutlookInvalidInputError) {
        return { ok: false, code: "invalid", message: this.redact(error.message) };
      }
      if (error instanceof OutlookGraphError) {
        return { ok: false, code: "refused", message: this.redact(error.message) };
      }
      if (this.options.isSignedOutError(error)) {
        return { ok: false, code: "signed_out", message: this.redact((error as Error).message) };
      }
      if (error instanceof OutlookSecretsLockedError) {
        return { ok: false, code: "unavailable", message: this.redact(error.message) };
      }
      return {
        ok: false,
        code: "unavailable",
        message: this.redact(error instanceof Error ? error.message : String(error)),
      };
    }
  }
}
