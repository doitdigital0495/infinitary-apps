import { type Card, FIRSTMATE_CARD_META } from "@shared/cards";
import { HOME } from "@shared/deviceNames";
import { SECRET_APPROVAL_CARD_WORDS, SECRET_PROMPT_CARD } from "@shared/secrets";
import { escapeCardText } from "../orchestrator/cardText";

/** Why the waiting card leaves, as the task record reads it. */
const PROMPT_CLOSED = "prompt-closed";

/** Asks the person for the uses `requests`, with `signal` ending the prompt. */
export type SecretPrompting = <T>(
  requests: readonly string[],
  confirm: (signal: AbortSignal) => Promise<T>,
) => Promise<T>;

/**
 * The system prompts open for a use card's answers (docs/secrets.md, "Trusted
 * approvals"). A press takes its card down before the system asks, so a card
 * says where the password is awaited, and the prompt is ended once none of its
 * uses still waits or Infinitary stops.
 */
export class SecretPrompts {
  private readonly open = new Map<AbortController, { card: string; requests: readonly string[] }>();
  private stopped = false;

  constructor(
    private readonly host: {
      raise: (card: Omit<Card, "author" | "priority" | "status" | "createdAt">) => void;
      withdraw: (card: string, reason: string) => void;
      homeName: () => string | undefined;
      taskOf: (request: string) => string | undefined;
      taskTitle: (task: string) => string | undefined;
      /** Whether this use still waits for an answer. */
      waits: (request: string) => boolean;
    },
  ) {}

  /** `canConfirm` is false where the system opens no prompt, so no card says one is open. */
  async ask<T>(
    requests: readonly string[],
    confirm: (signal: AbortSignal) => Promise<T>,
    canConfirm: boolean,
  ): Promise<T> {
    const end = new AbortController();
    const card = `${SECRET_PROMPT_CARD}${requests[0]}`;
    this.open.set(end, { card, requests });
    if (this.stopped || !requests.some(this.host.waits)) end.abort();
    else if (canConfirm) this.raise(card, requests);
    let answer: T;
    try {
      answer = await confirm(end.signal);
    } finally {
      this.open.delete(end);
      // `stop` already took the card down, while the record could still be written.
      if (!this.stopped) this.host.withdraw(card, PROMPT_CLOSED);
    }
    // A stopping app leaves the press unanswered, so the next start says nothing ran.
    if (this.stopped) return new Promise<T>(() => {});
    return answer;
  }

  /** Ends each prompt none of whose uses still waits. */
  settle(): void {
    for (const [end, { requests }] of this.open)
      if (!requests.some(this.host.waits)) end.abort();
  }

  stop(): void {
    this.stopped = true;
    for (const [end, { card }] of this.open) {
      end.abort();
      this.host.withdraw(card, PROMPT_CLOSED);
    }
  }

  private raise(card: string, requests: readonly string[]): void {
    const tasks = new Set(requests.map((request) => this.host.taskOf(request)));
    const taskId = tasks.size === 1 ? [...tasks][0] : undefined;
    const computer = this.host.homeName() ?? HOME.the;
    this.host.raise({
      id: card,
      title: SECRET_APPROVAL_CARD_WORDS.waitingTitle(computer),
      body: `<p>${escapeCardText(SECRET_APPROVAL_CARD_WORDS.waitingBody(computer))}</p>`,
      meta: (taskId && this.host.taskTitle(taskId)) || FIRSTMATE_CARD_META,
      ...(taskId ? { answeredBy: "crewmate" as const, taskId } : {}),
      actions: [],
      // The pressed card just left: without this another card takes its place while the prompt is open.
      holdsPlace: true,
    });
  }
}
