import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type AlwaysAllowedRule, evaluateRules, ProtectedAuthority, type Rule } from "./authority";
import { canonical, RootKeys, sha256 } from "./custody";

// Intent: INF-1085's saved settings (new policy Ask; Never overrides Ask, then
// Allow; every required secret evaluated) and INF-1105's protected rules: an
// agent-written, edited or rolled-back authority record grants nothing.
const DEPLOY = sha256("operation: /bin/sh scripts/deploy-staging.sh");
const MIGRATE = sha256("operation: /usr/bin/env node scripts/migrate.mjs");

describe("rule evaluation", () => {
  const rules: Rule[] = [
    { id: "allow-deploy", effect: "allow", secret: "staging-deploy", operation: DEPLOY },
    { id: "allow-db", effect: "allow", secret: "staging-db", operation: DEPLOY },
    { id: "ask-db-migrate", effect: "ask", secret: "staging-db", operation: MIGRATE },
    { id: "allow-db-migrate", effect: "allow", secret: "staging-db", operation: MIGRATE },
    { id: "never-prod", effect: "never", secret: "prod-deploy" },
    { id: "allow-prod", effect: "allow", secret: "prod-deploy", operation: DEPLOY },
  ];

  it("allows only when every secret has a matching Allow", () => {
    expect(evaluateRules(rules, ["staging-db", "staging-deploy"], DEPLOY)).toEqual({
      effect: "allow",
      matched: ["allow-db", "allow-deploy"],
    });
    expect(evaluateRules(rules, ["staging-deploy", "staging-api"], DEPLOY).effect).toBe("ask");
    expect(evaluateRules(rules, ["staging-deploy"], MIGRATE)).toEqual({
      effect: "ask",
      matched: [],
    });
  });

  it("puts Never before Ask and Ask before Allow", () => {
    expect(evaluateRules(rules, ["staging-deploy", "prod-deploy"], DEPLOY)).toEqual({
      effect: "never",
      matched: ["allow-deploy", "never-prod"],
    });
    expect(evaluateRules(rules, ["staging-db"], MIGRATE)).toEqual({
      effect: "ask",
      matched: ["ask-db-migrate"],
    });
  });

  // INF-7339's plan, piece 5: a run inside a task's working copy answers to
  // its project key and the folder-bound key a decision saved before named,
  // so an Ask saved on either one still outranks an Allow on the other.
  it("meets a rule naming any of a run's keys, Ask before Allow across them", () => {
    const PROJECT = sha256("operation: /bin/sh deploy-staging.sh in repo-website");
    const across: Rule[] = [
      { id: "allow-project", effect: "allow", secret: "staging-deploy", operation: PROJECT },
      { id: "ask-folder", effect: "ask", secret: "staging-deploy", operation: DEPLOY },
    ];
    expect(evaluateRules(across, ["staging-deploy"], [PROJECT, DEPLOY])).toEqual({
      effect: "ask",
      matched: ["ask-folder"],
    });
    expect(evaluateRules(across, ["staging-deploy"], [PROJECT])).toEqual({
      effect: "allow",
      matched: ["allow-project"],
    });
  });
});

async function owner(dir: string, custody = disposableCustody()) {
  const keys = await RootKeys.open(custody, { initialize: true, hasRecords: false });
  if (typeof keys === "string") throw new Error(keys);
  return { keys, custody, load: () => ProtectedAuthority.load(dir, keys, custody) };
}

async function loaded(load: () => ReturnType<typeof ProtectedAuthority.load>) {
  const authority = await load();
  if (typeof authority === "string") throw new Error(authority);
  return authority;
}

const allowDeploy: Rule = {
  id: "allow-deploy",
  effect: "allow",
  secret: "staging-deploy",
  operation: DEPLOY,
};

