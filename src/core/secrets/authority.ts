import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { PROJECT_KEY_PATTERN } from "../tasks/projectKey";
import { RemoteApprovals, type RemoteDecision } from "./approvals";
import {
  type CustodyRead,
  canonical,
  type RootKeys,
  type SecretCustody,
  sha256,
  writePrivateFile,
} from "./custody";
import { validRef } from "./vault";

export type RuleEffect = "never" | "ask" | "allow";

/**
 * One saved rule. `operation` is the operation key of a prepared recipient
 * (`recipient.ts`): the bound program, its snapshot digests, arguments, working
 * folder, variable mapping and delivery. Never and Ask may name no operation
 * (every use of that secret); Allow always names one - there is no wildcard Allow.
 */
export type Rule = {
  id: string;
  effect: RuleEffect;
  secret: string;
  operation?: string;
  /** The run in words, as its approval card named it (`runWords`); the page shows it, and it is never parsed. */
  note?: string;
};

/**
 * A device enrolled to approve from elsewhere (docs/secrets.md, "Remote
 * decisions"): a public key held for this purpose alone (P-256, or
 * the RSA-2048 key Windows Hello holds on a Windows PC), not the
 * device's paired-view identity. `generation` rises on every re-enrollment so
 * a decision signed under an older enrollment is refused.
 */
export type ApprovalDevice = {
  device: string;
  label: string;
  generation: number;
  /** SPKI DER, base64. */
  publicKey: string;
  /**
   * The paired device whose request offered this key, so Settings -> Devices
   * shows its switch and signed removals require that authenticated caller.
   * Pairing alone grants nothing without the enrolled key; older keys omit it.
   */
  paired?: string;
  /**
   * The paired computer that controls the home whose system confirmed this
   * device's setting up, while the home could not confirm the person
   * (docs/secrets.md, "Setting up from a computer that controls it"); absent
   * when the home confirmed it itself.
   */
  confirmedOn?: string;
};

/**
 * One secret's Always allowed (docs/secrets.md, "Always allowed"): any program
 * the crew runs from a task of a picked project, on a picked computer. A
 * grant is a separate kind from `Rule`, kept in its own list so a build that
 * predates it, which checks the rules and devices it knows and ignores any
 * other field, reads the record unchanged instead of as tampered.
 */
export type AlwaysAllowedRule = {
  id: string;
  secret: string;
  /** Project keys (`PROJECT_KEY_PATTERN`): at least one; there is no every-project grant. */
  projects: string[];
  /** `GRANT_HOME_COMPUTER` for the first mate's computer, or a computer that runs work by its id; at least one. */
  computers: string[];
};

/** The protected record that produces authority: rules, approval devices and the home they bind to. */
export type Authority = {
  /** This enforcing home. A remote decision names it, so it cannot be replayed at another. */
  home: string;
  revision: number;
  rules: Rule[];
  devices: ApprovalDevice[];
  /** Absent until the first grant is saved and again once the last is removed, so a record with none reads as it always did. */
  grants?: AlwaysAllowedRule[];
};

/** Where a crew run comes from, as the host's own records say: never the request. */
export type RunPlace = { project?: string; computer: string };

export type Evaluation = { effect: RuleEffect; matched: string[]; grant?: string };

/** What a proposed record carries beyond the rules and devices it always names. */
type Next = Pick<Authority, "rules" | "devices" | "grants">;

/** The head keeps this exact shape: a build before grants parses it strictly. */
type Head = { revision: number; digest: string };
type Stored = { authority: Authority; mac: string };
/**
 * A copy of the grant list kept beside the record, so Always allowed survives
 * a save by a build that predates it, which rewrites the record without the
 * list (docs/secrets.md, "Always allowed"). It never holds a grant the record
 * lacks: a save writes the grants both records keep before the head moves.
 */
type KeptGrants = {
  home: string;
  through: number;
  grants: AlwaysAllowedRule[];
  mac: string;
};

// Only this process can still finish its native writes. Reopening an owner
// is not restarting that writer; keep its candidate until the head confirms it.
const pendingWrites = new Set<string>();

