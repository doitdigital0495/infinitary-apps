import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  forgePlaceViewSchema,
  integrationNameSchema,
  integrationRenameSchema,
  PLACE_TEXT_MAX,
} from "@shared/integrations";
import type { IntegrationPlaceGrant } from "@shared/writeAsk";
import { z } from "zod";
import { IntegrationRefusal } from "./serviceTypes";

/**
 * The integrations' own settings (docs/integrations.md, "Where it lives"):
 * one file, `userData/integrations/settings.json` (0600 in a 0700 folder),
 * keyed by integration id - its name, whether it is paused, and which
 * actions are off. No sign-in is kept here: a kind's sign-in stays with
 * its own owner. `IntegrationsService` is its one writer.
 * Name-repair explanations and off actions past an older build's count live
 * separately: older builds strictly parse settings.json, so adding a field
 * there, or a longer off list, would lose every saved setting.
 */

const SETTINGS_FILE = "settings.json";
const REPAIRS_FILE = "name-repairs.json";
const MORE_OFF_FILE = "actions-off.json";
const MORE_ON_FILE = "actions-on.json";
const CONNECTIONS_FILE = "connections.json";
const COMMAND_RECOVERY_FILE = "command-recovery.json";
const APPROVALS_FILE = "action-approvals.json";
const PLACES_FILE = "place-approvals.json";
const PLACE_KEEPS_FILE = "place-keeps.json";
const RULE_MARKS_FILE = "rule-marks.json";
const CHOSEN_ASKS_FILE = "chosen-asks.json";

/**
 * One Always choice the app sent to a place's question for the captain
 * (INF-9048): the action asked for, the place's own call (`tool`), the
 * choice's value and label as the place gave them, the place that keeps it
 * (`asker`, such as Gmail) and when it was sent.
 */
const placeKeepSchema = z.strictObject({
  action: z.string().min(1).max(48),
  tool: z.string().min(1).max(128),
  choice: z.string().min(1).max(128),
  label: z.string().min(1).max(256),
  asker: z.string().min(1).max(64),
  at: z.number().int().nonnegative(),
});
export type IntegrationPlaceKeep = z.infer<typeof placeKeepSchema>;

/** One saved place (`IntegrationPlaceGrant`); a forge's place keeps its typed facts for Settings' words. */
const placeGrantSchema = z.strictObject({
  scope: z.string().max(PLACE_TEXT_MAX),
  words: z.string().max(PLACE_TEXT_MAX),
  forge: forgePlaceViewSchema.optional(),
  signature: z.string().max(65_536),
  mark: z.string().max(64),
  at: z.number(),
  card: z.string().max(128),
});

/**
 * The most off actions an older build's strict reader takes in one
 * settings.json entry (INF-1407); one more and it reads every setting as
 * the defaults. A connection that has had more keeps its whole off list in
 * actions-off.json, and settings.json its first ones.
 */
export const OLDER_BUILD_OFF_MAX = 64;

const actionNameSchema = z.string().min(1).max(48);
const entrySchema = z
  .object({
    name: integrationNameSchema.optional(),
    paused: z.boolean().optional(),
    // Any length: a build before INF-1407 wrote every off action here.
    off: z.array(actionNameSchema).optional(),
  })
  .strict();
export type IntegrationSettings = z.infer<typeof entrySchema> & {
  renamed?: z.infer<typeof integrationRenameSchema>;
};

/**
 * Whether an action is enabled under its settings: an explicit `off` entry is
 * always authoritative (even for `startsOff` actions), and a `startsOff`
 * action is enabled only when its original tool identity is opted in for the
 * current connection reference.
 */
export function actionEnabled(
  settings: Pick<IntegrationSettings, "off">,
  spec: { name: string; startsOff?: true; tool?: string; consentId?: string },
  enabledStartsOff?: readonly string[],
): boolean {
  if (settings.off?.includes(spec.name)) return false;
  if (spec.startsOff)
    return enabledStartsOff?.includes(spec.consentId ?? spec.tool ?? spec.name) === true;
  return true;
}