describe("protected authority record", () => {
  it("refuses an edited record, an older valid one and one written without a head", async () => {
    const dir = scratchDir("secrets-authority-");
    const { load } = await owner(dir);
    const authority = await loaded(load);
    expect(
      await authority.save(authority.proposal({ rules: [allowDeploy], devices: [] }).authority),
    ).toBe("stored");
    const file = join(dir, "authority.json");
    copyFileSync(file, `${file}.revision-1`);
    expect(await authority.save(authority.proposal({ rules: [], devices: [] }).authority)).toBe(
      "stored",
    );
    expect((await loaded(load)).evaluate(["staging-deploy"], DEPLOY).effect).toBe("ask");

    // Rolled back: a genuine earlier revision, put back by a same-user program.
    copyFileSync(`${file}.revision-1`, file);
    expect(await load()).toBe("tampered");

    // Edited: the current record with an Allow added and the old check left in place.
    const fresh = scratchDir("secrets-authority-");
    const second = await owner(fresh);
    await loaded(second.load);
    const record = JSON.parse(readFileSync(join(fresh, "authority.json"), "utf8"));
    record.authority.rules.push(allowDeploy);
    writeFileSync(join(fresh, "authority.json"), JSON.stringify(record));
    expect(await second.load()).toBe("tampered");

    // Written by an agent into an owner that never stored a head.
    const planted = scratchDir("secrets-authority-");
    writeFileSync(join(planted, "authority.json"), JSON.stringify(record));
    expect(await (await owner(planted)).load()).toBe("tampered");
  });

  it("refuses an Allow that names no operation", async () => {
    const dir = scratchDir("secrets-authority-");
    const authority = await loaded((await owner(dir)).load);
    const wildcard = { id: "allow-any", effect: "allow" as const, secret: "staging-deploy" };
    expect(
      await authority.save(authority.proposal({ rules: [wildcard], devices: [] }).authority),
    ).toBe("invalid");
  });

  it("finishes a save interrupted after its head moved, and drops one interrupted before", async () => {
    const dir = scratchDir("secrets-authority-");
    const { load, custody } = await owner(dir);
    const authority = await loaded(load);
    const file = join(dir, "authority.json");
    copyFileSync(file, `${file}.revision-0`);
    await authority.save(authority.proposal({ rules: [allowDeploy], devices: [] }).authority);
    // The head moved to revision 1; the rename to the current name never happened.
    renameSync(file, join(dir, "authority.next.json"));
    renameSync(`${file}.revision-0`, file);
    const resumed = await loaded(load);
    expect(resumed.authority.revision).toBe(1);
    expect(existsSync(join(dir, "authority.next.json"))).toBe(false);

    custody.state = "unavailable";
    expect(await resumed.save(resumed.proposal({ rules: [], devices: [] }).authority)).toBe(
      "unavailable",
    );
    custody.state = "open";
    expect((await loaded(load)).authority.revision).toBe(1);
    expect(existsSync(join(dir, "authority.next.json"))).toBe(false);
  });
});

// Intent: outside request #372, the approved plan's part B - a computer that
// controls a home that cannot confirm the person confirms only setting up one
// approving device there; that way never changes a decision or another device.
describe("a setup a controlling computer confirmed", () => {
  const STUDIO = {
    device: "studio-key",
    label: "Studio Mac",
    generation: 1,
    publicKey: "MFkw-studio",
  };
  const air = (generation: number, confirmedOn = "paired-macbook-air") => ({
    device: "air-key",
    label: "MacBook Air",
    generation,
    publicKey: `MFkw-air-${generation}`,
    paired: "paired-macbook-air",
    confirmedOn,
  });

  it("adds or replaces one device recorded as confirmed there, and nothing else", async () => {
    const authority = await loaded((await owner(scratchDir("secrets-authority-"))).load);
    expect(
      await authority.save(
        authority.proposal({ rules: [allowDeploy], devices: [STUDIO] }).authority,
      ),
    ).toBe("stored");
    const controller = "paired-macbook-air";
    const rules = [allowDeploy];
    // Each refused: another rule set, a device dropped, two added, a wrong
    // generation, or confirmed on another computer than the one named.
    for (const next of [
      { rules: [], devices: [STUDIO, air(1)] },
      { rules, devices: [air(1)] },
      { rules, devices: [STUDIO, air(1), { ...air(1), device: "second-key" }] },
      { rules, devices: [STUDIO, air(2)] },
      { rules, devices: [STUDIO, air(1, "paired-studio-pc")] },
      { rules, devices: [{ ...STUDIO, label: "Renamed" }, air(1)] },
    ])
      expect(authority.enrollment(next, controller)).toBeUndefined();
    const added = authority.enrollment({ rules, devices: [STUDIO, air(1)] }, controller);
    expect(added && (await authority.save(added.authority))).toBe("stored");
    const replaced = authority.enrollment({ rules, devices: [STUDIO, air(2)] }, controller);
    expect(replaced?.authority.devices).toEqual([STUDIO, air(2)]);
  });
});

