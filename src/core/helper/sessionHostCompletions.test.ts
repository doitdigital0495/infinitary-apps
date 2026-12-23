import { cpSync } from "node:fs";
import type { PlacedEventRecord, PlacedSpec } from "@shared/work";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  MODEL,
  model,
  PROVIDER,
  runtime,
  sessionHostHooks,
  TASK,
} from "../../../tests/helpers/sessionHostWorld";
import { steppedOutbox } from "../../../tests/helpers/steppedOutbox";
import { createPiSessionFactory } from "../pi/sessionFactory";
import type { OutboxTransportFactory } from "./outboxWriter";
import { PlacedTasks } from "./placedTasks";
import { SessionHost } from "./sessionHost";

sessionHostHooks();

const spec: PlacedSpec = {
  binding: { backend: "pi", provider: PROVIDER },
  model: { provider: PROVIDER, id: MODEL },
  thinking: { level: "off" },
  instructions: "You are a crewmate on another Mac.",
  tools: ["report"],
};

/** The outbox's writer, whose disk stops answering at the first write that holds a tool completion. */
function stallsAtCompletion() {
  const stepped = steppedOutbox();
  let stalled = false;
  const factory: OutboxTransportFactory = (news, lost) => {
    const transport = stepped.factory(news, lost);
    return {
      close: transport.close,
      send: (order) => {
        if (order.kind === "append" && order.lines.includes('"kind":"completed"')) stalled = true;
        transport.send(order);
        if (!stalled)
          setImmediate(() => {
            if (stalled) return;
            stepped.write();
            stepped.hearAll();
          });
      },
    };
  };
  return { factory, stalled: () => stalled };
}

/** The computer's conversations over `dir`, and each tool completion number its home is sent. */
function computer(dir: string, writer?: OutboxTransportFactory) {
  const sent: number[] = [];
  const host = new SessionHost({
    tasks: new PlacedTasks(dir, undefined, writer),
    factories: { pi: createPiSessionFactory({ agentDir: `${dir}/pi-agent` }) },
    bind: async () => ({ backend: "pi", runtime }),
    log: () => {},
    ask: async (channel, args) => {
      if (channel !== "inf:work:events") return { text: `${channel} done` };
      const [{ events }] = args as [{ events: PlacedEventRecord[] }];
      for (const { event } of events)
        if (event.type === "tool_observation" && event.fact.kind === "completed")
          sent.push(event.sequence);
      const through = events.at(-1)?.seq ?? 0;
      return { through, kept: through };
    },
  });
  host.reached();
  const open = () => host.answer("inf:session:open", [{ orderId: "open:1", task: TASK, spec }]);
  return { host, open, sent };
}

// Intent: INA-512, "stop such a number from being lost". A kill between a
// completion's hand-over to the outbox writer and that writer's sync left its
// number in no file, and the home read the next one as a gap.
it("still holds a completion the app was killed over before the disk had it, and sends it under its own number", async () => {
  const dir = scratchDir("infinitary-completion-kill-");
  const killed = scratchDir("infinitary-completion-killed-");
  const disk = stallsAtCompletion();
  const before = computer(dir, disk.factory);
  try {
    await before.open();
    model([{ tools: [{ name: "report", args: { text: "The header is done." } }] }]);
    await before.host.answer("inf:session:prompt", [
      { orderId: "rows:5", task: TASK, text: "Go." },
    ]);
    await expect.poll(disk.stalled).toBe(true);
    // The folder as a kill leaves it now; this run goes on only so the test can stop it.
    cpSync(dir, killed, { recursive: true });
    expect(before.sent).toEqual([]);
  } finally {
    await before.host.close();
  }

  const after = computer(killed);
  try {
    await after.open();
    await expect.poll(() => after.sent.length).toBeGreaterThan(0);
    // 1 is the prompt's own guidance, so the call's completion is 2.
    expect(after.sent).toEqual([2]);
  } finally {
    await after.host.close();
  }
});