/**
 * Apply action on/off switch changes to `next` and the connection's `startsOff`
 * opt-in list, returning the action names whose enabled state changed and the
 * updated opt-in list (undefined when empty).
 */
export function applyActionSwitches(
  next: IntegrationSettings,
  specs: readonly { name: string; startsOff?: true; tool?: string; consentId?: string }[],
  patch: Record<string, boolean>,
  currentStartsOffOn?: readonly string[],
): { flipped: string[]; startsOffOn: string[] | undefined } {
  const off = new Set(next.off ?? []);
  const onSet = new Set(currentStartsOffOn ?? []);
  const flipped: string[] = [];
  for (const [name, on] of Object.entries(patch)) {
    const spec = specs.find((entry) => entry.name === name);
    const id = spec?.consentId ?? spec?.tool ?? name;
    const wasOn = spec ? actionEnabled({ off: [...off] }, spec, [...onSet]) : !off.has(name);
    if (spec && on !== wasOn) flipped.push(name);
    if (spec?.startsOff) {
      if (on) {
        off.delete(name);
        onSet.add(id);
      } else {
        onSet.delete(id);
      }
    } else {
      onSet.delete(id);
      if (on) off.delete(name);
      else off.add(name);
    }
  }
  if (off.size > 0) next.off = [...off].sort();
  else delete next.off;
  return { flipped, startsOffOn: onSet.size > 0 ? [...onSet].sort() : undefined };
}

/** 64-hex token binding a Settings switch or Always-allow grant to the committed ref and displayed tool definition. */
export function startsOffConsentToken(ref: string, tool: string): string {
  return createHash("sha256")
    .update(JSON.stringify([ref, tool]))
    .digest("hex");
}

/** Optional `{ tool }` field for `IntegrationActionView` when the action requires consent-token binding. */
export function actionToolViewField(
  ref: string,
  spec: { startsOff?: true; tool?: string; consentId?: string },
): { tool?: string } {
  const id = spec.consentId ?? (spec.startsOff ? spec.tool : undefined);
  return id ? { tool: startsOffConsentToken(ref, id) } : {};
}

type SwitchedRow = {
  ref: string;
  startsOffOn?: readonly string[];
  connection: {
    actions: readonly { name: string; startsOff?: true; tool?: string; consentId?: string }[];
  };
};

/** Refuse a switch of an action the row does not have, or of one Settings showed otherwise. */
export function checkActionSwitches(
  row: SwitchedRow,
  rowName: string,
  patch: Record<string, boolean>,
  actionTools?: Record<string, string>,
): void {
  const known = new Set(row.connection.actions.map((spec) => spec.name));
  const unknown = Object.keys(patch).filter((name) => !known.has(name));
  if (unknown.length > 0)
    throw new IntegrationRefusal(
      // i18n-exempt: refusal served to the caller, as in IntegrationsService
      `${rowName} has no action ${unknown.join(", ")}. Its actions: ${[...known].join(", ")}.`,
    );
  for (const [name, on] of Object.entries(patch)) {
    const spec = row.connection.actions.find((entry) => entry.name === name);
    const id = spec?.consentId ?? spec?.tool;
    if (spec?.startsOff && on && id && actionTools?.[name] !== startsOffConsentToken(row.ref, id))
      throw new IntegrationRefusal(
        // i18n-exempt: refusal served to the caller, as in IntegrationsService
        `${rowName}'s action ${name} changed since Settings showed it. Refresh and try again.`,
      );
  }
}

/** Apply and persist action switches for `row`, returning action names whose enabled state changed. */
export function saveActionSwitches(
  store: IntegrationSettingsStore,
  row: SwitchedRow,
  rowName: string,
  next: IntegrationSettings,
  patch: Record<string, boolean>,
  actionTools?: Record<string, string>,
): string[] {
  checkActionSwitches(row, rowName, patch, actionTools);
  const { flipped, startsOffOn } = applyActionSwitches(
    next,
    row.connection.actions,
    patch,
    row.startsOffOn,
  );
  store.setStartsOffOn(row.ref, startsOffOn);
  return flipped;
}

