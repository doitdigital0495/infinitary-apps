import { generateKeyPairSync, sign } from "node:crypto";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import {
  SECRET_APPROVAL_CARD_WORDS,
  SECRET_CUT_OFF_CARD,
  SECRET_DEVICE_WORDS,
  SECRET_USE_CARD,
  SECRETS_WORDS,
} from "@shared/secrets";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { INPUT } from "../../../tests/helpers/settingsHome";
import type { TaskRecord } from "../storage/taskRecords";
import { ListedTasks } from "../tasks/listedTasks";
import { decisionMessage } from "./approvals";
import { httpSecretBroker } from "./httpBroker";
import { startSecrets } from "./wiring";

// Intent: INF-12938. After Infinitary restarts, a "Let <device> approve
// Secrets uses?" card from the earlier run is taken down or works again: a
// Confirm and allow pressed on it never closes as chosen while nothing is
// saved. Its passes lived only in the earlier run's memory, and so did a use
// card's. An ask's card still comes back with a new pass.
// Custody and the system confirmation are stand-ins; the card stack is a map
// that outlives the restart, as the saved stack does.

const PHONE = { device: "8F3C2A1E-5B7D-4C9A-9E21-0D4B6F8A7C35", label: "Test iPhone" };

function home() {
  const custody = disposableCustody();
  const userData = scratchDir("secrets-restart-");
  const stack = new Map<string, Card>();
  const notes: string[] = [];
  const withdrawn: { id: string; reason: string }[] = [];
  const ended: { task: string; state: string; restarted?: boolean }[] = [];
  let confirms = 0;
  let confirmation: boolean | Promise<boolean> = true;
  let beforeUse = async () => {};
  const start = () => {
    let decide: ((offer: string) => Promise<void>) | undefined;
    const started = startSecrets({
      host: {
        custody,
        authentication: {
          available: async () => true,
          confirm: async () => {
            confirms += 1;
            return confirmation;
          },
        },
      },
      userData,
      worktreesDir: join(userData, "worktrees"),
      beforeUse: () => beforeUse(),
      supervisor: {
        cards: {
          get: (id) => stack.get(id),
          values: () => stack.values(),
          hostCards: {
            raiseHostCard: (card, options) => {
              if (options?.note) notes.push(card.id);
              stack.set(card.id, {
                ...card,
                author: "host",
                priority: 0,
                status: "ready",
                createdAt: stack.get(card.id)?.createdAt ?? Date.now(),
              });
            },
            withdrawHostCard: (id, reason) => {
              if (stack.get(id)?.author !== "host") return;
              stack.delete(id);
              withdrawn.push({ id, reason });
            },
          },
        },
        steer: {
          secretsUseStarted: () => {},
          secretsUseEnded: (task, { state }, restarted) => {
            ended.push({ task, state, ...(restarted ? { restarted } : {}) });
          },
          secretsAskEnded: () => {},
          secretsBringEnded: () => {},
        },
        hostOps: {
          setSecretsDecision: (decision) => {
            decide = decision;
          },
        },
      },
      tasks: {
        get: (id) =>
          id === TASK
            ? ({ id, title: "Plan the week", status: "active" } as TaskRecord)
            : undefined,
        onChange: () => () => {},
        listedTasks: new ListedTasks(),
        projects: { get: () => undefined, list: () => [] } as never,
      },
      emit: () => {},
    });
    started.secrets.registerBroker(
      httpSecretBroker({
        id: "calendar",
        label: "Google Calendar",
        resolve: () => ({
          url: "https://www.googleapis.com/calendar/v3/calendars/primary/events",
          method: "GET",
          credentials: {
            token: {
              ref: INPUT.ref,
              delivery: { kind: "header", name: "authorization", prefix: "Bearer " },
            },
          },
          operation: "Read planning calendar",
          read: true,
          result: "Calendar events to the integration owner",
        }),
        send: async () => new Response("{}", { headers: { "content-type": "application/json" } }),
      }),
    );
    /** The captain's click on a card's button, as the card's chrome sends it. */
    const press = async (id: string, label: string) => {
      const effect = stack.get(id)?.actions.find((action) => action.label === label)?.effect;
      if (effect?.kind !== "host" || effect.op !== "secrets-decision" || !effect.arg)
        throw new Error(`No ${label} on ${id}.`);
      await decide?.(effect.arg);
    };
    return { ...started, press };
  };
  return {
    start,
    stack,
    notes,
    withdrawn,
    ended,
    confirmWith: (answer: boolean | Promise<boolean>) => {
      confirmation = answer;
    },
    /** Every approved use stops at the wait before its start, as while other computers copy the record. */
    holdStarts: () => {
      let held = 0;
      beforeUse = () => {
        held += 1;
        return new Promise(() => {});
      };
      return () => held;
    },
    confirms: () => confirms,
    ids: () => [...stack.keys()],
  };
}

