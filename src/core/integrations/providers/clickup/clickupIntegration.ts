import { randomUUID } from "node:crypto";
import { CLICKUP_DATA_FENCE, CLICKUP_DATA_KEPT } from "@shared/clickup";
import type { ForgeSignInState } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_NAME_MAX } from "@shared/integrations";
import type { BrokerInput } from "../../../secrets/brokers";
import type {
  IntegrationAnswer,
  IntegrationBinding,
  IntegrationCaller,
  IntegrationConnection,
} from "../../binding";
import { IntegrationOutcomeUnknown } from "../../binding";
import type { IntegrationKeys } from "../../secrets";
import { ClickUpFileAnswer, ClickUpRefusal } from "./action";
import { CLICKUP_ACTIONS, clickupActions } from "./actions";
import { CLICKUP_BROKER, type ClickUpBrokerResponse, clickUpSecretBroker } from "./broker";
import {
  type ClickUpRequest,
  type ClickUpSent,
  clickUpFile,
  clickupCall,
  errorCode,
  NotSent,
} from "./clickupCall";
import { clickupSplits } from "./oldNames";
import { type ClickUpRowRecord, ClickUpStore } from "./store";

// i18n-exempt: the Secrets entry's name, kept with the entry, as Google's is
const KEY_LABEL = "ClickUp API token";
/** ClickUp allows 100 requests a minute on most plans; one wait covers the minute. */
const RATE_WAIT_MAX_MS = 65_000;
const READ_ATTEMPTS = 3;
/** An answer longer than this is cut, with words saying how to ask for less. */
const ANSWER_MAX = 150_000;

export type ClickUpIntegrationOptions = {
  root: string;
  keys: IntegrationKeys;
  baseUrl?: string;
  /** Test-only composition flag permitting a local HTTP loopback stand-in. */
  allowLoopbackBaseUrl?: boolean;
  now: () => number;
  changed: () => void;
  fetch?: typeof fetch;
  /** The names every connection of the service holds now, so a new row never takes one of them. */
  namesHeld?: () => string[];
  /**
   * Reads a file a task names on the computer it runs on, refusing one over
   * `most` bytes and one that holds the app's own sign-ins and keys.
   */
  localFile?: (
    taskId: string,
    path: string,
    most: number,
  ) => Promise<{ name: string; path: string; bytes: Buffer; sha256: string }>;
  /** How a read waits out a rate limit; a test passes one that does not wait. */
  sleep?: (ms: number) => Promise<void>;
};

export type ClickUpIntegrationBinding = IntegrationBinding & {
  /** Keep the pasted token, check it, and add a row for each workspace it reaches. */
  connect(token: Buffer): Promise<void>;
};

