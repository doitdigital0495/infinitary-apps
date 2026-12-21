# A kept merge turns on GitHub's auto-merge

A pull request on a branch with GitHub's merge queue entered the queue eleven times while the project's release automation took it out five times on purpose: the kept merge added it back after every removal.
The captain chose, in INA-397, that the kept merge turn on GitHub's auto-merge for the approved version instead of adding the pull request to the queue itself, and never send again a version the project took out on purpose or one that needs a rebase.

What the first mate and a crewmate are now told:

- The `host-queue` wait's note says the approved version is queued for the branch's merge queue or on GitHub's auto-merge, which adds it once the branch's rules let it, and that it is not merged.
- A new wait, `host-held`, owns the version a person or the project's own automation took out of the queue on purpose. Its note says nothing is sent again at that version under the approval, that no answer to the removal sends it, that it merges if the project puts it back, and that a new version goes once its repair is declared with `check_change` `conflictRepair`. The first mate hears it once; the crewmate is not woken for it, and the wait rests like `host-queue`.
- `check_change`'s `answered` verdict is refused for a held version, naming why and the way forward.
- A kept merge whose pull request moved past a version it handed to GitHub's auto-merge, and whose turn-off of that auto-merge failed, stops with a transient refusal naming the failure.
- The batch line's reason for a held version says its project took it out of the host's merge queue on purpose.

Homes: the kept merge's wake note (`keptNote`, waits `host-queue` and `host-held`), the merge result's text (`hostQueued`, `hostHeld` and the moved take-back's stop in `hostMergeQueue.ts`), the answer refusal in `checkRepair.ts`, and the line-behind reason in `lineBehind.ts`.
The `host-removed` note keeps its words: a removal the host made itself, such as failed queue checks, is still answered as before.
The fixed context does not grow: every new sentence arrives only with a kept merge's wake, a merge's result or a refused answer, about 80 tokens for the `host-held` note when it fires.
