// Intent: INA-549 - pressing Allow took the card away while the system password
// prompt stayed open without limit or any sign, and a cancelled or stopped
// request left its prompt behind for the next password. Real: Secrets, the work
// computer's side and the Linux polkit adapter. Stand-ins: the secret's value,
// key custody, pkcheck and pkaction; a press takes the card off before the
// decision runs, as CardActions does.
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { SECRET_APPROVAL_CARD_WORDS, SECRETS_WORDS } from "@shared/secrets";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asAView } from "../../core/askedFromAView";
import { SecretUsesThere } from "../../core/helper/secretUses";
import { startSecrets } from "../../core/secrets/wiring";
import { ListedTasks } from "../../core/tasks/listedTasks";
import { createLinuxFreshAuthentication } from "./linuxFreshAuthentication";

const MIN = 60_000;
const HOME_NAME = "Study PC";
const WAITING = SECRET_APPROVAL_CARD_WORDS.waitingTitle(HOME_NAME);
type Raised = Omit<Card, "author" | "priority" | "status" | "createdAt">;
const finish: (() => Promise<void>)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  for (const end of finish.splice(0)) await end();
  vi.useRealTimers();
});

/** pkcheck: exit 2 when only asked whether it could; asked for the person, one numbered prompt open until answered. */
function polkit() {
  const dir = scratchDir("polkit-stand-in-");
  const program = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    chmodSync(join(dir, name), 0o755);
    return join(dir, name);
  };
  const pkaction = program("pkaction", "#!/bin/sh\necho app.infinitary.secrets.approve\n");
  const pkcheck = program(
    "pkcheck",
    `#!/bin/sh
case "$*" in *--allow-user-interaction*) ;; *) exit 2;; esac
n=1; while ! mkdir "${dir}/prompt.$n" 2>/dev/null; do n=$((n+1)); done
echo $$ > "${dir}/prompt.$n/pid"
i=0; while [ ! -e "${dir}/answer.$n" ]; do i=$((i+1)); [ $i -gt 600 ] && exit 1; sleep 0.05; done
exit 0
`,
  );
  const prompts = () => readdirSync(dir).filter((name) => name.startsWith("prompt.")).length;
  const password = (n: number) => writeFileSync(join(dir, `answer.${n}`), "");
  /** Whether prompt `n`'s program still runs, so a password could reach it. */
  const open = (n: number) => {
    try {
      process.kill(Number(readFileSync(join(dir, `prompt.${n}`, "pid"), "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  /** Waits until prompt `n` is up and its program recorded. */
  const shown = (n: number) =>
    vi.waitFor(
      () => {
        expect(prompts()).toBe(n);
        expect(existsSync(join(dir, `prompt.${n}`, "pid"))).toBe(true);
      },
      { timeout: 10_000 },
    );
  finish.push(async () => {
    for (let n = 1; n < 5; n += 1) password(n);
    await until(() => expect([1, 2, 3, 4].filter(open)).toEqual([]));
  });
  return { programs: { pkcheck, pkaction }, password, open, shown };
}

async function home() {
  const custody = disposableCustody();
  const userData = scratchDir("secrets-unanswered-");
  const cwd = await realpath(scratchDir("secrets-unanswered-work-"));
  await writeFile(join(cwd, "live.sh"), `test -n "$KEY" && echo ran >> "${cwd}/ran"\n`);
  const os = polkit();
  const stack = new Map<string, Raised>();
  /** One start of the app over the same data folder and card stack. */
  const start = () => {
    let decide: (offer: string) => Promise<void> = async () => {};
    const started = startSecrets({
      host: { custody, authentication: createLinuxFreshAuthentication(os.programs) } as never,
      userData,
      worktreesDir: join(userData, "worktrees"),
      beforeUse: async () => {},
      homeName: () => HOME_NAME,
      supervisor: {
        cards: {
          get: (id: string) => stack.get(id) as Card | undefined,
          values: () =>
            [...stack.values()].map((card) => ({ ...card, author: "host" })) as never as Card[],
          hostCards: {
            raiseHostCard: (card: Raised) => stack.set(card.id, card),
            withdrawHostCard: (id: string) => stack.delete(id),
          },
        },
        steer: {
          secretsUseStarted: () => {},
          secretsUseEnded: () => {},
          secretsAskEnded: () => {},
          secretsBringEnded: () => {},
        },
        hostOps: {
          setSecretsDecision: (handle) => {
            decide = handle;
          },
        },
      },
      tasks: {
        get: (id: string) => ({ id, title: "Upload", status: "active" }),
        onChange: () => () => {},
        listedTasks: new ListedTasks(),
        projects: { get: () => undefined, list: () => [] },
      } as never,
      emit: () => {},
    });
    const context = {
      task: "task-a",
      computer: { id: "work-1", label: "Work computer", inPlace: true as const },
    };
    const there = new SecretUsesThere({
      home: {
        list: async () => [],
        use: (input) => started.secrets.elsewhere(context, structuredClone(input)),
        take: (request) => started.secrets.take(context, request, `take-${request}`, () => true),
      },
      runsDir: scratchDir("secrets-unanswered-runs-"),
      environment: () => ({ PATH: "/usr/bin:/bin" }),
    });
    const useCard = () => [...stack.values()].find((c) => c.id.startsWith("card-secrets-use-"));
    return {
      secrets: started.secrets,
      there,
      useCard,
      waitingCard: () => [...stack.values()].find((c) => c.title === WAITING),
      ask: async (id: string, shell = "/bin/sh") =>
        (
          await there.inject({
            id,
            reason: `Check ${id}`,
            cwd,
            argv: [shell, join(cwd, "live.sh")],
            env: { KEY: "stand-in" },
          })
        ).request,
      state: async (request: string) => (await there.status(request))?.state,
      /** The pass behind a button, taking the card off as the press does. */
      take: (label: string) => {
        const card = useCard();
        const effect = card?.actions.find((action) => action.label === label)?.effect;
        if (!card || effect?.kind !== "host" || !effect.arg) throw new Error(`no ${label}`);
        stack.delete(card.id);
        return effect.arg;
      },
      press(label: string = SECRETS_WORDS.once) {
        void decide(this.take(label));
      },
      decide: (offer: string) => decide(offer),
    };
  };
  const app = start();
  await app.secrets.put({
    ref: "stand-in",
    label: "Stand-in",
    value: "invented",
    expectedVersion: 0,
    expectedRevision: null,
    environment: "",
  });
  return {
    app,
    start,
    os,
    titles: () => [...stack.values()].map((card) => card.title),
    ran: async () =>
      (await readFile(join(cwd, "ran"), "utf8").catch(() => "")).split("\n").filter(Boolean).length,
  };
}

const until = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

describe.skipIf(process.platform !== "linux")("a system password prompt an Allow opened", () => {
  it("says where the password is awaited until an accepted one starts the program", async () => {
    const h = await home();
    const request = await h.app.ask("a");
    h.app.press(SECRETS_WORDS.always);
    await h.os.shown(1);
    expect(h.titles()).toEqual([WAITING]);
    // Marked to come forward: otherwise it arrives behind whichever card took the pressed one's place.
    expect(h.app.waitingCard()?.holdsPlace).toBe(true);
    h.os.password(1);
    await until(async () => expect(await h.app.state(request)).toBe("completed"));
    expect(h.titles()).toEqual([]);
    expect(await h.ran()).toBe(1);
  });

  it("does not leave the request silently waiting 10 minutes after Always allow", async () => {
    const h = await home();
    const request = await h.app.ask("a");
    h.app.press(SECRETS_WORDS.always);
    await h.os.shown(1);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    await until(() => expect(h.titles().length).toBeGreaterThan(0));
    expect(await h.app.state(request)).toBe("waiting");
  });

  it("ends at 300 seconds and brings the card back, with nothing approved", async () => {
    const h = await home();
    const request = await h.app.ask("a");
    h.app.press(SECRETS_WORDS.always);
    await h.os.shown(1);
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(h.os.open(1)).toBe(true);
    await vi.advanceTimersByTimeAsync(MIN);
    await until(() => expect(h.app.useCard()).toBeDefined());
    expect(h.app.useCard()?.body).toContain(SECRET_APPROVAL_CARD_WORDS.unconfirmed);
    expect(h.titles()).not.toContain(WAITING);
    await until(() => expect(h.os.open(1)).toBe(false));
    expect(await h.app.state(request)).toBe("waiting");
    expect(await h.ran()).toBe(0);
  });

  it("closes when its request is cancelled, so the next password reaches the next request", async () => {
    const h = await home();
    const first = await h.app.ask("a");
    h.app.press();
    await h.os.shown(1);
    await h.app.there.cancel(first);
    await until(() => expect(h.os.open(1)).toBe(false));
    const second = await h.app.ask("b");
    h.app.press();
    await h.os.shown(2);
    h.os.password(2);
    await until(async () => expect(await h.app.state(second)).toBe("completed"));
    expect(await h.ran()).toBe(1);
  });

  it("stays for the other use when one of a shared card's uses is cancelled", async () => {
    const h = await home();
    const first = await h.app.ask("a");
    // Another program joins the first's card; the same program would replace its row.
    const second = await h.app.ask("b", "/bin/bash");
    expect(h.app.useCard()?.body).toContain("Check a");
    h.app.press();
    await h.os.shown(1);
    await h.app.there.cancel(first);
    expect(h.os.open(1)).toBe(true);
    h.os.password(1);
    await until(async () => expect(await h.app.state(second)).toBe("completed"));
    expect(await h.ran()).toBe(1);
  });

  it("closes as the app stops, and the next start says nothing ran", async () => {
    const h = await home();
    await h.app.ask("a");
    h.app.press();
    await h.os.shown(1);
    h.app.secrets.dispose();
    // Already gone as dispose returns: a quit or a home move copies the record right after.
    expect(h.titles()).toEqual([]);
    await until(() => expect(h.os.open(1)).toBe(false));
    h.start();
    await until(() => expect(h.titles()).toEqual([SECRET_APPROVAL_CARD_WORDS.cutOffTitle]));
    expect(await h.ran()).toBe(0);
  });

  it("puts the same card back when an Allow comes from another computer's window", async () => {
    const h = await home();
    const request = await h.app.ask("a");
    const pass = h.app.take(SECRETS_WORDS.once);
    await asAView(() => h.app.decide(pass), { view: "paired-laptop" });
    const back = h.app.useCard()?.actions.map((action) => action.effect);
    expect(back).toContainEqual(expect.objectContaining({ arg: pass }));
    expect(await h.app.state(request)).toBe("waiting");
  });
});
