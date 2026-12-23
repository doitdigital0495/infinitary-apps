/**
 * Files split out of a file to keep it under the size check's warning line
 * (`scripts/file-sizes.ts`), each with the file it left, and what the unit
 * test selector (`scripts/unit-reach.ts`) keeps selecting for them.
 *
 * An owner split out of a source file selects what a change to that file
 * selects: the tests an edit to its code selected while it lived there, which
 * its own imports no longer reach once that file is a hub or the tests reach
 * it three hops away. A test split out of a test file is selected wherever
 * that file is, since its cases ran wherever that file ran, the reader rows
 * that name only the file it left included.
 */
export const SPLIT_FROM: Readonly<Record<string, string>> = {
  "src/core/integrations/panelIntegrations.ts": "src/core/integrations/service.ts",
  "src/core/integrations/signInWait.ts": "src/core/integrations/service.ts",
  "src/core/integrations/providers/mcp/mcpLink.ts":
    "src/core/integrations/providers/mcp/mcpIntegration.ts",
  "src/core/orchestrator/gatewayAfterWrite.ts": "src/core/orchestrator/githubGateway.ts",
  "src/core/orchestrator/gatewayHostPaths.ts": "src/core/orchestrator/githubGateway.ts",
  "src/core/orchestrator/hostMergeQueue.ts": "src/core/orchestrator/changeMerge.ts",
  "src/core/orchestrator/pullOutcomes.ts": "src/core/orchestrator/changeMerge.ts",
  "src/core/orchestrator/schedulerOptions.ts": "src/core/orchestrator/scheduler.ts",
  "src/core/placed/loadJournal.ts": "src/core/placed/loadLine.ts",
  "src/core/placed/taskLoad.ts": "src/core/placed/loadLine.ts",
  "src/core/placed/placedAwayCopies.ts": "src/core/placed/placedCopies.ts",
  "src/core/secrets/crewUses.ts": "src/core/secrets/protected.ts",
  "src/core/secrets/useCardDrawing.ts": "src/core/secrets/settings.ts",
  "src/main/host/pageStorage.ts": "src/main/host/pageProtocol.ts",
  "src/main/view/ownAnswers.ts": "src/main/view/viewBackend.ts",
  "src/renderer/src/accounts/CustomApiDialog.tsx": "src/renderer/src/accounts/CustomApiForm.tsx",
  "src/renderer/src/accounts/customApiFormModel.ts": "src/renderer/src/accounts/CustomApiForm.tsx",
  "src/renderer/src/settings/DevicesTabView.tsx": "src/renderer/src/settings/DevicesTab.tsx",
  "src/shared/secretAskCardWords.ts": "src/shared/secrets.ts",
  "src/core/claude/claudeAuth.workComputer.test.ts": "src/core/claude/claudeAuth.test.ts",
  "src/core/core.panels.test.ts": "src/core/core.projects.test.ts",
  "src/core/orchestrator/settleOwners.keptMergeAutoMerge.test.ts":
    "src/core/orchestrator/settleOwners.keptMergeRepairs.test.ts",
  "src/core/forge/providers/github/githubForge.addresses.test.ts":
    "src/core/forge/providers/github/githubForge.test.ts",
  "src/core/helper/helper.sshConnection.test.ts": "src/core/helper/helper.test.ts",
  "src/core/homeMove/homeMove.packs.test.ts": "src/core/homeMove/homeMove.test.ts",
  "src/core/tasks/changeRecords.migration.test.ts": "src/core/tasks/changeRecords.test.ts",
  "src/core/tasks/liveValidation.publicTable.test.ts": "src/core/tasks/liveValidation.test.ts",
  "src/main/view/viewBackend.ownList.test.ts": "src/main/view/viewBackend.test.ts",
  "src/renderer/src/app/stackActions.panelCards.test.ts": "src/renderer/src/app/stackActions.test.ts",
};

/** The changed files, with the file each split-out owner among them left. */
export function withFilesLeft(changed: Iterable<string>): Set<string> {
  const subjects = new Set(changed);
  for (const file of [...subjects]) {
    const left = SPLIT_FROM[file];
    if (left) subjects.add(left);
  }
  return subjects;
}

/**
 * The selected tests, with each test of `files` split out of a selected one,
 * unless the change edits it: an edited test runs its own rounds instead.
 */
export function withSplitTests(
  selected: readonly string[],
  files: readonly string[],
  changed: readonly string[],
): string[] {
  const chosen = new Set(selected);
  for (const [part, whole] of Object.entries(SPLIT_FROM))
    if (chosen.has(whole) && files.includes(part) && !changed.includes(part)) chosen.add(part);
  return [...chosen].sort();
}