/**
 * The authority record (docs/secrets.md, "Protected rules"). Its check is
 * keyed by custody and its head - revision and digest - lives in custody too,
 * so an agent-written file, an edited one or an older valid one is refused:
 * rules then answer `tampered` and every use is unavailable until the captain
 * restores a backup or starts over, each under fresh authentication (owned by
 * ProtectedSecrets). Saving writes the next record, moves the head, then
 * renames, so an interruption leaves one record that matches the head.
 */
export class ProtectedAuthority {
  /** A lost reply or failed rename needs reopening, never another save over the pending record. */
  private uncertain = false;
  private constructor(
    private readonly dir: string,
    private readonly keys: RootKeys,
    private readonly custody: SecretCustody,
    private current: Authority,
  ) {}

  static async load(
    dir: string,
    keys: RootKeys,
    custody: SecretCustody,
  ): Promise<ProtectedAuthority | "tampered" | "locked" | "unavailable"> {
    let head: CustodyRead;
    try {
      head = await custody.read("authority-head");
    } catch {
      return "unavailable";
    }
    if (head.kind === "locked" || head.kind === "unavailable") return head.kind;
    const file = join(dir, "authority.json");
    const next = join(dir, "authority.next.json");
    const stored = await readStored(file);
    if (head.kind === "absent") {
      // A first open: no head was ever stored. A record without a head was not
      // written here. A pending record may still acquire its native head
      // after a lost response; absence now is not a definite write refusal.
      if (stored !== undefined || (await exists(file))) return "tampered";
      if (await exists(next)) {
        if (pendingWrites.has(await realpath(dir))) return "unavailable";
        // A prior process stopped before committing the first authority.
        // Do not replay that candidate; initialize a new, empty authority.
        await rm(next);
      }
      const fresh: Authority = { home: randomUUID(), revision: 0, rules: [], devices: [] };
      const authority = new ProtectedAuthority(dir, keys, custody, fresh);
      return (await authority.write(fresh)) === "stored" ? authority : "unavailable";
    }
    let expected: Head;
    try {
      expected = JSON.parse(head.bytes.toString("utf8")) as Head;
    } catch {
      return "tampered";
    }
    const matches = (candidate: Stored | undefined) =>
      candidate !== undefined &&
      keys.verify("authority", canonical(candidate.authority), candidate.mac) &&
      candidate.authority.revision === expected.revision &&
      sha256(canonical(candidate.authority)) === expected.digest &&
      validAuthority(candidate.authority);
    const pending = await readStored(next);
    if (matches(stored)) {
      if (await exists(next)) {
        if (pendingWrites.has(await realpath(dir))) return "unavailable";
        // The prior writer has stopped and the readable head still commits
        // this record. Drop its unconfirmed successor, never retry its save.
        await rm(next);
      }
      return ProtectedAuthority.keptOnOpen(dir, keys, custody, (stored as Stored).authority);
    }
    if (matches(pending)) {
      await rename(next, file);
      pendingWrites.delete(await realpath(dir));
      return ProtectedAuthority.keptOnOpen(dir, keys, custody, (pending as Stored).authority);
    }
    return "tampered";
  }

  get authority(): Authority {
    return structuredClone(this.current);
  }

  /** What the captain approves before a save: the digest of the next revision. */
  proposal(next: Next): { authority: Authority; digest: string } {
    // Left out, the grants stay as saved, so every change to rules or devices keeps them.
    const grants = next.grants ?? this.current.grants;
    const authority: Authority = {
      home: this.current.home,
      revision: this.current.revision + 1,
      rules: next.rules,
      devices: next.devices,
      ...(grants !== undefined ? { grants } : {}),
    };
    return { authority, digest: sha256(canonical(authority)) };
  }

  /**
   * The record with the grants an older build's save dropped put back, and the
   * kept copy brought in step with a record that carries its own list, which
   * covers a stop between the head moving and the copy following.
   */
  private static async keptOnOpen(
    dir: string,
    keys: RootKeys,
    custody: SecretCustody,
    record: Authority,
  ): Promise<ProtectedAuthority> {
    const kept = await readKept(dir, keys, record);
    if (record.grants !== undefined) {
      const loaded = new ProtectedAuthority(dir, keys, custody, record);
      if (
        !kept ||
        kept.through !== record.revision ||
        canonical(kept.grants) !== canonical(record.grants)
      )
        await loaded.keepGrants(record.grants, record.revision).catch(() => {});
      return loaded;
    }
    return new ProtectedAuthority(
      dir,
      keys,
      custody,
      kept && kept.grants.length > 0 && kept.through < record.revision
        ? { ...record, grants: kept.grants }
        : record,
    );
  }