const idSchema = z.string().min(1).max(48);
const fileSchema = z.record(idSchema, entrySchema);
const moreOffSchema = z.record(idSchema, z.array(actionNameSchema));
const repairsSchema = z.record(
  idSchema,
  z.strictObject({
    name: integrationNameSchema,
    renamed: integrationRenameSchema,
  }),
);

/**
 * Which connection an id stands for now (docs/integrations.md, "Which
 * connection"): a reference made once for each connection and never
 * reused, and the account it was first signed in as, if any.
 */
const connectionsSchema = z.record(
  idSchema,
  z.strictObject({ ref: z.string().min(1).max(64), account: z.string().max(320).nullable() }),
);
export type IntegrationConnectionRefs = z.infer<typeof connectionsSchema>;

const commandRecoverySchema = z.record(
  idSchema,
  z.strictObject({
    before: z.string().regex(/^c-[0-9a-f-]{36}$/),
    rotated: z.string().regex(/^c-[0-9a-f-]{36}$/),
    revision: z.string().regex(/^[0-9a-f]{64}$/),
  }),
);
type CommandRecovery = z.infer<typeof commandRecoverySchema>;

const startsOffOnSchema = z.record(z.string().min(1).max(256), z.array(z.string().min(1).max(256)));
const approvalsSchema = z.record(z.string(), z.record(z.string(), z.string()));
const rawPlacesSchema = z.record(z.string(), z.record(z.string(), z.array(z.unknown())));
const rawPlaceKeepsSchema = z.record(z.string(), z.array(z.unknown()));
const ruleMarksSchema = z.record(z.string(), z.record(z.string(), z.string()));
const chosenAsksSchema = z.record(z.string(), z.array(z.string()));

type FileStamp = { mtimeMs: number; ctimeMs: number; size: number; ino: number; mode: number };
type CachedFile<T> = { stamp: FileStamp; value: T };

function sameStamp(a: FileStamp, b: Stats): boolean {
  return (
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.size === b.size &&
    a.ino === b.ino &&
    a.mode === b.mode
  );
}

function cloneStringRecordMap(
  value: Record<string, Record<string, string>>,
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [ref, actions] of Object.entries(value)) out[ref] = { ...actions };
  return out;
}

function clonePlaces(
  value: Record<string, Record<string, IntegrationPlaceGrant[]>>,
): Record<string, Record<string, IntegrationPlaceGrant[]>> {
  const out: Record<string, Record<string, IntegrationPlaceGrant[]>> = {};
  for (const [ref, actions] of Object.entries(value)) {
    const copied: Record<string, IntegrationPlaceGrant[]> = {};
    for (const [action, grants] of Object.entries(actions))
      copied[action] = grants.map((grant) => ({
        ...grant,
        ...(grant.forge ? { forge: { ...grant.forge } } : {}),
      }));
    out[ref] = copied;
  }
  return out;
}

function clonePlaceKeeps(
  value: Record<string, IntegrationPlaceKeep[]>,
): Record<string, IntegrationPlaceKeep[]> {
  const out: Record<string, IntegrationPlaceKeep[]> = {};
  for (const [ref, entries] of Object.entries(value))
    out[ref] = entries.map((entry) => ({ ...entry }));
  return out;
}

function cloneStringArrayMap(value: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [ref, names] of Object.entries(value)) out[ref] = [...names];
  return out;
}

export class IntegrationSettingsStore {
  private readonly fileCache = new Map<string, CachedFile<unknown>>();

  constructor(readonly root: string) {}