// Intent: the captain's slice 3 - Always allowed is a new rule kind that comes
// last (Never, Ask, an exact-run Allow, then Always allowed), every secret in a
// run must allow it, and an older build reads a record holding grants
// unchanged, never as tampered (docs/secrets.md, "Always allowed").
const STAGING_GRANT: AlwaysAllowedRule = {
  id: "grant-staging",
  secret: "staging-deploy",
  projects: ["WEB"],
  computers: ["home", "work-1"],
};
const IN_WEB = { project: "WEB", computer: "home" };

describe("Always allowed in rule evaluation", () => {
  const grants = [STAGING_GRANT, { ...STAGING_GRANT, id: "grant-db", secret: "staging-db" }];

  it("allows a run in a picked project on a picked computer and names the grant", () => {
    expect(evaluateRules([], ["staging-deploy"], DEPLOY, grants, IN_WEB)).toEqual({
      effect: "allow",
      matched: ["grant-staging"],
      grant: "WEB",
    });
  });

  it("asks for another project, another computer, no project, and a secret with no grant", () => {
    const asks = (place: Parameters<typeof evaluateRules>[4], secrets = ["staging-deploy"]) =>
      evaluateRules([], secrets, DEPLOY, grants, place).effect;
    expect(asks({ project: "DOCS", computer: "home" })).toBe("ask");
    expect(asks({ project: "WEB", computer: "work-2" })).toBe("ask");
    expect(asks({ computer: "home" })).toBe("ask");
    expect(asks(undefined)).toBe("ask");
    expect(asks(IN_WEB, ["staging-deploy", "prod-deploy"])).toBe("ask");
  });

  it("puts a grant after Never, Ask and an exact Allow", () => {
    const secret = "staging-deploy";
    expect(
      evaluateRules([{ id: "never", effect: "never", secret }], [secret], DEPLOY, grants, IN_WEB)
        .effect,
    ).toBe("never");
    expect(
      evaluateRules([{ id: "ask", effect: "ask", secret }], [secret], DEPLOY, grants, IN_WEB),
    ).toEqual({ effect: "ask", matched: ["ask"] });
    // An exact Allow already allows it, so the run is not marked as Always allowed.
    expect(evaluateRules([allowDeploy], [secret], DEPLOY, grants, IN_WEB)).toEqual({
      effect: "allow",
      matched: ["allow-deploy"],
    });
    // An Ask naming another run leaves the grant to decide.
    expect(
      evaluateRules(
        [{ id: "ask-other", effect: "ask", secret, operation: MIGRATE }],
        [secret],
        DEPLOY,
        grants,
        IN_WEB,
      ).effect,
    ).toBe("allow");
  });

  it("lets a run with a grant on one secret and an exact Allow on another run", () => {
    const rules: Rule[] = [{ ...allowDeploy, secret: "staging-db" }];
    const run = evaluateRules(rules, ["staging-deploy", "staging-db"], DEPLOY, grants, IN_WEB);
    expect(run).toEqual({
      effect: "allow",
      matched: ["allow-deploy", "grant-staging"],
      grant: "WEB",
    });
  });
});

