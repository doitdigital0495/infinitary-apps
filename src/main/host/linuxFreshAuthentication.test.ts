import type * as childProcess from "node:child_process";
import { chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { polkitStandIns } from "../../../tests/helpers/polkitStandIns";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  createLinuxFreshAuthentication,
  linuxDesktop,
  READING_KEPT_MS,
} from "./linuxFreshAuthentication";
import {
  POLKIT_ACTION,
  type PolkitPrograms,
  systemPolkit,
  trustedProgram,
} from "./linuxPolkitProbe";

/**
 * While `only` is set, a program outside its folder is noted and never
 * started, and answers as polkit refusing someone it knows the action for.
 * This computer's own polkit would ask the person to confirm, with a password
 * dialog on a desktop that has the app's policy.
 */
const starts = vi.hoisted(() => ({
  only: undefined as { folder: string; refused: string[] } | undefined,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>();
  return {
    ...actual,
    execFile: (...call: unknown[]) => {
      const program = String(call[0]);
      if (!starts.only || program.startsWith(`${starts.only.folder}/`))
        return Reflect.apply(actual.execFile, undefined, call);
      starts.only.refused.push(program);
      const answer = call.at(-1) as (error: unknown, stdout: string, stderr: string) => void;
      const listed = program.endsWith("pkaction") ? `${POLKIT_ACTION}\n` : "";
      queueMicrotask(() => answer(listed ? null : { code: 1 }, listed, ""));
    },
  };
});

// Intent: INF-1105 - fresh system authentication for a human Allow on Linux
// (docs/secrets.md, "Trusted approvals"): only polkit's own yes confirms, and
// nothing the person's agents can write - a program on the search path, a
// bus address in the environment - answers in its place.

/**
 * Records the request, rejects polkit's privileged-only details, prints
 * `stdout`, then answers with `code`.
 */
function standIn(dir: string, name: string, code: number, stdout = ""): string {
  const path = join(dir, name);
  writeFileSync(
    path,
    // INF-1109's real non-root probe returned 127 before any prompt when the
    // app supplied --detail. Keep that observed refusal in this command fixture.
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${path}.args"\nenv > "${path}.env"\nfor arg in "$@"; do [ "$arg" != --detail ] || exit 127; done\nprintf '%s' '${stdout}'\nexit ${code}\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

/**
 * `pkaction --action-id` as real polkit answers it, measured by INF-8342 with
 * the package's policy installed: polkitd 124 (Ubuntu 24.04) prints the
 * action's id and exits 0, polkitd 0.105 (Ubuntu 22.04) prints it and exits 1,
 * and both print nothing on standard output and exit 1 for an action they do
 * not have.
 */
const PKACTION = {
  polkit124: { code: 0, stdout: `${POLKIT_ACTION}\n` },
  polkit0105: { code: 1, stdout: `${POLKIT_ACTION}\n` },
  missing: { code: 1, stdout: "" },
} as const;
type PkactionAnswer = (typeof PKACTION)[keyof typeof PKACTION];

function polkit(
  check: number,
  action: PkactionAnswer = PKACTION.polkit124,
): { dir: string; programs: PolkitPrograms } {
  const dir = scratchDir("secrets-polkit-");
  return {
    dir,
    programs: {
      pkcheck: standIn(dir, "pkcheck", check),
      pkaction: standIn(dir, "pkaction", action.code, action.stdout),
    },
  };
}

/** polkitd's refusal, as busctl prints it, when the session already has an agent. */
const AGENT_EXISTS_WORDS =
  "Call failed: An authentication agent already exists for the given subject";

afterEach(() => {
  starts.only = undefined;
  vi.unstubAllEnvs();
});

describe("polkit commands the app trusts", () => {
  it("trusts root's system program and refuses one this user could change", async () => {
    expect(await trustedProgram("/bin/sh")).toBeDefined();
    const { programs } = polkit(0);
    expect(await trustedProgram(programs.pkcheck)).toBeUndefined();
    expect(await trustedProgram(join(scratchDir("secrets-polkit-"), "missing"))).toBeUndefined();
  });
});

describe.skipIf(process.platform !== "linux")("Linux fresh authentication", () => {
  it("confirms only on polkit's yes, for this one process, with an environment of its own", async () => {
    vi.stubEnv("DBUS_SYSTEM_BUS_ADDRESS", "unix:path=/tmp/an-agents-bus");
    const { programs } = polkit(0);
    const system = createLinuxFreshAuthentication(programs);
    expect(await system?.confirm("Use Staging deploy token for deploy.sh")).toBe(true);
    const args = readFileSync(`${programs.pkcheck}.args`, "utf8").trim().split("\n");
    expect(args).toEqual([
      "--action-id",
      POLKIT_ACTION,
      "--process",
      expect.stringMatching(new RegExp(`^${process.pid},\\d+,${process.getuid?.()}$`)),
      "--allow-user-interaction",
    ]);
    const env = readFileSync(`${programs.pkcheck}.env`, "utf8");
    expect(env).not.toContain("DBUS_SYSTEM_BUS_ADDRESS");
    expect(env).toContain("PATH=/usr/bin:/bin\n");
  });

  // pkcheck's answers: not authorized, no agent to ask, dismissed, and an error.
  it.each([1, 2, 3, 127])("approves nothing when pkcheck answers %i", async (code) => {
    const { programs } = polkit(code);
    expect(await createLinuxFreshAuthentication(programs)?.confirm("Use a secret")).toBe(false);
  });

  // Intent: INF-8342 - a package install on polkit 0.105 (Ubuntu 22.04),
  // whose pkaction exits 1 even for an installed action, reads the action as
  // installed, while a missing action still reads as unable to confirm.
  it.each([
    { polkit: "polkitd 124, the action installed", action: PKACTION.polkit124, can: true },
    { polkit: "polkitd 0.105, the action installed", action: PKACTION.polkit0105, can: true },
    { polkit: "the action missing", action: PKACTION.missing, can: false },
  ])("is available only where polkit knows the app's action: $polkit", async ({ action, can }) => {
    const { programs } = polkit(2, action);
    expect(await createLinuxFreshAuthentication(programs)?.available()).toBe(can);
    expect(readFileSync(`${programs.pkaction}.args`, "utf8").trim().split("\n")).toEqual([
      "--action-id",
      POLKIT_ACTION,
    ]);
  });

  // Intent: INF-7920 - a package install whose session polkit will not ask (a
  // remote desktop, an SSH start, an inactive session) cannot confirm, so it
  // offers no allow that comes back unconfirmed. The exits are real polkit's
  // dialog-less answers measured by INF-8328 on Debian 12 and Ubuntu 22.04: 2
  // ("requires authentication and -u wasn't passed") in the local session or
  // a user service under it, 1 ("Not authorized") over SSH, in a remote
  // session or outside every session.
  it.each([
    [2, true],
    [0, true],
    [1, false],
    [127, false],
  ])(
    "asks polkit without a dialog whether this session could confirm: exit %i is %s",
    async (code, can) => {
      const { programs } = polkit(code);
      expect(await createLinuxFreshAuthentication(programs)?.available()).toBe(can);
      const args = readFileSync(`${programs.pkcheck}.args`, "utf8").trim().split("\n");
      expect(args).toEqual([
        "--action-id",
        POLKIT_ACTION,
        "--process",
        expect.stringMatching(new RegExp(`^${process.pid},\\d+,${process.getuid?.()}$`)),
      ]);
    },
  );

  // Intent: INF-8536 - a local session polkit would ask but that has no
  // authentication agent (a console, or a desktop that runs none) cannot
  // confirm either: polkit answers a press there with exit 2, unconfirmed, so
  // it offers no allow. The busctl answers are real polkitd 122's on Debian 12
  // in a tty1 session with and without a session agent registered.
  describe("a session polkit would ask", () => {
    /** Answers logind's session id, then polkit's registration with `exit` and `stderr`. */
    function busctl(dir: string, exit: number, stderr = ""): string {
      const path = join(dir, "busctl");
      writeFileSync(
        path,
        `#!/bin/sh\nprintf '%s\\n' "$@" >> "${path}.args"\nenv > "${path}.env"\n` +
          `[ "$2" = get-property ] && { echo 's "7"'; exit 0; }\n` +
          `printf '%s\\n' '${stderr}' >&2\nexit ${exit}\n`,
      );
      chmodSync(path, 0o755);
      return path;
    }

    it.each([
      {
        session: "with an agent, polkit refuses a second one",
        exit: 1,
        stderr: AGENT_EXISTS_WORDS,
        can: true,
      },
      {
        session: "with no agent, polkit takes the check's own",
        exit: 0,
        stderr: "",
        can: false,
      },
      {
        session: "when polkit refuses for another reason",
        exit: 1,
        stderr: "Call failed: Cannot determine session the caller is in",
        can: true,
      },
    ])("$session: can confirm is $can", async ({ exit, stderr, can }) => {
      vi.stubEnv("DBUS_SYSTEM_BUS_ADDRESS", "unix:path=/tmp/an-agents-bus");
      const { dir, programs } = polkit(2);
      const withBus = { ...programs, busctl: busctl(dir, exit, stderr) };
      expect(await createLinuxFreshAuthentication(withBus)?.available()).toBe(can);
      const args = readFileSync(`${withBus.busctl}.args`, "utf8").trim().split("\n");
      expect(args).toEqual([
        "--system",
        "get-property",
        "org.freedesktop.login1",
        "/org/freedesktop/login1/session/auto",
        "org.freedesktop.login1.Session",
        "Id",
        "--system",
        "call",
        "org.freedesktop.PolicyKit1",
        "/org/freedesktop/PolicyKit1/Authority",
        "org.freedesktop.PolicyKit1.Authority",
        "RegisterAuthenticationAgent",
        "(sa{sv})ss",
        "unix-session",
        "1",
        "session-id",
        "s",
        "7",
        "C",
        "/app/infinitary/AgentProbe",
      ]);
      expect(readFileSync(`${withBus.busctl}.env`, "utf8")).not.toContain(
        "DBUS_SYSTEM_BUS_ADDRESS",
      );
    });

    it("needs no agent where a local rule already allows it", async () => {
      const { dir, programs } = polkit(0);
      const withBus = { ...programs, busctl: busctl(dir, 0) };
      expect(await createLinuxFreshAuthentication(withBus)?.available()).toBe(true);
      expect(existsSync(`${withBus.busctl}.args`)).toBe(false);
    });
  });

  // Intent: INA-466 - a reading is shared and kept for a moment, so a view's
  // many reads start polkit's commands once, while a confirmation is asked of
  // polkit every time and a refused one makes every reading new.
  describe("readings and confirmations", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["performance"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function app() {
      const polkit = polkitStandIns();
      const system = createLinuxFreshAuthentication(polkit.programs);
      if (!system) throw new Error("no confirmation on Linux");
      return { polkit, system };
    }

    it("shares one reading among everyone who asks meanwhile", async () => {
      const { polkit, system } = app();
      const answers = await Promise.all([
        system.available(),
        system.available(),
        system.available(),
        system.desktop(),
        system.desktop(),
      ]);
      expect(answers).toEqual([true, true, true, "remote", "remote"]);
      expect(polkit.runs("pkaction")).toHaveLength(1);
      expect(polkit.runs("pkcheck")).toHaveLength(1);
      expect(polkit.runs("busctl")).toHaveLength(3);
    });

    it.each([
      { from: "able", first: 0, later: 1 },
      { from: "unable", first: 1, later: 0 },
    ])("keeps an answer for five seconds only: $from to confirm", async ({ first, later }) => {
      expect(READING_KEPT_MS).toBe(5_000);
      const { polkit, system } = app();
      polkit.answer("pkcheck", first);
      expect(await system.available()).toBe(first === 0);
      expect(await system.desktop()).toBe("remote");
      polkit.answer("pkcheck", later);
      polkit.answer("Remote", 0, "b false\n");
      vi.advanceTimersByTime(4_999);
      expect(await system.available()).toBe(first === 0);
      expect(await system.desktop()).toBe("remote");
      expect(polkit.runs("pkcheck")).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(await system.available()).toBe(later === 0);
      expect(await system.desktop()).toBeUndefined();
      expect(polkit.runs("pkcheck")).toHaveLength(2);
    });

    it("asks polkit for every confirmation, whatever it or a reading answered before", async () => {
      const { polkit, system } = app();
      expect(await system.available()).toBe(true);
      expect(await Promise.all([system.confirm("One"), system.confirm("Two")])).toEqual([
        true,
        true,
      ]);
      polkit.answer("pkcheck", 1);
      expect(await system.confirm("Three")).toBe(false);
      const asked = polkit
        .runs("pkcheck")
        .filter((run) => run.args.endsWith("--allow-user-interaction"));
      expect(asked).toHaveLength(3);
    });

    it("reads again after a refused confirmation, and not after a granted one", async () => {
      const { polkit, system } = app();
      await Promise.all([system.available(), system.desktop()]);
      expect(await system.confirm("Use a secret")).toBe(true);
      await Promise.all([system.available(), system.desktop()]);
      expect(polkit.runs("pkaction")).toHaveLength(1);
      expect(polkit.runs("busctl")).toHaveLength(3);
      polkit.answer("pkcheck", 1);
      polkit.answer("Remote", 0, "b false\n");
      expect(await system.confirm("Use a secret")).toBe(false);
      expect(await system.available()).toBe(false);
      expect(await system.desktop()).toBeUndefined();
    });

    it("keeps no reading that was on its way when a confirmation was refused", async () => {
      const { polkit, system } = app();
      const release = polkit.hold("pkaction");
      const early = system.available();
      await vi.waitFor(() => expect(polkit.runs("pkaction")).toHaveLength(1));
      polkit.answer("pkcheck", 1);
      expect(await system.confirm("Use a secret")).toBe(false);
      release();
      expect(await early).toBe(false);
      polkit.answer("pkcheck", 0);
      expect(await system.available()).toBe(true);
      expect(polkit.runs("pkaction")).toHaveLength(2);
    });
  });

  it("finds polkit's commands only in a system folder, whatever the search path says", async () => {
    // Root owns `true` and this user cannot change it, so only the folder tells
    // a link to it from polkit's own command, and as pkcheck it would say yes.
    const dir = scratchDir("polkit-linked-");
    for (const name of ["pkcheck", "pkaction", "busctl"])
      symlinkSync("/usr/bin/true", join(dir, name));
    vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);
    // A computer may have no polkit, or no busctl; whatever it has is the system's.
    const elsewhere = Object.entries((await systemPolkit().programs()) ?? {}).filter(
      ([name, path]) => path && !new RegExp(`^/(usr/bin|nix/store/.+)/${name}$`).test(path),
    );
    expect(elsewhere).toEqual([]);
  });

  it("never runs a polkit command from the person's search path", async () => {
    const { dir, programs } = polkit(0);
    vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);
    const refused: string[] = [];
    starts.only = { folder: dir, refused };
    const system = createLinuxFreshAuthentication();
    expect(await system?.confirm("Use a secret")).toBe(false);
    expect(await system?.available()).toBe(false);
    expect(existsSync(`${programs.pkcheck}.args`)).toBe(false);
    expect(existsSync(`${programs.pkaction}.args`)).toBe(false);
    // confirm()'s pkcheck, then the reading's two; a computer with no polkit starts none.
    const found = await systemPolkit().programs();
    expect(refused).toEqual(found ? [found.pkcheck, found.pkaction, found.pkcheck] : []);
    for (const program of refused)
      expect(program).toMatch(/^\/(usr\/bin|nix\/store\/.+)\/(pkcheck|pkaction)$/);
  });
});

// Intent: #479, after INF-11736's reproduction - on a computer whose own desktop
// polkit cannot reach, Settings -> Secrets' notice names setting up an
// approving device instead of a desktop session there that cannot be had
// (docs/secrets.md, "On a computer that cannot confirm you").
describe("why this computer's own desktop is out of polkit's reach", () => {
  type Answer = { code: number; stdout?: string; stderr?: string };
  /** busctl, answering each call by the method or property it reads, as `answers` recorded it. */
  function busctl(answers: Record<"ListSeats" | "CanGraphical" | "Remote", Answer>): string {
    const path = join(scratchDir("secrets-logind-"), "busctl");
    for (const [name, answer] of Object.entries(answers)) {
      writeFileSync(`${path}.${name}.out`, answer.stdout ?? "");
      writeFileSync(`${path}.${name}.err`, answer.stderr ?? "");
      writeFileSync(`${path}.${name}.code`, String(answer.code));
    }
    writeFileSync(
      path,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${path}.args"\n` +
        `cat "${path}.$6.out"; cat "${path}.$6.err" >&2; exit "$(cat "${path}.$6.code")"\n`,
    );
    chmodSync(path, 0o755);
    return path;
  }

  // busctl's own answers on Ubuntu 24.04 (systemd 255), read from a process in
  // the user's service manager, where the app's main process runs: a seat
  // without its display drivers, a console login on tty1, an SSH login, and
  // nobody logged in (logind then has no `auto` session).
  const SEAT0 = { code: 0, stdout: 'a(so) 1 "seat0" "/org/freedesktop/login1/seat/seat0"\n' };
  const GRAPHICAL = { code: 0, stdout: "b true\n" };
  const TEXT_ONLY = { code: 0, stdout: "b false\n" };
  const REMOTE = { code: 0, stdout: "b true\n" };
  const LOCAL = { code: 0, stdout: "b false\n" };
  const NOBODY = {
    code: 1,
    stderr:
      "Failed to get property Remote on interface org.freedesktop.login1.Session: Unknown object '/org/freedesktop/login1/session/auto'.\n",
  };

  it.each([
    {
      computer: "a seat with no display, logged in at its console",
      answers: { ListSeats: SEAT0, CanGraphical: TEXT_ONLY, Remote: LOCAL },
      desktop: "none",
    },
    {
      computer: "a seat with no display, reached over SSH",
      answers: { ListSeats: SEAT0, CanGraphical: TEXT_ONLY, Remote: REMOTE },
      desktop: "none",
    },
    {
      computer: "a seat that can show a desktop, reached over SSH",
      answers: { ListSeats: SEAT0, CanGraphical: GRAPHICAL, Remote: REMOTE },
      desktop: "remote",
    },
    {
      computer: "a seat that can show a desktop, logged in at it",
      answers: { ListSeats: SEAT0, CanGraphical: GRAPHICAL, Remote: LOCAL },
      desktop: undefined,
    },
    {
      computer: "a seat that can show a desktop, with nobody logged in",
      answers: { ListSeats: SEAT0, CanGraphical: GRAPHICAL, Remote: NOBODY },
      desktop: undefined,
    },
  ])("$computer reads $desktop", async ({ answers, desktop }) => {
    expect(await linuxDesktop(busctl(answers))()).toBe(desktop);
  });

  it("reads nothing when logind does not answer", async () => {
    const program = busctl({
      // busctl's answer on the same system with no system bus to reach.
      ListSeats: { code: 1, stderr: "Failed to connect to bus: No such file or directory\n" },
      CanGraphical: TEXT_ONLY,
      Remote: REMOTE,
    });
    expect(await linuxDesktop(program)()).toBeUndefined();
    expect(readFileSync(`${program}.args`, "utf8").trim().split("\n")).toEqual([
      "--system call org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager ListSeats",
    ]);
  });
});
