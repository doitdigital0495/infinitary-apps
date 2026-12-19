import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GRANT_HOME_COMPUTER } from "@shared/secrets";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import type { FreshAuthentication } from "./approvals";
import type { AlwaysAllowedRule } from "./authority";
import { SecretAuthorityChanges } from "./authorityChanges";
import { ProtectedSecrets } from "./protected";
import { openRecovery } from "./recoveryArchive";
import { type Injection, SecretRequests } from "./requests";

// Intent: the captain's slice 3 of the 1Password plan - a switch on each
// crew-visible Secrets row between Asks you and Always allowed, covering the
// crew's runs from a task of a picked project on a picked computer, behind
// Never, Ask and an exact-run Allow, with the crew's pre-check answering
// allow and history marking the run (docs/secrets.md, "Always allowed").
const TOKEN = "ghp_invented0AlwaysAllowed5Q2xV9mK4tR8wL1nB6cZ3";
const SCRIPT = `#!/bin/sh\necho run >> "$PWD/runs.log"\nexit 0\n`;
/** Which project each task of these tests belongs to, as the host's task records say. */
const PROJECTS: Record<string, string> = { "task-in-alpha": "ALPH", "task-in-beta": "BETA" };

const person: FreshAuthentication = { available: async () => true, confirm: async () => true };

function cwdWithScript() {
  const dir = realpathSync(scratchDir("secrets-grant-project-"));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts", "run.sh"), SCRIPT);
  return dir;
}

function run(cwd: string, id: string): Injection {
  return {
    id,
    reason: "Run the reviewed script",
    env: { STAGING_TOKEN: "staging" },
    argv: ["/bin/sh", "scripts/run.sh"],
    cwd,
  };
}

/** The working copy the host recorded for each task: the folder the run starts in, on either computer. */
async function owner(copy?: string) {
  const backend = await ProtectedSecrets.open({
    dir: scratchDir("secrets-grant-owner-"),
    custody: disposableCustody(),
    authentication: person,
    environment: () => hostEnv({}),
    initialize: true,
    projectOf: (task) => PROJECTS[task],
    ...(copy
      ? {
          workingCopy: (task: string) =>
            PROJECTS[task] ? { root: copy, project: "repo" } : undefined,
          placedCopy: (task: string) =>
            PROJECTS[task] ? { root: copy, project: "repo" } : undefined,
        }
      : {}),
  });
  await backend.putSecret("staging", "Staging token", Buffer.from(TOKEN), { discoverable: true });
  await backend.putSecret("other", "Other token", Buffer.from("other-invented"), {
    discoverable: true,
  });
  return { backend, requests: new SecretRequests(backend) };
}

async function setGrants(
  backend: ProtectedSecrets,
  grants: AlwaysAllowedRule[],
  rules = backend.authority()?.rules ?? [],
) {
  const proposal = backend.proposeAuthority({
    rules,
    devices: backend.authority()?.devices ?? [],
    grants,
  });
  if (!proposal) throw new Error("no authority");
  const proof = await backend.confirmAuthority(proposal.digest, Date.now() + 300_000, "Save");
  expect(await backend.saveAuthority(proposal.authority, proof)).toBe("stored");
}

const grant = (over: Partial<AlwaysAllowedRule> = {}): AlwaysAllowedRule => ({
  id: "grant-staging",
  secret: "staging",
  projects: ["ALPH"],
  computers: [GRANT_HOME_COMPUTER],
  ...over,
});

