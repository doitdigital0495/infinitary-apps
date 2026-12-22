import { type BuildIdentity, buildIdentitySchema } from "@shared/buildIdentity";
import type { HomeSource } from "../connection/connection";
import { hostEnv } from "../hostEnv";
import type { StarterSession } from "../update/devStarter";
import { streamGitProcess } from "../workspace/gitProcess";

/**
 * This Mac's own build when `pnpm dev`'s starter started it (docs/devices.md,
 * "Matching the home's build"): the commit it read at that start. A run
 * with edits not committed still names its commit: a computer matched to it
 * builds that commit, never the edits.
 */
export function starterBuild(session: StarterSession): BuildIdentity {
  return buildIdentitySchema.parse({ commit: session.commit, source: true });
}

/**
 * What this Mac sends a computer it asks to build its source
 * (`ConnectionOptions.source`): the committed tree at the starter's commit,
 * as one gzipped tar `git archive` makes as it is sent, from the copy the
 * starter runs. Uncommitted edits are never in it.
 */
export function homeSourceOf(session: Pick<StarterSession, "root" | "commit">): HomeSource {
  return {
    commit: session.commit,
    archive: () => {
      const git = streamGitProcess("git", ["archive", "--format=tar.gz", session.commit], {
        cwd: session.root,
        env: hostEnv(),
      });
      const ended = git.done.catch((error: { code?: unknown }) => {
        throw new Error(`Packing the source stopped (${error.code}).`);
      });
      return { stream: git.stream, ended, stop: git.stop };
    },
  };
}