  /** The challenge is held by its Settings question, separately from use approvals. */
  removal(next: Next, paired: string, expires: number, now: () => number) {
    const current = this.current;
    if (
      next.rules.length + next.devices.length !==
        current.rules.length + current.devices.length - 1 ||
      !isSubsequence(current.rules, next.rules) ||
      !isSubsequence(current.devices, next.devices) ||
      (next.grants !== undefined && canonical(next.grants) !== canonical(current.grants ?? []))
    )
      return undefined;
    return this.signed(next, paired, expires, now);
  }

  /**
   * A change to the Always allowed list alone, signed by an enrolled approving
   * device: every rule and device stays as it is, so the signature covers
   * nothing else.
   */
  grantChange(next: Next, paired: string, expires: number, now: () => number) {
    const current = this.current;
    if (
      next.grants === undefined ||
      canonical(next.rules) !== canonical(current.rules) ||
      canonical(next.devices) !== canonical(current.devices) ||
      canonical(next.grants) === canonical(current.grants ?? [])
    )
      return undefined;
    return this.signed(next, paired, expires, now);
  }

  private signed(next: Next, paired: string, expires: number, now: () => number) {
    const current = this.current;
    if (!paired || !current.devices.some((device) => device.paired === paired)) return undefined;
    const { authority, digest } = this.proposal(structuredClone(next));
    const request = `authority:${randomUUID()}`;
    const remote = new RemoteApprovals(now);
    const challenge = remote.challenge(request, digest, expires);
    if (!challenge) return undefined;
    return {
      authority,
      challenge: { ...challenge, request, home: current.home, digest },
      consume: (proof: RemoteDecision | undefined) => {
        if (this.current !== current) return false;
        const devices = this.current.devices.filter((device) => device.paired === paired);
        return !!remote.consume(proof, { home: current.home, request, digest, devices });
      },
    };
  }

  /**
   * A setup a computer that controls the home confirmed (`controller`): the
   * next revision keeps every rule and every other device as they are and
   * adds, or replaces at a higher generation, exactly one device recorded as
   * confirmed on that computer. Undefined for any other change, so this way
   * never removes a device or touches a decision.
   */
  enrollment(next: Next, controller: string): { authority: Authority; digest: string } | undefined {
    const current = this.current;
    const added = next.devices.filter(
      (device) => !current.devices.some((kept) => canonical(kept) === canonical(device)),
    );
    const [device] = added;
    if (!controller || added.length !== 1 || !device || device.confirmedOn !== controller)
      return undefined;
    const before = current.devices.find((kept) => kept.device === device.device);
    const others = (devices: readonly ApprovalDevice[]) =>
      devices.filter((one) => one.device !== device.device);
    if (
      canonical(next.rules) !== canonical(current.rules) ||
      (next.grants !== undefined && canonical(next.grants) !== canonical(current.grants ?? [])) ||
      canonical(others(next.devices)) !== canonical(others(current.devices)) ||
      device.generation !== (before?.generation ?? 0) + 1
    )
      return undefined;
    return this.proposal(structuredClone(next));
  }

  /** Save a revision the caller has already checked fresh authentication for. */
  async save(authority: Authority): Promise<"stored" | "invalid" | "locked" | "unavailable"> {
    if (authority.home !== this.current.home || authority.revision !== this.current.revision + 1)
      return "invalid";
    if (!validAuthority(authority)) return "invalid";
    const written = await this.write(authority);
    if (written === "stored") this.current = structuredClone(authority);
    return written;
  }

  /**
   * Never precedes Ask, then Allow; every required secret must pass; no match
   * asks, except that where none of those rules meets a secret, a grant for
   * the run's project and computer allows it last ("Always allowed"). A run
   * may answer to more than one key (`PreparedRecipient.operations`): a rule
   * naming any of them meets it.
   */
  evaluate(secrets: string[], operation: string | readonly string[], place?: RunPlace): Evaluation {
    return evaluateRules(this.current.rules, secrets, operation, this.current.grants, place);
  }

