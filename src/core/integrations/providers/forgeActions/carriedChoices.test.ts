import type { ForgeSignInState } from "@shared/forges";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import type { IntegrationBinding } from "../../binding";
import { IntegrationsService } from "../../service";
import { IntegrationSettingsStore } from "../../store";
import { githubIntegration } from "../github";

/**
 * Source: the approved plan of INA-426: "GitHub's Always allowed read carries
 * to every read; its Always allowed write does not, so changes ask and
 * deletes start Off." A saved yes is bound to its action's words, so each
 * case writes them as the build before the split served them.
 */
const PLACES = [
  {
    target: ["github", "github.com", "GitHub"],
    read: "GET or HEAD one path of GitHub's REST API through the captain's GitHub sign-in, such as /user/repos?sort=updated&per_page=100 or /search/issues?q=...; it reaches whatever that sign-in may read. JSON only, no GraphQL; the answer's nextPath reads the next page.",
    write:
      "POST, PATCH, PUT or DELETE one path through the captain's GitHub sign-in; body is JSON text. The integration approval rule decides when it runs. Merges and default-branch moves are refused; they use the merge card.",
  },
  {
    target: ["github", "git.example.com", "GitHub Enterprise"],
    read: "GET or HEAD one path of GitHub Enterprise's REST API through the captain's GitHub Enterprise sign-in, such as /user/repos?sort=updated&per_page=100 or /search/issues?q=...; it reaches whatever that sign-in may read. JSON only, no GraphQL; the answer's nextPath reads the next page.",
    write:
      "POST, PATCH, PUT or DELETE one path through the captain's GitHub Enterprise sign-in; body is JSON text. The integration approval rule decides when it runs. Merges and default-branch moves are refused; they use the merge card.",
  },
  {
    target: ["gitlab", "gitlab.com", "GitLab"],
    read: "GET or HEAD one relative GitLab REST API path (the part after /api/v4), such as /projects?membership=true or /user. JSON only; nextPath reads the next page.",
    write:
      "POST, PATCH, PUT or DELETE one relative GitLab REST API path, with body as JSON text. The integration approval rule decides when it runs. Merges and default-branch moves require the merge card.",
  },
  {
    target: ["bitbucket", "bitbucket.org", "Bitbucket"],
    read: "GET or HEAD one relative Bitbucket Cloud REST API path (the part after /2.0), such as /repositories/{workspace}?role=member or /user. JSON only; nextPath reads the next page.",
    write:
      "POST, PATCH, PUT or DELETE one relative Bitbucket Cloud REST API path, with body as JSON text. The integration approval rule decides when it runs. Merges and default-branch moves require the merge card.",
  },
  {
    target: ["bitbucket", "bitbucket.example.com", "Bitbucket"],
    read: "GET or HEAD one relative Bitbucket Data Center REST API path (the part after the server's address, starting with /rest/), such as /rest/api/latest/repos?permission=REPO_WRITE or /rest/api/latest/dashboard/pull-requests. JSON only; nextPath reads the next page.",
    write:
      "POST, PATCH, PUT or DELETE one relative Bitbucket Data Center REST API path, with body as JSON text. The integration approval rule decides when it runs. Merges and default-branch moves require the merge card.",
  },
] as const;

function saved({ target: [kind, host, label], read, write }: (typeof PLACES)[number]) {
  const id = "forge";
  const settings = scratchDir("fm-carried-choices-");
  const unreached = async (): Promise<never> => {
    throw new Error("no call is made in this test");
  };
  const before: IntegrationBinding = {
    kind: "github",
    identity: { id, name: label },
    connections: () => [
      {
        id,
        account: "octo",
        health: "ok",
        actions: [
          { name: "read", label: "Read", effect: "reads", description: read, input: z.unknown() },
          {
            name: "write",
            label: "Change something",
            effect: "changes",
            description: write,
            input: z.unknown(),
          },
        ],
      },
    ],
    check: unreached,
    remove: () => {},
    call: unreached,
  };
  const now = githubIntegration(
    {
      signIns: {
        stateOf: (): ForgeSignInState => "ok",
        loginOf: () => "octo",
        checkNow: async () => {},
        signOut: () => {},
      },
      gateway: { read: unreached, write: unreached, readAsSeat: unreached, writeAsSeat: unreached },
    },
    { host, id, name: label, label, kind },
  );
  const start = (binding: IntegrationBinding) =>
    new IntegrationsService({ bindings: [binding], store: new IntegrationSettingsStore(settings) });
  /** The rules after the update, as `effect: rules it holds`. */
  const after = () => {
    const actions = start(now).view().integrations[0]?.actions ?? [];
    const held = (of: typeof actions) => [...new Set(of.map((action) => action.rule))];
    return {
      reads: held(actions.filter((action) => action.effect === "reads")),
      changes: held(actions.filter((action) => action.effect !== "reads" && !action.startsOff)),
      deletes: held(actions.filter((action) => action.startsOff === true)),
    };
  };
  return { id, before: () => start(before), after };
}

describe.each(PLACES)("$target: a choice saved before the split", (place) => {
  it("carries Always allowed to every read, and to no change or delete", () => {
    const f = saved(place);
    const service = f.before();
    service.setRule(f.id, "read", true);
    service.setRule(f.id, "write", true);
    expect(f.after()).toEqual({ reads: ["allow"], changes: ["ask"], deletes: ["never"] });
  });

  it("keeps off whatever it had turned off", () => {
    const f = saved(place);
    f.before().configure(f.id, { actions: { read: false, write: false } });
    expect(f.after()).toEqual({ reads: ["never"], changes: ["never"], deletes: ["never"] });
  });
});