const TASK = "planning-task";
const ENROLL_CARD = `card-secrets-enroll-${PHONE.device}`;
const offeredKey = () =>
  generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64");

describe("Secrets cards across a restart", () => {
  it("takes down a code card and a use card the earlier run raised, and keeps an ask's", async () => {
    const h = home();
    const before = h.start();
    await before.secrets.put(INPUT);
    const key = offeredKey();
    await before.secrets.enroll({ ...PHONE, key });
    await before.secrets.broker({
      id: "read-calendar",
      reason: "Read my next planning meeting",
      broker: "calendar",
      input: { calendar: "primary" },
    });
    await before.secrets.askToKeep(null, {
      id: "stripe",
      reason: "Charge the test card",
      secrets: [{ name: "Stripe test key", place: "Test" }],
    });
    const use = h.ids().find((id) => id.startsWith(SECRET_USE_CARD));
    const ask = h.ids().find((id) => id.startsWith("card-secrets-ask-"));
    expect(h.stack.get(ENROLL_CARD)?.title).toBe(SECRET_DEVICE_WORDS.enrollTitle(PHONE.label));
    expect(use).toBeDefined();
    expect(ask).toBeDefined();
    const askBefore = JSON.stringify(h.stack.get(ask ?? "")?.actions);

    // Infinitary quits and starts again on the same data and custody; the stack is restored.
    const after = h.start();
    await after.secrets.resumeAsks();

    expect(h.withdrawn).toEqual([
      { id: ENROLL_CARD, reason: SECRET_DEVICE_WORDS.restarted },
      { id: use, reason: expect.any(String) },
    ]);
    expect(h.ids()).toEqual([ask]);
    // The ask came back on its own card with a new pass.
    expect(JSON.stringify(h.stack.get(ask ?? "")?.actions)).not.toBe(askBefore);
    expect(h.confirms()).toBe(0);
    expect((await after.secrets.approvals(PHONE.device)).device).toBeNull();
  });

  it("raises a working code card when the device offers its key again after the restart", async () => {
    const h = home();
    const before = h.start();
    await before.secrets.put(INPUT);
    const key = offeredKey();
    await before.secrets.enroll({ ...PHONE, key });
    const after = h.start();
    expect(h.stack.has(ENROLL_CARD)).toBe(false);

    await after.secrets.enroll({ ...PHONE, key });
    await after.press(ENROLL_CARD, SECRET_DEVICE_WORDS.confirm);

    expect(h.confirms()).toBe(1);
    expect((await after.secrets.approvals(PHONE.device)).device?.generation).toBe(1);
  });
});

