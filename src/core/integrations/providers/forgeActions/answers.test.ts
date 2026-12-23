import { describe, expect, it } from "vitest";
import { changesOther, withoutSecrets } from "./answers";
import { forgeActions } from "./index";

/**
 * Source: the approved plan of INA-426: "Variable lists give names only,
 * never a secret value", and one action never does another's work.
 */

const answer = (body: unknown) => JSON.stringify({ status: 200, ok: true, body }, null, 2);

describe("what an answer leaves out", () => {
  // Each answer is its host's documented one, trimmed.
  it.each([
    [
      "a GitLab schedule's variables",
      "list_pipeline_schedules",
      {
        id: 13,
        cron: "0 1 * * *",
        variables: [{ key: "DEPLOY_KEY", variable_type: "env_var", value: "s3cr3t-value" }],
      },
      "DEPLOY_KEY",
    ],
    [
      "a leaked key a scan found",
      "list_security_alerts",
      [{ number: 2, secret_type: "adafruit_io_key", secret: "s3cr3t-value" }],
      "adafruit_io_key",
    ],
    [
      "a project's runner key",
      "get_project",
      { id: 42, name: "meterlab", runners_token: "s3cr3t-value" },
      "meterlab",
    ],
    [
      "a field a variable's list gains later",
      "list_variable_names",
      [{ key: "METER_URL", preview: "s3cr3t-value" }],
      "METER_URL",
    ],
  ])("holds %s", (_what, action, body, kept) => {
    const text = withoutSecrets(action, answer(body));
    expect(text).not.toContain("s3cr3t-value");
    expect(text).toContain(kept);
    expect(JSON.parse(text).note).toContain("left out");
  });

  it("holds nothing else, an issue's own words about a secret included", () => {
    const issue = answer({ number: 7, title: "Rotate the secret", labels: [{ value: "ops" }] });
    expect(withoutSecrets("get_issue", issue)).toBe(issue);
  });
});

// Bitbucket's pull request edit replaces the reviewers it leaves out, so one
// request holds the fields of two actions.
describe("a Bitbucket pull request edit that names its reviewers", () => {
  const path = "/rest/api/latest/projects/FLD/repos/meterlab/pull-requests/3";
  const now = {
    id: 3,
    version: 4,
    title: "Add the reading",
    description: "From the cellar meter.",
    reviewers: [{ user: { name: "jane.doe", displayName: "Jane" }, approved: false }],
  };
  const { sorter } = forgeActions("bitbucket-data-center");
  const why = (action: string, asked: object) => {
    const input = { method: "PUT" as const, path, body: JSON.stringify(asked) };
    return changesOther(action, sorter.sort(input), input, async () => answer(now));
  };

  it("goes as the edit when the reviewers stay as they are", async () => {
    const reviewers = [{ user: { name: "jane.doe" } }];
    const edit = { ...now, title: "Add two readings", reviewers };
    expect(await why("edit_pull_request", edit)).toBeUndefined();
    expect(await why("request_reviewers", edit)).toContain("also change title");
  });

  it("is refused as the edit when it would drop or add a reviewer", async () => {
    for (const reviewers of [[], [{ user: { name: "jane.doe" } }, { user: { name: "sam.lee" } }]])
      expect(
        await why("edit_pull_request", { ...now, title: "Add two readings", reviewers }),
      ).toContain("also change reviewers");
  });
});
