import type { SignInKind } from "@shared/forgeKinds";
import type { ForgeSignInState } from "@shared/forges";
import { INTEGRATION_KIND_NAMES, INTEGRATIONS_SIGN_IN_HOST } from "@shared/integrations";
import type { GithubReadInput } from "../../forge";
import { apiDialectAt, type IntegrationWriteInput } from "../../forge/api";
import type { IntegrationBinding, IntegrationCaller } from "../binding";
import { forgeScope } from "../scopes";
import { type ForgeActionInput, forgeActions } from "./forgeActions";
import { changesOther, takesForm, withoutSecrets } from "./forgeActions/answers";
import { forgeActionLabel, forgeGroup } from "./forgeActions/labels";
import { GITHUB_RELEASE_EVENTS, lookForReleases, RELEASE_PUBLISHED } from "./githubReleases";
import { GITHUB_RUN_EVENTS, lookForRuns, type MovedRepositories } from "./githubRuns";

/**
 * GitHub as an integration (docs/integrations.md, "GitHub"): the app's own
 * github.com sign-in, made and kept by the forge (`ForgeSignIns`,
 * `docs/forge.md`), seen through the integrations seam. Its actions are the
 * host's REST API by name (`forgeActions`), each sent as one of the gateway's
 * two calls through that sign-in, behind the integration's per-action
 * approval owner. Project delivery keeps the forge's rules.
 */

const GITHUB_ID = "github";

/** The gateway's calls through the github.com sign-in, whoever asks. */
export type GithubIntegrationGateway = {
  /** A task's read or write, through the github.com sign-in whatever its project is. */
  read: (taskId: string, input: GithubReadInput, through: "account") => Promise<string>;
  write: (taskId: string, input: IntegrationWriteInput, through: "account") => Promise<string>;
  /** The first mate's read: it has no task, so its calls count as the seat's own. */
  readAsSeat: (input: GithubReadInput) => Promise<string>;
  /**
   * The first mate's change, once the integration's approval let it run
   * (INF-1108): its calls count as the seat's own, under the same guards.
   */
  writeAsSeat: (input: IntegrationWriteInput) => Promise<string>;
  /**
   * A panel's read and change (docs/integrations.md, "Panels"): a panel is
   * no task and no seat, so its calls spend no allowance. Without them a
   * panel's call is refused.
   */
  readAsPanel?: (panel: string, input: GithubReadInput) => Promise<string>;
  writeAsPanel?: (panel: string, input: IntegrationWriteInput) => Promise<string>;
  /**
   * An Automation rule's look at GitHub's events (`readForLook`), which
   * throws when it cannot read; without it the binding tells no events.
   */
  readForLook?: (input: GithubReadInput) => Promise<string>;
};

export type GithubIntegrationOptions = {
  signIns: {
    stateOf: (host: string) => ForgeSignInState | undefined;
    loginOf: (host: string) => string | null;
    checkNow: (host: string) => Promise<void>;
    signOut: (host: string) => void;
    /** Whether the host's sign-in file is here, without reading its token. */
    present?: (host: string) => boolean;
  };
  gateway: GithubIntegrationGateway;
  now?: () => number;
};

/** The two actions that delete the project itself, which the gateway refuses to any other. */
const DELETES_PROJECT = new Set(["delete_repository", "delete_project"]);

export function githubIntegration(
  options: GithubIntegrationOptions,
  target: { host: string; id: string; name: string; label: string; kind: SignInKind } = {
    host: INTEGRATIONS_SIGN_IN_HOST,
    id: GITHUB_ID,
    name: INTEGRATION_KIND_NAMES.github,
    label: "GitHub",
    kind: "github",
  },
): IntegrationBinding {
  const { host, id, name, label, kind } = target;
  // A server running another product than the kind's public host (Bitbucket
  // Data Center) speaks its own REST API.
  const dialect = apiDialectAt(kind, host) ?? kind;
  const { sorter, actions: named, splits } = forgeActions(dialect);
  // Allow for this task covers one action in one repository or project; the project itself asks apart.
  const scope = forgeScope(dialect);
  // GitHub Actions is the product's name on a company's own server too.
  const said = (words: string) => words.replaceAll(/GitHub(?! Actions)/g, label);
  const actions = () =>
    named.map(({ groupId, ...action }) => ({
      ...action,
      scope,
      label: forgeActionLabel(dialect, action.name),
      group: forgeGroup(dialect, groupId),
      description: said(action.description),
    }));
  // The words an earlier build gave its two broad actions, which a saved yes is bound to.
  const earlier = splits.map((split) => ({
    ...split,
    was: {
      ...split.was,
      descriptions: split.was.descriptions.map((words) => words.replaceAll("GitHub", label)),
    },
  }));
  const { gateway } = options;
  const read = async (caller: IntegrationCaller, input: GithubReadInput): Promise<string> => {
    if (caller.kind === "task") return gateway.read(caller.taskId, input, "account");
    if (caller.kind === "firstmate") return gateway.readAsSeat(input);
    if (!gateway.readAsPanel) throw new Error(`panels cannot reach ${label} here.`);
    return gateway.readAsPanel(caller.panel.key, input);
  };
  const write = async (
    caller: IntegrationCaller,
    input: IntegrationWriteInput,
  ): Promise<string> => {
    if (caller.kind === "task") return gateway.write(caller.taskId, input, "account");
    if (caller.kind === "firstmate") return gateway.writeAsSeat(input);
    if (!gateway.writeAsPanel) throw new Error(`panels cannot reach ${label} here.`);
    return gateway.writeAsPanel(caller.panel.key, input);
  };
  // An Automation rule looks at GitHub's runs API, which GitLab's pipelines are not, nor Bitbucket's.
  const readForLook = dialect === "github" ? gateway.readForLook : undefined;
  const moved: MovedRepositories = new Map();
  return {
    kind: "github",
    identity: { id, name },
    connections: () => {
      const health = options.signIns.stateOf(host);
      if (health === undefined) return [];
      return [
        {
          id,
          account: options.signIns.loginOf(host),
          health,
          actions: actions(),
          splits: earlier,
          ...(readForLook ? { events: [...GITHUB_RUN_EVENTS, ...GITHUB_RELEASE_EVENTS] } : {}),
        },
      ];
    },
    ...(readForLook
      ? {
          look: (
            _id: string,
            event: string,
            cursor: string | null,
            filter?: Record<string, string>,
          ) =>
            event === RELEASE_PUBLISHED
              ? lookForReleases(readForLook, cursor, filter, (options.now ?? Date.now)(), moved)
              : lookForRuns(readForLook, event, cursor, filter, (options.now ?? Date.now)(), moved),
        }
      : {}),
    ...(options.signIns.present ? { saved: () => options.signIns.present?.(host) ?? false } : {}),
    check: () => options.signIns.checkNow(host),
    remove: () => options.signIns.signOut(host),
    call: async (_id, action, input, caller) => {
      const call = input as ForgeActionInput;
      const { method, path } = call;
      if (method === "GET" || method === "HEAD")
        return { text: withoutSecrets(action, await read(caller, { method, path })) };
      const other = await changesOther(action, sorter.sort(call), call, (at) =>
        read(caller, { path: at }),
      );
      if (other !== undefined) throw new Error(other);
      return {
        text: withoutSecrets(
          action,
          await write(caller, {
            ...call,
            method,
            ...(takesForm(dialect, call) ? { form: true } : {}),
            ...(DELETES_PROJECT.has(action) ? { deletesProject: true } : {}),
          }),
        ),
      };
    },
  };
}
