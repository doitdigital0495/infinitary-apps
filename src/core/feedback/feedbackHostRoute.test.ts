import { BRAND_REPOSITORY } from "@shared/brand";
import { describe, expect, it } from "vitest";
import { taskFeedback } from "./feedbackCommand";
import { startHomeFeedback } from "./feedbackHost";

/**
 * Intent: the captain's "a different route for upstream feedback ... to my
 * public repo". The home's own wiring (not a fake host) sends the similar-issue
 * search, a kept report and the signed-out issue form to the repository the
 * build's brand names, never upstream's.
 */
function wiring(signedIn: boolean) {
  const searched: string[] = [];
  const kept: string[] = [];
  const host = startHomeFeedback({
    host: {
      app: {
        version: "0.8.6",
        packaged: false,
        platform: "linux",
        userDataDir: "/nonexistent",
        resourcesDir: "/nonexistent",
      },
    } as never,
    computerName: "build-box",
    chosenName: () => undefined,
    computers: () => ({ list: () => [] }),
    vault: { list: () => [] },
    repos: { list: () => [] },
    forgeSignIns: {
      view: () => ({ signIns: [] }),
      isSignedIn: () => signedIn,
      loginOf: () => null,
    } as never,
    accountForge: (() => ({
      api: {
        call: async (_method: string, path: string) => {
          searched.push(decodeURIComponent(path));
          return { status: 200, body: '{"items":[]}' };
        },
      },
    })) as never,
    secrets: () => undefined,
    integrations: { view: () => ({ integrations: [] }) } as never,
    tasks: { byKey: () => undefined, policiesOf: () => null } as never,
    timeline: { entries: () => [] },
    githubGateway: {
      keepFeedback: (_taskId: string, write: { path: string }) => {
        kept.push(write.path);
        return "ask-1";
      },
    },
  });
  return { host, searched, kept };
}

const REPORT = {
  kind: "bug",
  title: "Reply box loses focus",
  body: "The reply box lost focus after the first word.",
};

describe("the assembled feedback host's destination", () => {
  it("names the brand's repository, which is a fork's own", () => {
    expect(wiring(true).host.repository).toBe(BRAND_REPOSITORY);
  });

  it("searches similar issues in that repository", async () => {
    const { host, searched } = wiring(true);
    await taskFeedback(host, "task-1").similar({ words: "reply box focus" });
    expect(searched[0]).toContain(`repo:${BRAND_REPOSITORY} is:issue reply box focus`);
  });

  it("keeps a signed-in report as an issue in that repository", async () => {
    const { host, kept } = wiring(true);
    await taskFeedback(host, "task-1").draft(REPORT);
    expect(kept).toEqual([`/repos/${BRAND_REPOSITORY}/issues`]);
  });

  it("answers a signed-out report as that repository's new-issue form", async () => {
    const { host } = wiring(false);
    const answer = await taskFeedback(host, "task-1").draft(REPORT);
    const url = new URL(String(answer.data?.link));
    expect(url.origin + url.pathname).toBe(`https://github.com/${BRAND_REPOSITORY}/issues/new`);
  });
});