  /** Every integration's settings; an unreadable file reads as none, with a warning. */
  read(): Record<string, IntegrationSettings> {
    let raw: string;
    try {
      raw = readFileSync(join(this.root, SETTINGS_FILE), "utf8");
    } catch {
      return {};
    }
    let all: Record<string, IntegrationSettings>;
    try {
      all = fileSchema.parse(JSON.parse(raw));
    } catch {
      console.warn("[integrations] the settings file could not be read; using defaults");
      return {};
    }
    // A missing or unreadable explanation never discards the settings. Match
    // its resulting name so a rename by an older app cannot show stale words.
    try {
      const repairs = repairsSchema.parse(
        JSON.parse(readFileSync(join(this.root, REPAIRS_FILE), "utf8")),
      );
      for (const [id, repair] of Object.entries(repairs)) {
        const entry = all[id];
        if (entry?.name === repair.name) entry.renamed = repair.renamed;
      }
    } catch {
      // Older installations have no name-repair file.
    }
    // A whole off list applies only while the connection still has its
    // settings: an older build that forgot the connection leaves it behind.
    // Joined, an action off in either file stays off.
    for (const [id, off] of Object.entries(this.moreOff())) {
      const entry = all[id];
      if (entry) entry.off = [...new Set([...(entry.off ?? []), ...off])].sort();
    }
    return all;
  }

  /**
   * Keep the old settings shape readable, with name-bound explanations and
   * the whole off lists an older build cannot read alongside it.
   */
  write(all: Record<string, IntegrationSettings>): void {
    const settings: z.infer<typeof fileSchema> = {};
    const repairs: z.infer<typeof repairsSchema> = {};
    const more: z.infer<typeof moreOffSchema> = {};
    const kept = this.moreOff();
    for (const [id, { renamed, ...entry }] of Object.entries(all)) {
      settings[id] = entry;
      // Once a connection has had more off actions than an older build
      // reads, its whole list stays here while any is off, so dropping back
      // under the count never depends on two files written together.
      if (entry.off && (entry.off.length > OLDER_BUILD_OFF_MAX || (kept[id] && entry.off.length))) {
        more[id] = entry.off;
        settings[id] = { ...entry, off: entry.off.slice(0, OLDER_BUILD_OFF_MAX) };
      }
      if (renamed && entry.name) repairs[id] = { name: entry.name, renamed };
    }
    // Write explanations and whole off lists first: if interrupted, they
    // apply only beside the matching settings, and joined with the older
    // settings every action off in the new list is still off.
    this.writeFile(REPAIRS_FILE, repairs);
    this.writeFile(MORE_OFF_FILE, more);
    this.writeFile(SETTINGS_FILE, settings);
  }

  /** Each connection's whole off list past an older build's count; unreadable reads as none. */
  private moreOff(): z.infer<typeof moreOffSchema> {
    try {
      return moreOffSchema.parse(JSON.parse(readFileSync(join(this.root, MORE_OFF_FILE), "utf8")));
    } catch {
      return {};
    }
  }

  /** Connection-reference-bound opt-ins for `startsOff` actions (keyed by ref -> tool identity tokens). */
  startsOffOn(): Record<string, string[]> {
    try {
      return startsOffOnSchema.parse(
        JSON.parse(readFileSync(join(this.root, MORE_ON_FILE), "utf8")),
      );
    } catch {
      return {};
    }
  }

  writeStartsOffOn(value: Record<string, string[]>): void {
    this.writeFile(MORE_ON_FILE, value);
  }

  setStartsOffOn(key: string, tools: string[] | undefined): void {
    const all = this.startsOffOn();
    const next = tools && tools.length > 0 ? tools : undefined;
    if (isDeepStrictEqual(all[key], next)) return;
    if (next) all[key] = next;
    else delete all[key];
    this.writeStartsOffOn(all);
  }

  loadAndPruneStartsOffOn(
    validByRef: ReadonlyMap<string, ReadonlySet<string>>,
  ): Record<string, string[]> {
    const saved = this.startsOffOn();
    const next: Record<string, string[]> = {};
    for (const [ref, tokens] of Object.entries(saved)) {
      const allowed = validByRef.get(ref);
      if (!allowed) continue;
      const kept = tokens.filter((token) => allowed.has(token));
      if (kept.length > 0) next[ref] = kept;
    }
    if (!isDeepStrictEqual(saved, next)) this.writeStartsOffOn(next);
    return next;
  }

