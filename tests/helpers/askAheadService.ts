import {
  githubIntegration,
  IntegrationSettingsStore,
  IntegrationsService,
} from "../../src/core/integrations";
import type { IntegrationAllowance, IntegrationAsk } from "../../src/shared/writeAsk";
import { scratchDir } from "./scratchDirs";

/**
 * A GitHub integration through a stand-in gateway, its asks and task yeses
 * kept in memory, for asking ahead (docs/integrations.md, "Asking ahead"):
 * `writes` names each request that reached GitHub, `presented` each ask
 * whose card went up. `row` and `call` use the old broad `write`, which runs
 * as the smaller action its path belongs to. `reader` makes the task an
 * unsafe data reader.
 */
export function askingAhead(options: { reader?: boolean } = {}) {
  const store = new IntegrationSettingsStore(scratchDir("infinitary-ask-ahead-"));
  const writes: string[] = [];
  const binding = githubIntegration({
    signIns: {
      stateOf: () => "ok",
      loginOf: () => "octo",
      checkNow: async () => {},
      signOut: () => {},
    },
    gateway: {
      read: async (taskId, input) => {
        writes.push(`${taskId} ${input.method ?? "GET"} ${input.path}`);
        return "[]";
      },
      readAsSeat: async () => "[]",
      write: async (taskId, input) => {
        writes.push(`${taskId} ${input.method} ${input.path}`);
        return '{"number":7}';
      },
      writeAsSeat: async () => "{}",
      readAsPanel: async () => "[]",
      writeAsPanel: async () => "{}",
    },
  });
  const kept = new Map<string, IntegrationAsk>();
  const presented: string[] = [];
  const allowances = new Map<string, IntegrationAllowance[]>();
  const service = new IntegrationsService({
    bindings: [binding],
    store,
    asks: {
      keep: (_taskId, ask) => {
        kept.set(ask.id, ask);
      },
      keepForFirstmate: (ask) => {
        kept.set(ask.id, ask);
        return `integration-ask-${ask.id}`;
      },
      present: (_taskId, ask) => {
        presented.push(ask.id);
      },
      take: (_taskId, id) => {
        const ask = kept.get(id);
        if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
        ask.sentAt = Date.now();
        return { ask };
      },
      record: () => {},
      allow: (taskId, allowance) => {
        allowances.set(taskId, [...(allowances.get(taskId) ?? []), allowance]);
      },
      allowances: (taskId) => allowances.get(taskId) ?? [],
    },
    ...(options.reader ? { readers: { is: () => true, holds: () => {} } } : {}),
  });
  // Removals start off; a job that deletes what it made has them turned on.
  service.configure("github", {
    actions: { delete_file: true, delete_repository: true, other_delete: true },
  });
  const reason = "Run the live merge check with two scratch projects, then delete both.";
  const row = (method: string, path: string, body = "{}") => ({
    name: "GitHub",
    action: "write",
    input: { method, path, body },
    reason,
  });
  const call = (method: string, path: string) =>
    service
      .forTask("task-1")
      .call("GitHub", "write", { method, path, body: "{}" }, undefined, reason);
  const ahead = (rows: unknown) => {
    const reach = options.reader ? service.forReader("task-1") : service.forTask("task-1");
    if (!reach.ahead) throw new Error("this reach cannot ask ahead");
    return reach.ahead(rows);
  };
  return { service, writes, kept, presented, allowances, row, call, ahead };
}
