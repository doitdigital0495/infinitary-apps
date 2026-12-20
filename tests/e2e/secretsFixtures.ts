import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { secretName } from "../../src/shared/secretNames";
import { SECRET_APPROVAL_CARD_WORDS, secretsNamed } from "../../src/shared/secrets";

/** The disposable secret the Secrets journeys save, and the approval card titles they expect for it. */
export const LABEL = "Staging deployment";
export const REFERENCE = "staging-deploy";
export const TOKEN = "invented-staging-proof-token";
export type SavedForTitle = readonly { ref: string; label: string; environment?: string }[];
/** The requested secrets named among every saved one, as Settings names them. */
const titleNames = (saved: SavedForTitle) =>
  saved.map((one) =>
    secretName(
      saved.map((entry) => ({ ...entry, environment: entry.environment ?? "" })),
      one.ref,
    ),
  );
/** A service use's approval card title: the named secrets and the task that asked. */
export const approvalTitle = (saved: SavedForTitle, task: string | null = null) =>
  SECRET_APPROVAL_CARD_WORDS.title(secretsNamed(titleNames(saved)), task);
/** A program run's approval card title: the named secrets and the program that receives them. */
export const programTitle = (saved: SavedForTitle, program: string) =>
  SECRET_APPROVAL_CARD_WORDS.titleProgram(titleNames(saved), program);
// A run names the real file behind its program: on Debian and Ubuntu /bin/sh is dash.
export const SH = basename(realpathSync("/bin/sh"));
export const TRUE = basename(realpathSync("/usr/bin/true"));