// Intent: INA-451, "or the card says it can no longer start". An Allow closes
// its card at the press; a restart before the confirmation was answered left
// it reading as chosen while nothing ran, and nothing said so.
describe("an Allow a restart cut off before its program started", () => {
  /** A crewmate's run waiting on its card; nothing here lets it start. */
  const ask = async (secrets: ReturnType<typeof startSecrets>["secrets"], task = TASK) => {
    await secrets.put(INPUT);
    return secrets.commandFor({ task }).inject(run("plan-week", ["/bin/sh", "-c", "exit 0"]));
  };
  const run = (id: string, argv: string[], reason = "Read my next planning meeting") => ({
    id,
    reason,
    cwd: scratchDir("secrets-restart-run-"),
    argv,
    env: { CALENDAR_TOKEN: INPUT.ref },
  });
  const cardUp = (h: ReturnType<typeof home>) =>
    h.ids().find((id) => id.startsWith(SECRET_USE_CARD)) ?? "";

  it("says once, on a note, that nothing ran and the request can no longer start", async () => {
    const h = home();
    const before = h.start();
    const asked = await ask(before.secrets);
    h.confirmWith(new Promise(() => {}));
    void before.press(cardUp(h), SECRETS_WORDS.once);
    await vi.waitFor(() => expect(h.confirms()).toBe(1));

    const after = h.start();
    await after.secrets.view();
    const note = `${SECRET_CUT_OFF_CARD}${asked.request}`;
    expect(h.ids()).toEqual([note]);
    expect(h.notes).toEqual([note]);
    const card = h.stack.get(note);
    expect(card).toMatchObject({
      title: SECRET_APPROVAL_CARD_WORDS.cutOffTitle,
      taskId: TASK,
      meta: "Plan the week",
      actions: [],
    });
    expect(card?.body).toContain(SECRET_APPROVAL_CARD_WORDS.cutOffBody(1));
    expect(card?.body).toContain(SECRET_APPROVAL_CARD_WORDS.notStartedAskAgain);
    expect(card?.body).toContain(INPUT.label);
    expect(card?.body).toContain("Read my next planning meeting");
    expect(h.ended).toEqual([{ task: TASK, state: "invalidated", restarted: true }]);

    // A second restart leaves the note up and says nothing again.
    await h.start().secrets.view();
    expect(h.ids()).toEqual([note]);
    expect(h.notes).toEqual([note]);
    expect(h.ended).toHaveLength(1);
  });

  it("leaves no note for a use nobody pressed, or one whose confirmation was refused", async () => {
    const h = home();
    const before = h.start();
    await ask(before.secrets);
    h.confirmWith(false);
    await before.press(cardUp(h), SECRETS_WORDS.once);
    expect(h.confirms()).toBe(1);

    await h.start().secrets.view();
    expect(h.notes).toEqual([]);
    expect(h.ended).toEqual([{ task: TASK, state: "invalidated", restarted: true }]);
  });

  it("does not say the crewmate heard when no open task asked", async () => {
    const h = home();
    const before = h.start();
    await ask(before.secrets, "closed-task");
    h.confirmWith(new Promise(() => {}));
    void before.press(cardUp(h), SECRETS_WORDS.once);
    await vi.waitFor(() => expect(h.confirms()).toBe(1));

    await h.start().secrets.view();
    const [note] = h.notes;
    const body = h.stack.get(note ?? "")?.body;
    expect(body).toContain(SECRET_APPROVAL_CARD_WORDS.cutOffBody(1));
    expect(body).not.toContain(SECRET_APPROVAL_CARD_WORDS.notStartedAskAgain);
    expect(h.ended).toEqual([]);
  });

  it("names only the uses the restart ended, not one that ended before it", async () => {
    const h = home();
    const before = h.start();
    await before.secrets.put(INPUT);
    const mail = { ...INPUT, ref: "mail", label: "Mail" };
    await before.secrets.put(mail);
    const inject = before.secrets.commandFor({ task: TASK }).inject;
    await inject({
      ...run("changed", ["/bin/cat", "/dev/null"], "Read the replaced secret"),
      env: { MAIL_TOKEN: mail.ref },
    });
    const waiting = await inject(
      run("waiting", ["/bin/sh", "-c", "exit 0"], "Read the waiting run"),
    );
    const shown = (await before.secrets.view()).entries.find(({ ref }) => ref === mail.ref);
    await before.secrets.put({
      ...mail,
      value: "invented-replacement",
      expectedVersion: shown?.version ?? 0,
      expectedRevision: shown?.revision ?? null,
    });
    h.confirmWith(new Promise(() => {}));
    void before.press(cardUp(h), SECRETS_WORDS.once);
    await vi.waitFor(() => expect(h.confirms()).toBe(1));
    expect(h.ended).toEqual([{ task: TASK, state: "invalidated" }]);

    await h.start().secrets.view();
    const note = h.stack.get(`${SECRET_CUT_OFF_CARD}${waiting.request}`);
    expect(note?.body).toContain(SECRET_APPROVAL_CARD_WORDS.cutOffBody(1));
    expect(note?.body).toContain("Read the waiting run");
    expect(note?.body).not.toContain("Read the replaced secret");
    expect(h.notes).toEqual([note?.id]);
  });

  it("says the same when it was confirmed but not started, on this computer or from a device", async () => {
    for (const from of ["here", "device"] as const) {
      const h = home();
      const before = h.start();
      const asked = await ask(before.secrets);
      const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      if (from === "device") {
        const key = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        await before.secrets.enroll({ ...PHONE, key });
        await before.press(ENROLL_CARD, SECRET_DEVICE_WORDS.confirm);
      }
      const held = h.holdStarts();
      if (from === "here") void before.press(cardUp(h), SECRETS_WORDS.once);
      else {
        const { home: secretsHome, waiting } = await before.secrets.approvals(PHONE.device);
        const [use] = waiting;
        if (!secretsHome || !use?.nonce) throw new Error("No challenge for the device.");
        const { request, digest, nonce, expires } = use;
        const facts = { home: secretsHome, device: PHONE.device, generation: 1 };
        const signature = sign(
          "sha256",
          Buffer.from(decisionMessage({ ...facts, request, digest, nonce, expires })),
          pair.privateKey,
        ).toString("base64");
        await before.secrets.decideRemotely({
          kind: "allow",
          request,
          device: PHONE.device,
          generation: 1,
          nonce,
          signature,
        });
      }
      await vi.waitFor(() => expect(held()).toBe(1));

      await h.start().secrets.view();
      expect(h.notes).toEqual([`${SECRET_CUT_OFF_CARD}${asked.request}`]);
    }
  });
});
