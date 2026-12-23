import type { ChangePresentation } from "@shared/changePresentation";
import { describe, expect, it, vi } from "vitest";
import { original, saved } from "../../../tests/helpers/savedStory";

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
    return { ...at, region: at.forge.change?.body ?? "" };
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
    expect(at.forge.change?.body).toBe(at.region);
    await at.service.publication.open(TASK, { ...again, around: { from: "", to: LINES } });
    expect(at.forge.change?.body).toBe(`${LINES}\n\n${at.region}`);
    expect(await at.service.publication.open(TASK, again)).toContain(
      "Its description now shows presentation 1.",
    );
  });

  it("says on the merge card's way that the lines are missing", async () => {
    const at = await published((story) => [
      { ...story, projectText: LINES },
      { ...story, revision: 2, projectText: LINES },
    ]);
    const walk = await at.service.mergeCard.walk(TASK);
    expect(walk.did.at(-2)).toMatch(/^Published the story on /);
    expect(walk.did.at(-1)).toContain(MISSING);
    expect(at.forge.change?.body).toContain("Story 2 ·");
    expect(at.forge.change?.body).not.toContain(LINES);
  });
});