  /** Each id's connection reference; an unreadable file reads as none, so every one is made again. */
  connections(): IntegrationConnectionRefs {
    try {
      return this.readConnections();
    } catch {
      return {};
    }
  }

  private readConnections(): IntegrationConnectionRefs {
    return connectionsSchema.parse(
      JSON.parse(readFileSync(join(this.root, CONNECTIONS_FILE), "utf8")),
    );
  }

  writeConnections(refs: IntegrationConnectionRefs): void {
    this.writeFile(CONNECTIONS_FILE, refs);
  }

  commandRecovery(): CommandRecovery {
    try {
      return commandRecoverySchema.parse(
        JSON.parse(readFileSync(join(this.root, COMMAND_RECOVERY_FILE), "utf8")),
      );
    } catch {
      return {};
    }
  }

  writeCommandRecovery(value: CommandRecovery): void {
    this.writeFile(COMMAND_RECOVERY_FILE, value);
  }

  /** INF-950: connection-bound grants live beside the older strict settings file. */
  approvals(): Record<string, Record<string, string>> {
    return this.readCached(
      APPROVALS_FILE,
      (text) => approvalsSchema.parse(JSON.parse(text)),
      cloneStringRecordMap,
      () => ({}),
      () => ({}),
    );
  }

  writeApprovals(value: Record<string, Record<string, string>>): void {
    this.writeFile(APPROVALS_FILE, value);
  }

  /**
   * Each action's saved places by connection reference (INF-7339 piece 2):
   * Always allow here, kept apart from `action-approvals.json`, whose shape
   * an older build reads strictly. An older build never reads this file, so
   * it runs none of these calls without a card. An unreadable file reads as
   * none, which asks again; each grant reads on its own, so one that does
   * not fit loses only itself, never the others the next write keeps.
   */
  places(): Record<string, Record<string, IntegrationPlaceGrant[]>> {
    return this.readCached(
      PLACES_FILE,
      (text) => {
        const saved = rawPlacesSchema.parse(JSON.parse(text));
        const places: Record<string, Record<string, IntegrationPlaceGrant[]>> = {};
        for (const [ref, actions] of Object.entries(saved))
          for (const [action, grants] of Object.entries(actions)) {
            const kept = grants.flatMap((grant) => {
              const read = placeGrantSchema.safeParse(grant);
              return read.success ? [read.data] : [];
            });
            if (kept.length) places[ref] = { ...(places[ref] ?? {}), [action]: kept };
          }
        return places;
      },
      clonePlaces,
      () => ({}),
      () => ({}),
    );
  }

  /**
   * The Always choices sent to each connection's place, by connection
   * reference (INF-9048). An unreadable file reads as none; each entry reads
   * on its own, so one that does not fit loses only itself.
   */
  placeKeeps(): Record<string, IntegrationPlaceKeep[]> {
    return this.readCached(
      PLACE_KEEPS_FILE,
      (text) => {
        const saved = rawPlaceKeepsSchema.parse(JSON.parse(text));
        const keeps: Record<string, IntegrationPlaceKeep[]> = {};
        for (const [ref, entries] of Object.entries(saved)) {
          const kept = entries.flatMap((entry) => {
            const read = placeKeepSchema.safeParse(entry);
            return read.success ? [read.data] : [];
          });
          if (kept.length) keeps[ref] = kept;
        }
        return keeps;
      },
      clonePlaceKeeps,
      () => ({}),
      () => ({}),
    );
  }

  /** Whether a choice would read back as kept; one that would not is never written. */
  placeKeepFits(keep: IntegrationPlaceKeep): boolean {
    return placeKeepSchema.safeParse(keep).success;
  }

  writePlaceKeeps(value: Record<string, IntegrationPlaceKeep[]>): void {
    this.writeFile(PLACE_KEEPS_FILE, value);
  }

