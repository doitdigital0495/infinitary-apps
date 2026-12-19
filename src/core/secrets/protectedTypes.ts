import type { FreshAuthentication } from "./approvals";
import type { Evaluation } from "./authority";
import type { SecretBroker } from "./brokers";
import type { SecretCustody } from "./custody";
import type { LinkedSecretSource } from "./linkedSource";
import type { ProtectedSecrets } from "./protected";
import type { RecipientFacts, WorkingCopy } from "./recipient";
import type { UseComputer } from "./requests";
import type { PreparedSecret } from "./vault";

export type ProtectedSecretsOptions = {
  /** The owner's private folder, outside every project: `<userData>/secrets`. */
  dir: string;
  custody: SecretCustody;
  /** Absent on a computer that cannot confirm the person (a headless start): human Allow waits. */
  authentication?: FreshAuthentication;
  /** The host environment a recipient's few base variables come from (`hostEnv`). */
  environment: () => NodeJS.ProcessEnv;
  now?: () => number;
  /** Trusted consumer adapters, supplied as code by composition, never from agent or saved input. */
  brokers?: readonly SecretBroker[];
  /** Trusted linked credential sources (e.g. 1Password), supplied as code by composition only. */
  linkedSources?: readonly LinkedSecretSource[];
  /** A task's app-made working copy here, and on the computer that runs work it is placed on, so
   * a saved decision follows the project (docs/secrets.md, "A decision that follows the project"). */
  workingCopy?: (task: string) => WorkingCopy | undefined;
  placedCopy?: (task: string, computer: string) => WorkingCopy | undefined;
  /**
   * The key of the project a task belongs to, from the task's own record and
   * never the request, so Always allowed covers the crew's runs inside the
   * projects the person picked (docs/secrets.md, "Always allowed").
   */
  projectOf?: (task: string) => string | undefined;
  /**
   * Whether the paired device an enrolled key came from may still approve
   * (`approvesSecretUses`): a computer whose Can control your first mate is
   * off keeps its key but its window is refused, so it is never named as where
   * to allow (docs/secrets.md, "Saved decisions"). Absent, every key counts.
   */
  approves?: (paired: string) => boolean;
  /**
   * Create the root key when nothing was ever sealed here. Only the trusted
   * controller's first Add sets it; an ordinary start never creates custody.
   */
  initialize?: boolean;
};

/** What a trusted approval screen shows: checked facts, and the requester's words beside them. */
export type UseDescription = {
  request: string;
  /** The operation key a saved Allow names (`recipient.ts`), so a card can save this exact run. */
  operation: string;
  /** Every key a saved decision may name for this run (`PreparedRecipient.operations`). */
  operations: string[];
  facts: RecipientFacts;
  /** The computer the program runs on, when it is not this one. */
  computer?: UseComputer;
  secrets: PreparedSecret[];
  reason: string;
  evaluation: Evaluation;
  /**
   * The task Allow for this task would cover, when the card may offer it
   * (docs/secrets.md, "Allow for this task"): a task asked, the program runs
   * on this computer or on a computer that runs a covered run in place, and
   * no saved Ask covers the run.
   */
  forTask?: string;
  /** The task allowance this use ran under, with no card. */
  allowance?: string;
};

export type RecoveryRestore =
  | "restored"
  | "refused"
  | "invalid"
  | "busy"
  | "changed"
  | "locked"
  | "unavailable"
  | "unknown";
/** What a move asks of the owner on the old home (docs/devices.md, "Secrets in a move"). */
export type MoveOwner = Pick<
  ProtectedSecrets,
  "canConfirm" | "confirmMove" | "sealForMove" | "endMove"
>;
/** A start-over's outcome; `unneeded` when storage does not read lost or tampered. */
export type SecretsStartOver =
  | "started"
  | "unneeded"
  | "refused"
  | "busy"
  | "changed"
  | "locked"
  | "unavailable"
  | "unknown";