describe("Always allowed on the protected owner", () => {
  it("runs a picked project's task with no card, marks history with that project, and asks another project's", async () => {
    const cwd = cwdWithScript();
    const { backend, requests } = await owner(cwd);
    await setGrants(backend, [grant()]);

    expect(await requests.check(run(cwd, "c1"), { task: "task-in-alpha" })).toMatchObject({
      decision: "allow",
    });
    const covered = await requests.inject(run(cwd, "alpha"), { task: "task-in-alpha" });
    await expect.poll(() => requests.status(covered.request)?.state).toBe("completed");
    expect(backend.history()).toMatchObject([
      { state: "completed", approval: "rule", grant: "ALPH" },
    ]);

    expect(await requests.check(run(cwd, "c2"), { task: "task-in-beta" })).toMatchObject({
      decision: "ask",
    });
    expect((await requests.inject(run(cwd, "beta"), { task: "task-in-beta" })).state).toBe(
      "waiting",
    );
    // A request that names no task, or a task the host does not know, belongs to no picked project.
    expect(await requests.check(run(cwd, "c3"))).toMatchObject({ decision: "ask" });
    expect(await requests.check(run(cwd, "c4"), { task: "task-nowhere" })).toMatchObject({
      decision: "ask",
    });
  });

  it("covers only a computer that was picked, and a run needs every secret granted", async () => {
    const cwd = cwdWithScript();
    const { backend, requests } = await owner(cwd);
    await setGrants(backend, [grant({ computers: ["work-1"] })]);
    // Picked for the work computer alone: this computer still asks.
    expect(await requests.check(run(cwd, "here"), { task: "task-in-alpha" })).toMatchObject({
      decision: "ask",
    });
    const rehearsal = await backend.rehearse(run(cwd, "facts"));
    if (!rehearsal) throw new Error("rehearsal refused");
    const there = { id: "work-1", label: "Workstation" };
    expect(await backend.checkElsewhere(there, rehearsal.facts, { task: "task-in-alpha" })).toEqual(
      { decision: "allow" },
    );
    expect(
      await backend.checkElsewhere({ id: "work-2", label: "Other" }, rehearsal.facts, {
        task: "task-in-alpha",
      }),
    ).toEqual({ decision: "ask" });

    await setGrants(backend, [grant()]);
    const both: Injection = { ...run(cwd, "both"), env: { A: "staging", B: "other" } };
    expect(await requests.check(both, { task: "task-in-alpha" })).toMatchObject({
      decision: "ask",
    });
  });

  it("is outranked by an Ask rule and by a Never rule, and outranks only a missing decision", async () => {
    const cwd = cwdWithScript();
    const { backend, requests } = await owner(cwd);
    await setGrants(backend, [grant()], [{ id: "ask-all", effect: "ask", secret: "staging" }]);
    expect(await requests.check(run(cwd, "ask"), { task: "task-in-alpha" })).toMatchObject({
      decision: "ask",
    });
    await setGrants(backend, [grant()], [{ id: "never-all", effect: "never", secret: "staging" }]);
    expect(await requests.check(run(cwd, "never"), { task: "task-in-alpha" })).toMatchObject({
      decision: "never",
    });
  });

  it("stops covering a run once the grant is removed under a fresh confirmation", async () => {
    const cwd = cwdWithScript();
    const { backend, requests } = await owner(cwd);
    await setGrants(backend, [grant()]);
    await setGrants(backend, []);
    expect(backend.authority()?.grants).toBeUndefined();
    expect(await requests.check(run(cwd, "gone"), { task: "task-in-alpha" })).toMatchObject({
      decision: "ask",
    });
    const unconfirmed = backend.proposeAuthority({
      rules: [],
      devices: [],
      grants: [grant()],
    });
    if (!unconfirmed) throw new Error("no authority");
    expect(await backend.saveAuthority(unconfirmed.authority, { kind: "local" })).toBe("refused");
    expect(backend.authority()?.grants).toBeUndefined();
  });

  it("asks for a run that starts outside the working copy the host recorded for its task", async () => {
    const copy = cwdWithScript();
    const elsewhere = cwdWithScript();
    const { backend, requests } = await owner(copy);
    await setGrants(backend, [grant({ computers: [GRANT_HOME_COMPUTER, "work-1"] })]);
    expect(await requests.check(run(copy, "in"), { task: "task-in-alpha" })).toMatchObject({
      decision: "allow",
    });
    expect(await requests.check(run(elsewhere, "out"), { task: "task-in-alpha" })).toMatchObject({
      decision: "ask",
    });
    expect(
      (await requests.inject(run(elsewhere, "out-run"), { task: "task-in-alpha" })).state,
    ).toBe("waiting");
    const inside = await backend.rehearse(run(copy, "facts-in"));
    const outside = await backend.rehearse(run(elsewhere, "facts-out"));
    if (!inside || !outside) throw new Error("rehearsal refused");
    const there = { id: "work-1", label: "Workstation" };
    expect(await backend.checkElsewhere(there, inside.facts, { task: "task-in-alpha" })).toEqual({
      decision: "allow",
    });
    expect(await backend.checkElsewhere(there, outside.facts, { task: "task-in-alpha" })).toEqual({
      decision: "ask",
    });
  });

  it("leaves the Always allowed mark out of a recovery archive, so a build before it reads the history", async () => {
    const cwd = cwdWithScript();
    const { backend, requests } = await owner(cwd);
    await setGrants(backend, [grant()]);
    const covered = await requests.inject(run(cwd, "alpha"), { task: "task-in-alpha" });
    await expect.poll(() => requests.status(covered.request)?.state).toBe("completed");
    expect(backend.history()[0]?.grant).toBe("ALPH");

    let archived: unknown;
    expect(
      await backend.backupRecovery(async (files) => {
        archived = openRecovery(files.archive, files.key)?.history;
        return "saved";
      }),
    ).toBe("saved");
    expect(archived).toMatchObject([{ request: covered.request, state: "completed" }]);
    expect(archived).not.toMatchObject([{ grant: expect.anything() }]);
  });

  it("never overwrites a rule saved while the next grant was being prepared", async () => {
    const cwd = cwdWithScript();
    const { backend, requests } = await owner(cwd);
    await setGrants(backend, [grant()]);
    const never = { id: "never-other", effect: "never" as const, secret: "other" };
    const read = backend.metadata.bind(backend);
    let saved = false;
    vi.spyOn(backend, "metadata").mockImplementation(async () => {
      const entries = await read();
      if (!saved) {
        saved = true;
        await setGrants(backend, [grant()], [never]);
      }
      return entries;
    });
    const changes = new SecretAuthorityChanges({ now: Date.now, options: {} } as never);
    const next = { projects: ["ALPH"], computers: [GRANT_HOME_COMPUTER] };
    expect(await changes.setGrant({ protected: backend, requests }, "other", next, "Save")).toBe(
      false,
    );
    expect(backend.authority()?.rules).toEqual([never]);
    expect(backend.authority()?.grants?.map((one) => one.secret)).toEqual(["staging"]);
  });

  it("keeps a grant when only a rule or a device changes", async () => {
    const { backend } = await owner();
    await setGrants(backend, [grant()]);
    const proposal = backend.proposeAuthority({ rules: [], devices: [] });
    expect(proposal?.authority.grants).toEqual([grant()]);
  });
});
