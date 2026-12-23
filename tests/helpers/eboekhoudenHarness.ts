import { join } from "node:path";
import type { IntegrationAsk } from "@shared/writeAsk";
import { afterEach } from "vitest";
import { hostEnv } from "../../src/core/hostEnv";
import {
  type IntegrationBinding,
  IntegrationSettingsStore,
  IntegrationsService,
} from "../../src/core/integrations";
import { eboekhoudenIntegration } from "../../src/core/integrations/providers/eboekhouden/eboekhoudenIntegration";
import type { IntegrationKeys } from "../../src/core/integrations/secrets";
import { ProtectedSecrets } from "../../src/core/secrets/protected";
import { SecretsSettings } from "../../src/core/secrets/settings";
import { disposableCustody } from "./disposableCustody";
import { type EboekhoudenStandIn, startEboekhoudenStandIn } from "./eboekhoudenStandIn";
import { scratchDir } from "./scratchDirs";

/**
 * The e-Boekhouden kind on real Secrets, its real broker and a loopback stand-in for the API, so
 * its unit tests read what would have left the computer and never reach an account.
 */
export const API_TOKEN = "eb_invented_api_token_value";
const standIns: EboekhoudenStandIn[] = [];
afterEach(async () => {
  await Promise.all(standIns.splice(0).map((standIn) => standIn.close()));
});

export async function eboekhoudenHarness() {
  const standIn = await startEboekhoudenStandIn({ apiToken: API_TOKEN });
  standIns.push(standIn);
  const dir = scratchDir("eboekhouden-integration-");
  const secrets = new SecretsSettings({
    recovery: {
      chooseSave: async () => async () => "saved",
      chooseRestore: async () => undefined,
    },
    open: (initialize) =>
      ProtectedSecrets.open({
        dir: join(dir, "secrets"),
        custody: disposableCustody(),
        authentication: { available: async () => true, confirm: async () => true },
        environment: hostEnv,
        initialize,
      }),
    raise: () => {},
    withdraw: () => {},
    changed: () => {},
  });
  const keys: IntegrationKeys = {
    shown: () => true,
    reference: (label) => secrets.reference(label),
    keepHidden: (input) => secrets.keepHidden(input),
    programKeys: () => secrets.programKeys(),
    forgetHidden: (ref) => secrets.forgetHidden(ref),
    registerBroker: (broker) => secrets.registerBroker(broker),
    use: (input) => secrets.use(input),
  };
  let clock = 1_800_000_000_000;
  const binding = eboekhoudenIntegration({
    root: join(dir, "integrations"),
    keys,
    baseUrl: standIn.url,
    allowLoopbackBaseUrl: true,
    changed: () => {},
    now: () => clock,
  });
  const connect = (token = API_TOKEN, replace?: string, taken: string[] = []) =>
    binding.connect(Buffer.from(token), (name) => !taken.includes(name), replace);
  const kept = new Map<string, IntegrationAsk>();
  const settings = join(dir, "settings");
  /** The app's own service over the saved choices, with `as` in place of the kind when given. */
  const service = (as: IntegrationBinding = binding) =>
    new IntegrationsService({
      bindings: [as],
      store: new IntegrationSettingsStore(settings),
      asks: {
        keep: (_taskId, ask) => void kept.set(ask.id, ask),
        present: () => {},
        take: (_taskId, id) => {
          const ask = kept.get(id);
          return ask ? { ask } : { refused: "absent" };
        },
        record: () => {},
        allow: () => {},
        allowances: () => [],
      },
    });
  /** A crewmate's call, sent by the captain's click when its rule keeps it as an ask. */
  const call = async (on: IntegrationsService, action: string, input: unknown) => {
    kept.clear();
    const { text, refused } = await on.call(
      { kind: "task", taskId: "task-1" },
      "e-Boekhouden",
      action,
      input,
      "The captain asked.",
    );
    const [ask] = kept.values();
    if (!ask) return { ran: refused === undefined, text, asked: undefined };
    const { outcome, answer } = await on.sendAsk("task-1", ask.id, "once");
    return {
      ran: outcome.kind === "ran",
      text: answer ?? ("why" in outcome ? (outcome.why ?? "") : ""),
      asked: ask.action,
    };
  };
  /** What reached the API since the last look, without the sessions. */
  const reached = () =>
    standIn.requests
      .splice(0)
      .filter((request) => request.path !== "/v1/session")
      .map(({ method, path, query, body }) => ({
        method,
        path,
        ...(Object.keys(query).length > 0 ? { query } : {}),
        ...(body === undefined ? {} : { body }),
      }));
  return {
    binding,
    secrets,
    standIn,
    connect,
    kept,
    service,
    call,
    reached,
    advance: (ms: number) => (clock += ms),
  };
}