  private async keepGrants(grants: AlwaysAllowedRule[], through: number): Promise<void> {
    const body = { home: this.current.home, through, grants };
    const kept: KeptGrants = { ...body, mac: this.keys.mac("authority", keptText(body)) };
    await writePrivateFile(join(this.dir, "grants.json"), JSON.stringify(kept));
  }

  private async write(authority: Authority): Promise<"stored" | "locked" | "unavailable"> {
    if (this.uncertain) throw new Error("Reopen Secrets to reconcile the pending authority write.");
    const text = canonical(authority);
    const stored: Stored = { authority, mac: this.keys.mac("authority", text) };
    const next = join(this.dir, "authority.next.json");
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const home = await realpath(this.dir);
    if (pendingWrites.has(home))
      throw new Error("Reopen Secrets to reconcile the pending authority write.");
    pendingWrites.add(home);
    let attempted = false;
    try {
      // A stop after the head moves must not leave a removed grant in the kept copy.
      const before = this.current.grants ?? [];
      if (before.length > 0) {
        const keep = before.filter((grant) =>
          (authority.grants ?? []).some((next) => canonical(next) === canonical(grant)),
        );
        try {
          await this.keepGrants(keep, this.current.revision);
        } catch {
          pendingWrites.delete(home);
          return "unavailable";
        }
      }
      await writePrivateFile(next, JSON.stringify(stored));
      attempted = true;
      const head: Head = { revision: authority.revision, digest: sha256(text) };
      const moved = await this.custody.write("authority-head", Buffer.from(JSON.stringify(head)));
      if (moved !== "stored") {
        await rm(next, { force: true });
        pendingWrites.delete(home);
        return moved;
      }
      await rename(next, join(this.dir, "authority.json"));
      pendingWrites.delete(home);
      // Best effort: the copy written before the head moved is already safe, only smaller.
      await this.keepGrants(authority.grants ?? [], authority.revision).catch(() => {});
      return "stored";
    } catch (error) {
      this.uncertain = attempted;
      if (!attempted) pendingWrites.delete(home);
      throw error;
    }
  }
}

/** Every secret a saved rule or grant names, so a new entry never takes a reference one still binds. */
export function savedRefs(authority: Pick<Authority, "rules" | "grants"> | undefined): string[] {
  return [
    ...(authority?.rules.map((rule) => rule.secret) ?? []),
    ...(authority?.grants?.map((grant) => grant.secret) ?? []),
  ];
}

/** Whether a grant covers a run: a picked project and a picked computer, both known from the host's own records. */
function grantCovers(
  grant: AlwaysAllowedRule,
  secret: string,
  place: RunPlace | undefined,
): boolean {
  return (
    grant.secret === secret &&
    !!place?.project &&
    grant.projects.includes(place.project) &&
    grant.computers.includes(place.computer)
  );
}

/** Metadata-only rehearsal and the live check share this one evaluation. */
export function evaluateRules(
  rules: Rule[],
  secrets: string[],
  operation: string | readonly string[],
  grants: readonly AlwaysAllowedRule[] = [],
  place?: RunPlace,
): Evaluation {
  const keys: readonly string[] = typeof operation === "string" ? [operation] : operation;
  const matched: string[] = [];
  const grantIds: string[] = [];
  const effects = secrets.map((secret) => {
    const applies = rules.filter(
      (rule) =>
        rule.secret === secret && (rule.operation === undefined || keys.includes(rule.operation)),
    );
    for (const effect of ["never", "ask", "allow"] as const) {
      const hits = applies.filter((rule) => rule.effect === effect);
      if (hits.length > 0) {
        matched.push(...hits.map((rule) => rule.id));
        return effect;
      }
    }
    const grant = grants.find((one) => grantCovers(one, secret, place));
    if (grant) {
      grantIds.push(grant.id);
      return "allow" as const;
    }
    return "ask" as const;
  });
  const effect: RuleEffect =
    secrets.length === 0
      ? "ask"
      : effects.includes("never")
        ? "never"
        : effects.every((one) => one === "allow")
          ? "allow"
          : "ask";
  // A grant counts only when the whole run is allowed: beside a secret that asks it matches nothing,
  // so an exact-run or task allowance still covers the run as it would with no grant.
  const grantedRun = effect === "allow" && grantIds.length > 0;
  if (grantedRun) matched.push(...grantIds);
  return {
    effect,
    matched: [...new Set(matched)],
    ...(grantedRun && place?.project ? { grant: place.project } : {}),
  };
}

