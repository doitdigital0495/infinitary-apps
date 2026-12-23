import type { ChangePresentation } from "@shared/changePresentation";
import { describe, expect, it, vi } from "vitest";
import { deliveringFromAnotherBranch, original, saved } from "../../../tests/helpers/savedStory";

// Integration cohort (docs/test-cohorts.md): saved() keeps its task's project in a real git
// repository, so what the product spawns runs at this run's own priority
// (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// INA-534 (its goal: "publish a changed pull request story to a pull request that is already open
// without pushing a new version"): the answer named only a pull request "already open", so dropped
// lines read as success.
describe("what a publication says of a story's project text", () => {
  const TASK = "ab12cd34";
  const LINES = "Closes #12";
  const MISSING = "The description lacks the story's projectText.";
  const title = "fix: keep the saved story";

  /** The published story beside these revisions, as an older home left it: no text on its publication. */
  async function published(revisions: (story: ChangePresentation) => ChangePresentation[]) {
    const at = await saved();
    at.bringBranchHome.mockResolvedValue("");
    at.readHead.mockResolvedValue(original);
    at.tasks.delivery.updateChangePresentation(TASK, (record) => {
      if (!record?.published || "projectText" in record.published)
        throw new Error("Expected a publication that keeps no project text");
      return { ...record, revisions: revisions(at.story) };
    });
    return at;
  }

  it("says the description shows the new revision once its changed lines are there", async () => {
    const at = await published((story) => [story, { ...story, revision: 2, projectText: LINES }]);
    const said = await at.service.publication.open(TASK, { title, presentation: 2 });
    expect(said).toContain("Its description now shows presentation 2.");
    expect(said).not.toContain(MISSING);
    expect(at.forge.change?.headSha).toBe(original);
    expect(at.forge.change?.body).toMatch(/^Closes #12\n\n## Why\n/);
    expect(at.forge.change?.body).toContain("Story 2 ·");
    expect(at.forge.change?.body).not.toContain("Story 1 ·");
  });

  it("says the lines an older app dropped are missing, and adds them with around", async () => {
    const at = await published((story) => [{ ...story, projectText: LINES }]);
    const again = { title, presentation: 1 };
    const said = await at.service.publication.open(TASK, again);
    expect(said).toContain(MISSING);
    expect(said).not.toContain("now shows");
    expect(at.forge.change?.body).toMatch(/^## Why\n/);
    expect(at.forge.change?.body).not.toContain(LINES);
    await at.service.publication.open(TASK, { ...again, around: { from: "", to: LINES } });
    expect(at.forge.change?.body).toMatch(/^Closes #12\n\n## Why\n/);
    expect(await at.service.publication.open(TASK, again)).toContain(
      "Its description now shows presentation 1.",
    );
  });

  // INA-612's review: a dropped "Closes" line read as gone while the merge would still act on it.
  it("names the earlier lines a story without any leaves standing", async () => {
    const at = await published((story) => [story, { ...story, revision: 2, projectText: LINES }]);
    expect(await at.service.publication.open(TASK, { title, presentation: 2 })).toContain(
      "Its description now shows presentation 2.",
    );
    // Only the newest prepared revision publishes, so the third waits for the second.
    at.tasks.delivery.updateChangePresentation(TASK, (record) => {
      if (!record) throw new Error("Expected the published story's record");
      return { ...record, revisions: [...record.revisions, { ...at.story, revision: 3 }] };
    });
    const without = { title, presentation: 3 };
    const said = await at.service.publication.open(TASK, without);
    expect(said).toContain("Its description now shows presentation 3.");
    expect(said).toContain(`published before still stand around it:\n${LINES}\n`);
    expect(at.forge.change?.body).toMatch(/^Closes #12\n\n## Why\n/);
    const taken = await at.service.publication.open(TASK, {
      ...without,
      around: { from: LINES, to: "" },
    });
    expect(taken).not.toContain("still stand");
    expect(at.forge.change?.body).not.toContain(LINES);
  });

  it("says on the merge card's way that lines a person took away are missing", async () => {
    const { at, story } = await deliveringFromAnotherBranch();
    const words = { ...story, title: "feat: share the story", projectText: LINES };
    await at.service.mergeCard.walk(TASK, words);
    const opened = at.forge.change;
    if (!opened?.body?.startsWith(`${LINES}\n\n`)) throw new Error("Expected the lines to open");
    at.forge.change = { ...opened, body: opened.body.slice(LINES.length + 2) };
    const why = ["Say why the lines matter."];
    expect(await at.service.mergeCard.walk(TASK, { ...words, why })).toMatchObject({
      did: [
        "Prepared story revision 2 at the committed version.",
        expect.stringMatching(/^Published the story on pull request #1413 /),
        expect.stringContaining(MISSING),
      ],
      ready: { revision: 2 },
    });
    expect(at.forge.change?.body).toContain("Say why the lines matter");
    expect(at.forge.change?.body).not.toContain(LINES);
  });
});