function slug(workspaceId: string): string {
  return `clickup-${workspaceId.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 48);
}

function refuse(text: string): IntegrationAnswer {
  return { text, refused: "refused" };
}

/** The codes ClickUp gives a 401 when it no longer accepts the token itself. */
const TOKEN_CODES = new Set(["OAUTH_019", "OAUTH_021", "OAUTH_025", "OAUTH_077"]);

export function clickupIntegration(options: ClickUpIntegrationOptions): ClickUpIntegrationBinding {
  const store = new ClickUpStore(options.root);
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let connecting: Promise<unknown> = Promise.resolve();

  options.keys.registerBroker(
    clickUpSecretBroker({
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
      ...(options.allowLoopbackBaseUrl ? { allowLoopbackBaseUrl: true } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      now: options.now,
    }),
  );

  /** One use of the broker with the token at `keyRef`; throws when it did not complete. */
  async function once(
    keyRef: string,
    request: ClickUpRequest,
    reason: string,
  ): Promise<ClickUpSent> {
    if (!options.keys.shown()) throw new NotSent(m.integrationsClickUpErrorNoSecrets());
    const used = await options.keys.use({
      id: randomUUID(),
      broker: CLICKUP_BROKER,
      reason,
      input: {
        keyRef,
        method: request.method,
        path: request.path,
        ...(request.query ? { query: request.query } : {}),
        ...(request.body ? { body: request.body } : {}),
        ...(request.file ? { file: request.file } : {}),
      } as BrokerInput,
    });
    if (used.state === "completed" && used.result)
      return { response: used.result as ClickUpBrokerResponse, notSent: false };
    // A use that never reached the broker sent nothing, so a write may be asked again.
    const notSent =
      used.state === "unavailable" ||
      used.state === "denied" ||
      used.state === "cancelled" ||
      used.state === "expired" ||
      used.state === "invalidated";
    return { notSent };
  }

  /** A read waits out ClickUp's minute and tries again; a write is sent once. */
  async function send(keyRef: string, request: ClickUpRequest, reason: string) {
    const attempts = request.method === "GET" ? READ_ATTEMPTS : 1;
    let last: ClickUpSent = { notSent: true };
    for (let attempt = 1; attempt <= attempts; attempt++) {
      last = await once(keyRef, request, reason);
      if (last.response?.status !== 429 || attempt === attempts) break;
      await sleep(Math.min(last.response.retryAfterMs ?? RATE_WAIT_MAX_MS, RATE_WAIT_MAX_MS) + 250);
    }
    return last;
  }

  function setHealth(health: ForgeSignInState): void {
    const record = store.read();
    const moves = (row: ClickUpRowRecord) => !row.unreached && row.health !== health;
    if (!record || !record.rows.some(moves)) return;
    // A row the kept token does not reach stays signed out whatever another row's answer was.
    store.write({
      ...record,
      rows: record.rows.map((row) => (moves(row) ? { ...row, health } : row)),
    });
    options.changed();
  }

  /** Whether a 401 means ClickUp refuses the token, not only an item this token cannot see. */
  async function tokenRefused(keyRef: string, response: ClickUpBrokerResponse): Promise<boolean> {
    if (response.status !== 401) return false;
    const code = errorCode(response.body);
    if (code && TOKEN_CODES.has(code)) return true;
    const probe = await send(
      keyRef,
      { method: "GET", path: "/v2/user" },
      // i18n-exempt: internal broker audit reason
      "Check the ClickUp API token",
    );
    return probe.response?.status === 401;
  }

  function numberedName(rows: readonly ClickUpRowRecord[]): string {
    const taken = new Set(
      [...rows.map((row) => row.name), ...(options.namesHeld?.() ?? [])].map((name) =>
        name.trim().toLowerCase(),
      ),
    );
    const base = "ClickUp";
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; n < 1000; n++) {
      const candidate = `${base} ${n}`.slice(0, INTEGRATION_NAME_MAX);
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${base} ${randomUUID().slice(0, 4)}`;
  }

  async function connectNow(token: Buffer): Promise<void> {
    if (!options.keys.shown()) throw new Error(m.integrationsClickUpErrorNoSecrets());
    const noAnswer = (sent: { notSent: boolean }) =>
      new Error(
        sent.notSent
          ? m.integrationsClickUpErrorSecretsLocked()
          : m.integrationsClickUpErrorUnreachable(),
      );
    const text = token.toString("utf8").trim();
    if (!text || /\s/.test(text) || text.length > 512)
      throw new Error(m.integrationsClickUpErrorBadToken());
    const copy = Buffer.from(text, "utf8");
    let keyRef: string | undefined;
    try {
      keyRef = await options.keys.keepHidden({ label: KEY_LABEL, value: copy });
    } finally {
      copy.fill(0);
    }
    if (!keyRef) throw new Error(m.integrationsClickUpErrorSecretsLocked());
    const forget = () => options.keys.forgetHidden(keyRef as string).catch(() => false);
    let who: ClickUpBrokerResponse | undefined;
    let teams: ClickUpBrokerResponse | undefined;
    try {
      // i18n-exempt: internal broker audit reason
      const asked = await send(
        keyRef,
        { method: "GET", path: "/v2/user" },
        "Check the ClickUp API token",
      );
      who = asked.response;
      if (!who) throw noAnswer(asked);
      if (who?.status === 401 || who?.status === 403)
        throw new Error(m.integrationsClickUpErrorRejected());
      if (!who.ok)
        throw new Error(m.integrationsClickUpErrorRequestFailed({ status: String(who.status) }));
      // i18n-exempt: internal broker audit reason
      const listed = await send(
        keyRef,
        { method: "GET", path: "/v2/team" },
        "List the ClickUp workspaces",
      );
      teams = listed.response;
      if (!teams) throw noAnswer(listed);
      if (!teams.ok)
        throw new Error(m.integrationsClickUpErrorRequestFailed({ status: String(teams.status) }));
    } catch (error) {
      await forget();
      throw error;
    }
    const user = (
      who.body as { user?: { id?: unknown; username?: unknown; email?: unknown } } | null
    )?.user;
    const userId = user?.id !== undefined ? String(user.id) : "";
    const userName =
      (typeof user?.username === "string" && user.username) ||
      (typeof user?.email === "string" && user.email) ||
      "";
    const list = (teams.body as { teams?: { id?: unknown; name?: unknown }[] } | null)?.teams ?? [];
    const found = list
      .map((team) => ({
        id: team.id !== undefined ? String(team.id) : "",
        name: typeof team.name === "string" && team.name.trim() ? team.name.trim() : "",
      }))
      .filter((team) => /^[A-Za-z0-9_-]{1,64}$/.test(team.id));
    if (!userId || found.length === 0) {
      await forget();
      throw new Error(m.integrationsClickUpErrorNoWorkspaces());
    }
    const existing = store.read();
    const rows: ClickUpRowRecord[] = [...(existing?.rows ?? [])];
    for (const team of found) {
      const kept = rows.find((row) => row.workspaceId === team.id);
      if (kept) {
        kept.health = "ok";
        delete kept.unreached;
        kept.workspace = (team.name || kept.workspace).slice(0, 200);
        continue;
      }
      rows.push({
        id: slug(team.id),
        name: numberedName(rows),
        workspaceId: team.id,
        workspace: (team.name || team.id).slice(0, 200),
        health: "ok",
      });
    }
    store.write({
      keyRef,
      connectedAt: existing?.connectedAt ?? options.now(),
      user: (userName || userId).slice(0, 200),
      userId,
      // A workspace the new token cannot reach keeps its row, signed out, until a token that reaches it.
      rows: rows.map((row) =>
        found.some((team) => team.id === row.workspaceId)
          ? { ...row, health: "ok" as const }
          : { ...row, health: "needs_reauth" as const, unreached: true },
      ),
    });
    if (existing && existing.keyRef !== keyRef)
      await options.keys.forgetHidden(existing.keyRef).catch(() => false);
    options.changed();
  }

  return {
    kind: "clickup",
    many: true,
    fence: CLICKUP_DATA_FENCE,
    kept: CLICKUP_DATA_KEPT,

    saved(): boolean {
      return (store.read()?.rows.length ?? 0) > 0;
    },

    connections(): IntegrationConnection[] {
      const record = store.read();
      if (!record) return [];
      const actions = clickupActions();
      return record.rows.map((row) => ({
        id: row.id,
        name: row.name,
        account: m.integrationsClickUpAccount({ user: record.user, workspace: row.workspace }),
        accountIdentity: `${record.userId}:${row.workspaceId}`,
        health: row.health,
        clickup: { workspaceId: row.workspaceId, workspace: row.workspace },
        // i18n-exempt: words served to the crew about this row
        about: `This row is the ClickUp workspace ${JSON.stringify(row.workspace.replace(/[\r\n]+/g, " "))}, id ${row.workspaceId}. Every action works in that workspace; ids of Spaces, Lists, tasks and views come from its reads. A task's change names the List it is in, and tasks are archived, never deleted.`,
        actions,
        splits: clickupSplits(row.workspaceId, CLICKUP_ACTIONS),
      }));
    },

    connect(token: Buffer): Promise<void> {
      const next = connecting.then(
        () => connectNow(token),
        () => connectNow(token),
      );
      connecting = next.catch(() => undefined);
      return next;
    },

    async check(id: string): Promise<void> {
      const record = store.read();
      if (!record?.rows.some((row) => row.id === id)) return;
      try {
        const { response } = await send(
          record.keyRef,
          { method: "GET", path: "/v2/user" },
          // i18n-exempt: internal broker audit reason
          "Check the ClickUp API token",
        );
        if (response?.ok) setHealth("ok");
        else if (response?.status === 401 || response?.status === 403) setHealth("needs_reauth");
        else setHealth("unavailable");
      } catch {
        setHealth("unavailable");
      }
    },

    async remove(id: string): Promise<void> {
      const record = store.read();
      if (!record) return;
      const rows = record.rows.filter((row) => row.id !== id);
      if (rows.length === record.rows.length) return;
      if (rows.length > 0) {
        store.write({ ...record, rows });
      } else {
        // The last workspace takes the token with it; a token that will not forget stays recorded, with no rows, so the next connection forgets it.
        const forgot = await options.keys.forgetHidden(record.keyRef).catch(() => false);
        if (forgot) store.clear();
        else store.write({ ...record, rows });
      }
      options.changed();
    },

    async call(
      id: string,
      action: string,
      input: unknown,
      caller: IntegrationCaller,
    ): Promise<IntegrationAnswer> {
      const record = store.read();
      const row = record?.rows.find((entry) => entry.id === id);
      const spec = CLICKUP_ACTIONS.find((one) => one.name === action);
      // i18n-exempt: refusal served to model
      if (!record || !row) return refuse("This ClickUp workspace is no longer connected.");
      // i18n-exempt: refusal served to model
      if (!spec) return { text: `Unknown ClickUp action: ${action}`, refused: "invalid" };
      const parsed = spec.input.safeParse(input);
      if (!parsed.success)
        return {
          text: parsed.error.issues.map((issue) => issue.message).join(" "),
          refused: "invalid",
        };
      const call = clickupCall({
        workspace: row.workspaceId,
        user: record.userId,
        caller,
        now: options.now,
        action,
        send: (request, reason) => send(record.keyRef, request, reason),
        tokenRefused: (response) => tokenRefused(record.keyRef, response),
        signedOut: () => setHealth("needs_reauth"),
        answered: () => {
          if (health(record) !== "ok") setHealth("ok");
        },
        ...(options.localFile ? { localFile: options.localFile } : {}),
        attachment: (url) =>
          clickUpFile(url, {
            fetch: options.fetch ?? fetch,
            allowLoopback: options.allowLoopbackBaseUrl === true,
          }),
      });
      try {
        const answer = await spec.run(parsed.data, call);
        if (answer instanceof ClickUpFileAnswer) return { text: "", file: answer.file };
        const text = JSON.stringify(answer);
        return {
          text:
            text.length > ANSWER_MAX
              ? // i18n-exempt: words served to model
                `${text.slice(0, ANSWER_MAX)}\n[Answer cut at ${ANSWER_MAX} characters. Ask for less with a narrower query or the next page.]`
              : text,
        };
      } catch (error) {
        if (error instanceof IntegrationOutcomeUnknown) throw error;
        if (error instanceof ClickUpRefusal) return refuse(error.message);
        // Something the action did not foresee: whether a write left before it is not known here.
        if (spec.effect !== "reads")
          throw new IntegrationOutcomeUnknown(
            // i18n-exempt: error text served to model
            "The action stopped before it could answer, so it is not known whether the change was made.",
          );
        return refuse(
          // i18n-exempt: refusal served to model
          `ClickUp's answer could not be read (${error instanceof Error ? error.message : String(error)}).`,
        );
      }
    },
  };
}

function health(record: { rows: readonly ClickUpRowRecord[] }): ForgeSignInState {
  return record.rows.find((row) => row.health !== "ok")?.health ?? "ok";
}