/** Domain-separated from the record's own check, which signs the bare record. */
function keptText(body: { home: string; through: number; grants: AlwaysAllowedRule[] }) {
  return `grants:${canonical(body)}`;
}

/** The kept copy when it is this home's own, passes its check and holds a valid list. */
async function readKept(
  dir: string,
  keys: RootKeys,
  record: Authority,
): Promise<KeptGrants | undefined> {
  let kept: KeptGrants;
  try {
    kept = JSON.parse(await readFile(join(dir, "grants.json"), "utf8")) as KeptGrants;
  } catch {
    return undefined;
  }
  const valid =
    !!kept &&
    kept.home === record.home &&
    Number.isInteger(kept.through) &&
    Array.isArray(kept.grants) &&
    keys.verify(
      "authority",
      keptText({ home: kept.home, through: kept.through, grants: kept.grants }),
      kept.mac,
    ) &&
    validGrants(kept.grants);
  return valid ? kept : undefined;
}

function validAuthority(authority: Authority): boolean {
  const ids = new Set<string>();
  const devices = new Set<string>();
  return (
    typeof authority.home === "string" &&
    authority.home.length > 0 &&
    Number.isInteger(authority.revision) &&
    authority.revision >= 0 &&
    Array.isArray(authority.rules) &&
    authority.rules.every((rule) => {
      const fresh = typeof rule.id === "string" && rule.id.length > 0 && !ids.has(rule.id);
      ids.add(rule.id);
      return (
        fresh &&
        ["never", "ask", "allow"].includes(rule.effect) &&
        validRef(rule.secret) &&
        (rule.operation === undefined || /^[0-9a-f]{64}$/.test(rule.operation)) &&
        (rule.effect !== "allow" || rule.operation !== undefined) &&
        (rule.note === undefined || typeof rule.note === "string")
      );
    }) &&
    validGrants(authority.grants) &&
    Array.isArray(authority.devices) &&
    authority.devices.every((device) => {
      const fresh = typeof device.device === "string" && !devices.has(device.device);
      devices.add(device.device);
      return (
        fresh &&
        device.device.length > 0 &&
        typeof device.label === "string" &&
        Number.isInteger(device.generation) &&
        device.generation > 0 &&
        typeof device.publicKey === "string" &&
        device.publicKey.length > 0 &&
        (device.paired === undefined ||
          (typeof device.paired === "string" && device.paired.length > 0)) &&
        (device.confirmedOn === undefined ||
          (typeof device.confirmedOn === "string" && device.confirmedOn.length > 0))
      );
    })
  );
}

/**
 * A grant list this build writes: unique ids, one grant per secret, at least
 * one project and one computer each. An older build never calls this.
 */
function validGrants(grants: AlwaysAllowedRule[] | undefined): boolean {
  if (grants === undefined) return true;
  if (!Array.isArray(grants)) return false;
  const ids = new Set<string>();
  const secrets = new Set<string>();
  return grants.every((grant) => {
    const fresh =
      typeof grant?.id === "string" &&
      grant.id.length > 0 &&
      !ids.has(grant.id) &&
      !secrets.has(grant.secret);
    ids.add(grant?.id);
    secrets.add(grant?.secret);
    const names = (list: unknown, ok: (name: string) => boolean) =>
      Array.isArray(list) &&
      list.length > 0 &&
      new Set(list).size === list.length &&
      list.every((name) => typeof name === "string" && ok(name));
    return (
      fresh &&
      validRef(grant.secret) &&
      names(grant.projects, (name) => PROJECT_KEY_PATTERN.test(name)) &&
      names(grant.computers, (name) => name.length > 0 && name.length <= 128)
    );
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readStored(path: string): Promise<Stored | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Stored;
    return parsed && typeof parsed === "object" && parsed.authority ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Unchanged members must keep their order and multiplicity as well as their fields. */
function isSubsequence<T>(current: readonly T[], next: readonly T[]): boolean {
  let at = 0;
  for (const member of current) {
    if (at < next.length && canonical(member) === canonical(next[at])) at += 1;
  }
  return at === next.length;
}