  /** Retry deletion only if no saved connection can ever use the entries left behind. */
  pruneGrants<T>(before: Record<string, T>, after: Record<string, T>, write: () => void): void {
    if (isDeepStrictEqual(before, after)) return;
    try {
      write();
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        Object.values(this.readConnections()).some(
          ({ ref }) => !isDeepStrictEqual(before[ref], after[ref]),
        )
      )
        throw error;
      console.warn("[integrations] could not prune retired grants; will retry");
    }
  }

  /** Whether a place would read back as kept; one that would not is never written. */
  placeFits(grant: IntegrationPlaceGrant): boolean {
    return placeGrantSchema.safeParse(grant).success;
  }

  writePlaces(value: Record<string, Record<string, IntegrationPlaceGrant[]>>): void {
    this.writeFile(PLACES_FILE, value);
  }

  /**
   * Each action's rule mark by connection reference (INF-2993): a fresh one
   * whenever its rule or its switch changes, so an Allow for the rest of
   * this task chosen under an older mark has ended. An unreadable file reads
   * as none, which ends every allowance chosen under a mark.
   */
  ruleMarks(): Record<string, Record<string, string>> {
    return this.readCached(
      RULE_MARKS_FILE,
      (text) => ruleMarksSchema.parse(JSON.parse(text)),
      cloneStringRecordMap,
      () => ({}),
      () => ({}),
    );
  }

  writeRuleMarks(value: Record<string, Record<string, string>>): void {
    this.writeFile(RULE_MARKS_FILE, value);
  }

  /**
   * The actions the person set to Asks you on a connection whose place asks
   * itself (`IntegrationBinding.asksItself`), by connection reference: such
   * an action otherwise starts at Always allowed. A missing file holds none;
   * one that is there but unreadable answers undefined, so every such action
   * asks rather than lose a choice to ask.
   */
  chosenAsks(): Record<string, string[]> | undefined {
    return this.readCached(
      CHOSEN_ASKS_FILE,
      (text) => chosenAsksSchema.parse(JSON.parse(text)),
      cloneStringArrayMap,
      () => ({}),
      () => undefined,
    );
  }

  writeChosenAsks(value: Record<string, string[]>): void {
    this.writeFile(CHOSEN_ASKS_FILE, value);
  }

  /**
   * Cache a parsed grant file by its stat stamp (mtimeMs, ctimeMs, size, ino)
   * and invalidate on every writeFile call so in-process revocations and
   * external edits take effect immediately. Clones on return so caller
   * mutations cannot corrupt the cached snapshot; unreadable files are never
   * cached.
   */
  private readCached<T, E>(
    name: string,
    parse: (text: string) => T,
    clone: (value: T) => T,
    onMissing: () => T,
    onError: () => E,
  ): T | E {
    const file = join(this.root, name);
    let stat: Stats;
    try {
      stat = statSync(file);
    } catch (error) {
      this.fileCache.delete(name);
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return onMissing();
      return onError();
    }
    const cached = this.fileCache.get(name) as CachedFile<T> | undefined;
    if (cached && sameStamp(cached.stamp, stat)) return clone(cached.value);
    let text: string;
    let readStat: Stats;
    let fd: number | undefined;
    try {
      fd = openSync(file, "r");
      readStat = fstatSync(fd);
      text = readFileSync(fd, "utf8");
    } catch (error) {
      this.fileCache.delete(name);
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return onMissing();
      return onError();
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    try {
      const value = parse(text);
      this.fileCache.set(name, {
        stamp: {
          mtimeMs: readStat.mtimeMs,
          ctimeMs: readStat.ctimeMs,
          size: readStat.size,
          ino: readStat.ino,
          mode: readStat.mode,
        },
        value,
      });
      return clone(value);
    } catch {
      this.fileCache.delete(name);
      return onError();
    }
  }

  /** Write whole, never readable by anyone else even mid-write. */
  private writeFile(name: string, value: unknown): void {
    this.fileCache.delete(name);
    try {
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
      const file = join(this.root, name);
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
      renameSync(temp, file);
    } finally {
      this.fileCache.delete(name);
    }
  }
}