describe("a record holding grants", () => {
  /**
   * What a build before grants checks of a stored record: the check, the
   * head's revision and digest, and the shape of its rules and devices. It
   * never looks at another field, so a grants list is neither read nor refused.
   */
  async function olderBuildReads(
    dir: string,
    keys: RootKeys,
    custody: ReturnType<typeof disposableCustody>,
  ) {
    const stored = JSON.parse(readFileSync(join(dir, "authority.json"), "utf8"));
    const head = await custody.read("authority-head");
    if (head.kind !== "value") throw new Error(head.kind);
    const expected = JSON.parse(head.bytes.toString("utf8"));
    const { authority, mac } = stored;
    return (
      keys.verify("authority", canonical(authority), mac) &&
      authority.revision === expected.revision &&
      sha256(canonical(authority)) === expected.digest &&
      authority.rules.every(
        (rule: Rule) =>
          ["never", "ask", "allow"].includes(rule.effect) &&
          (rule.effect !== "allow" || rule.operation !== undefined),
      )
    );
  }

  /**
   * A save by a build that predates grants: the next revision of the rules and
   * devices it knows, its own check, and a head of revision and digest only.
   */
  async function olderBuildSaves(
    dir: string,
    keys: RootKeys,
    custody: ReturnType<typeof disposableCustody>,
    rules: Rule[],
  ) {
    const stored = JSON.parse(readFileSync(join(dir, "authority.json"), "utf8"));
    const next = {
      home: stored.authority.home,
      revision: stored.authority.revision + 1,
      rules,
      devices: stored.authority.devices,
    };
    const text = canonical(next);
    writeFileSync(
      join(dir, "authority.json"),
      JSON.stringify({ authority: next, mac: keys.mac("authority", text) }),
    );
    await custody.write(
      "authority-head",
      Buffer.from(JSON.stringify({ revision: next.revision, digest: sha256(text) })),
    );
  }

  it("keeps the grants when a build that predates them saves the record, and writes them back at the next save", async () => {
    const dir = scratchDir("secrets-authority-");
    const { keys, custody, load } = await owner(dir);
    const authority = await loaded(load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    await olderBuildSaves(dir, keys, custody, [allowDeploy]);
    const after = await loaded(load);
    expect(after.authority.rules).toEqual([allowDeploy]);
    expect(after.authority.grants).toEqual([STAGING_GRANT]);
    expect(after.evaluate(["staging-deploy"], DEPLOY, IN_WEB).effect).toBe("allow");
    await after.save(after.proposal({ rules: [allowDeploy], devices: [] }).authority);
    expect((await loaded(load)).authority.grants).toEqual([STAGING_GRANT]);
  });

  it("never brings back grants the person removed, even after an older build saved", async () => {
    const dir = scratchDir("secrets-authority-");
    const { keys, custody, load } = await owner(dir);
    const authority = await loaded(load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    await authority.save(authority.proposal({ rules: [], devices: [], grants: [] }).authority);
    await olderBuildSaves(dir, keys, custody, [allowDeploy]);
    expect((await loaded(load)).authority.grants).toBeUndefined();
  });

  it("writes a head a build before grants parses strictly, with no key beyond revision and digest", async () => {
    const dir = scratchDir("secrets-authority-");
    const { custody, load } = await owner(dir);
    const authority = await loaded(load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    const head = await custody.read("authority-head");
    if (head.kind !== "value") throw new Error(head.kind);
    expect(Object.keys(JSON.parse(head.bytes.toString("utf8"))).sort()).toEqual([
      "digest",
      "revision",
    ]);
  });

  it("refuses a removal it cannot first make safe in the kept copy, so no removed grant can come back", async () => {
    const dir = scratchDir("secrets-authority-");
    const { load } = await owner(dir);
    const authority = await loaded(load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    rmSync(join(dir, "grants.json"));
    mkdirSync(join(dir, "grants.json"));
    const removal = authority.proposal({ rules: [], devices: [], grants: [] });
    expect(await authority.save(removal.authority)).toBe("unavailable");
    expect((await loaded(load)).authority.grants).toEqual([STAGING_GRANT]);
  });

  it("keeps only the grants both records hold in the copy written before the head moves, so a failed later write still leaves a removed grant out", async () => {
    const dir = scratchDir("secrets-authority-");
    const { keys, custody, load } = await owner(dir);
    const authority = await loaded(load);
    const other = { ...STAGING_GRANT, id: "g2", secret: "other-key" };
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT, other] }).authority,
    );
    const write = custody.write.bind(custody);
    let beforeHead = "";
    custody.write = async (slot, bytes) => {
      if (slot === "authority-head") beforeHead = readFileSync(join(dir, "grants.json"), "utf8");
      const stored = await write(slot, bytes);
      if (slot === "authority-head") {
        // The write after the rename then fails, as a full disk would.
        rmSync(join(dir, "grants.json"));
        mkdirSync(join(dir, "grants.json"));
      }
      return stored;
    };
    const removal = authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] });
    expect(await authority.save(removal.authority)).toBe("stored");
    // The failed write left the copy as it was before the head moved.
    rmSync(join(dir, "grants.json"), { recursive: true });
    writeFileSync(join(dir, "grants.json"), beforeHead);
    custody.write = write;
    await olderBuildSaves(dir, keys, custody, [allowDeploy]);
    expect((await loaded(load)).authority.grants).toEqual([STAGING_GRANT]);
  });

  it("brings a stale kept copy in step with the record when it opens, so a removed grant stays removed after an older build saves", async () => {
    const dir = scratchDir("secrets-authority-");
    const { keys, custody, load } = await owner(dir);
    const authority = await loaded(load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    const path = join(dir, "grants.json");
    const full = readFileSync(path, "utf8");
    await authority.save(authority.proposal({ rules: [], devices: [], grants: [] }).authority);
    writeFileSync(path, full);
    await loaded(load);
    await olderBuildSaves(dir, keys, custody, [allowDeploy]);
    expect((await loaded(load)).authority.grants).toBeUndefined();
  });

  it("ignores an older kept copy put back after the person removed the grant", async () => {
    const dir = scratchDir("secrets-authority-");
    const { load } = await owner(dir);
    const authority = await loaded(load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    const path = join(dir, "grants.json");
    const before = readFileSync(path, "utf8");
    await authority.save(authority.proposal({ rules: [], devices: [], grants: [] }).authority);
    writeFileSync(path, before);
    expect((await loaded(load)).authority.grants).toEqual([]);
  });

  it("ignores a kept copy whose check fails", async () => {
    const dir = scratchDir("secrets-authority-");
    const { keys, custody, load } = await owner(dir);
    const authority = await loaded(load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    const path = join(dir, "grants.json");
    const kept = JSON.parse(readFileSync(path, "utf8"));
    kept.grants = [{ ...STAGING_GRANT, projects: ["WEB", "DOC"] }];
    writeFileSync(path, JSON.stringify(kept));
    await olderBuildSaves(dir, keys, custody, [allowDeploy]);
    expect((await loaded(load)).authority.grants).toBeUndefined();
  });

  it("matches nothing for a run another secret still asks, so a task allowance stays available", () => {
    const evaluation = evaluateRules(
      [],
      ["staging-deploy", "unlisted"],
      DEPLOY,
      [STAGING_GRANT],
      IN_WEB,
    );
    expect(evaluation).toEqual({ effect: "ask", matched: [] });
  });

  it("reads unchanged to an older build, and a newer build reloads the grants", async () => {
    const dir = scratchDir("secrets-authority-");
    const { keys, custody, load } = await owner(dir);
    const authority = await loaded(load);
    const next = authority.proposal({ rules: [allowDeploy], devices: [], grants: [STAGING_GRANT] });
    expect(await authority.save(next.authority)).toBe("stored");
    expect(await olderBuildReads(dir, keys, custody)).toBe(true);
    expect((await loaded(load)).authority.grants).toEqual([STAGING_GRANT]);
  });

  it("refuses a record whose grant names no project or no computer, or a project key that is no key", async () => {
    const dir = scratchDir("secrets-authority-");
    const authority = await loaded((await owner(dir)).load);
    const save = (grant: AlwaysAllowedRule) =>
      authority.save(authority.proposal({ rules: [], devices: [], grants: [grant] }).authority);
    expect(await save({ ...STAGING_GRANT, projects: [] })).toBe("invalid");
    expect(await save({ ...STAGING_GRANT, computers: [] })).toBe("invalid");
    expect(await save({ ...STAGING_GRANT, projects: ["website-project"] })).toBe("invalid");
  });

  it("keeps the grants when only a rule changes, and drops them only when told", async () => {
    const dir = scratchDir("secrets-authority-");
    const authority = await loaded((await owner(dir)).load);
    await authority.save(
      authority.proposal({ rules: [], devices: [], grants: [STAGING_GRANT] }).authority,
    );
    const rule = authority.proposal({ rules: [allowDeploy], devices: [] });
    expect(rule.authority.grants).toEqual([STAGING_GRANT]);
    const cleared = authority.proposal({ rules: [], devices: [], grants: [] });
    expect(cleared.authority.grants).toEqual([]);
  });
});
