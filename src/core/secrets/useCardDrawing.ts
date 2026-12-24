import { secretName as nameOf } from "@shared/secretNames";
import {
  SECRET_APPROVAL_CARD_WORDS,
  SECRET_ROWS_WORDS,
  type SecretUseAnswer,
  secretProgramName,
  secretsNamedWords,
} from "@shared/secrets";
import { answersForRows } from "./answersForRows";
import { answersForUse } from "./answersForUse";
import {
  type SecretAsk,
  secretAllowsWhere,
  secretApprovalBody,
  secretApprovers,
  secretAskOf,
  secretRowsBody,
} from "./approvalCard";
import type { SecretPrompting, SecretPrompts } from "./prompts";
import type { ProtectedSecrets } from "./protected";
import { receiptView } from "./receiptView";
import type { UseRequesters } from "./requesters";
import type { SecretRequests } from "./requests";
import { savedIdentities, withUse } from "./settingsUseView";
import { cardGroupOf, type UseCards } from "./useCards";

type Owner = { protected: ProtectedSecrets; requests: SecretRequests };

export type UseCardDrawingHost = {
  options: { taskTitle?: (task: string) => string | undefined; changed: () => void };
  now: () => number;
  requesters: UseRequesters;
  useCards: UseCards;
  deciding: ReadonlyMap<string, Promise<void>>;
  prompts: SecretPrompts;
  say: (line: string) => void;
  offer: (
    group: string,
    title: string,
    body: string,
    actions: { label: string; run: () => Promise<void>; kind?: SecretUseAnswer }[],
    taskId?: string,
    card?: string,
  ) => void;
  settleCard: (
    owner: Owner,
    card: string,
    listed: readonly string[],
    message?: string,
  ) => Promise<void>;
};

/**
 * Where a waiting use's approval card goes and what it shows, for Settings'
 * controller (`SecretsSettings`), which keeps the passes, the running answers
 * and taking a card down once no row on it waits.
 */
export class SecretUseCardDrawing {
  constructor(private readonly host: UseCardDrawingHost) {}

  /** Who asks and what runs, for the card: from the use's checked facts, never the requester's words. */
  ask(
    owner: Owner,
    request: string,
  ): SecretAsk & { operation: string; operations?: readonly string[] } {
    const task = this.host.requesters.first(request);
    return secretAskOf(
      owner.protected,
      request,
      task ? (this.host.options.taskTitle?.(task) ?? null) : null,
    );
  }

  /**
   * A use's approval card (INF-1690's plan, piece 2; INF-7339's plan, piece 4):
   * the card of its own, the row it revises in place (`revises`), or a row on
   * the card of crew uses already waiting, which it joins (docs/secrets.md,
   * "Uses that wait together"). A use already up draws its card again.
   */
  async offerUse(owner: Owner, request: string, notice?: string, revises?: string): Promise<void> {
    if (!owner.requests.pending(request)) return;
    const shown = this.host.useCards.has(request);
    const joins = shown || revises ? undefined : this.joinable(owner, request);
    const card = this.host.useCards.shown(request, {
      ...(revises ? { revises } : {}),
      ...(joins ? { joins } : {}),
    });
    await this.drawCard(owner, card, notice, joins ? request : undefined);
    // The earlier ask ends once its row shows this one; its crewmate hears it cancelled.
    if (revises) await owner.requests.cancel(revises);
    // A phone reads which card is this use's once the card is up.
    this.host.options.changed();
  }

  /**
   * A crew use: a program run a task asked for, which may share a card with
   * other crew uses; a service's use and a use no task asked for keep their own.
   */
  private crewUse(owner: Owner, request: string): boolean {
    return (
      this.host.requesters.first(request) !== undefined &&
      owner.protected.describe(request) !== undefined
    );
  }

  /** The card a new crew use joins (`UseCards.joinable`), or undefined for a card of its own. */
  private joinable(owner: Owner, request: string): string | undefined {
    if (!this.crewUse(owner, request)) return undefined;
    return this.host.useCards.joinable(
      (one) => this.crewUse(owner, one) && owner.requests.pending(one) !== undefined,
      (card) => this.host.deciding.has(cardGroupOf(card)),
    );
  }

  /**
   * Draws a use card with the rows still waiting on it: one row draws the
   * one-use card, its title naming the secrets and the program, or who asks
   * for a service's use, with its answers in `answersForUse`; several draw the
   * rows card (`secretRowsBody`, `answersForRows`). `joined` marks the row that
   * joined in this drawing.
   */
  async drawCard(owner: Owner, card: string, notice?: string, joined?: string): Promise<void> {
    const group = cardGroupOf(card);
    const saved = await savedIdentities(owner);
    const where = await secretAllowsWhere(owner.protected);
    // Read after the waits: a use that ended during them already withdrew its
    // card, which a drawing with its row would raise again for good.
    const rows = this.host.useCards.on(card).filter((one) => owner.requests.pending(one));
    if (rows.length === 0) return;
    const say = (message: string) => {
      this.host.say(message);
    };
    const prompting: SecretPrompting = async (requests, confirm) =>
      this.host.prompts.ask(requests, confirm, await owner.protected.canConfirm());
    const tasks = new Set(rows.map((one) => this.host.requesters.first(one)));
    const taskId = tasks.size === 1 ? [...tasks][0] : undefined;
    if (rows.length > 1) {
      const drawn = rows.map((one) => ({
        use: receiptView(owner, { request: one, state: "waiting" }),
        ask: this.ask(owner, one),
        joined: one === joined,
      }));
      const identities = withUse(
        saved,
        drawn.flatMap(({ use }) => use.secrets),
      );
      // Each lasting button shows only when every row offers it.
      const offers = {
        where,
        forTask: rows.every((one) => owner.protected.describe(one)?.forTask !== undefined),
        always: drawn.every(({ ask, use }) => ask.run.kind === "program" && !use.shortReadEligible),
      };
      const actions = answersForRows({
        owner,
        rows,
        ask: (one) => this.ask(owner, one),
        now: this.host.now,
        say,
        settle: (message) => this.host.settleCard(owner, card, rows, message),
        prompting,
        offers,
      });
      this.host.offer(
        group,
        SECRET_ROWS_WORDS.title(rows.length),
        secretRowsBody(drawn, identities, notice, where, secretApprovers(owner.protected), {
          task: offers.forTask,
          always: offers.always,
        }),
        actions,
        taskId,
        card,
      );
      return;
    }
    const request = rows[0] as string;
    const pending = owner.requests.pending(request);
    if (!pending) return;
    const use = receiptView(owner, { request, state: "waiting" });
    const ask = this.ask(owner, request);
    const words = SECRET_APPROVAL_CARD_WORDS;
    const identities = withUse(saved, use.secrets);
    const names = use.secrets.map((secret) => nameOf(identities, secret.ref));
    const named = secretsNamedWords(names);
    // Allow for this task is offered only where the protected owner marked the
    // use as eligible: a task's ask, here or on a computer that runs a covered
    // run in place, under no saved rule.
    const forTask = owner.protected.describe(request)?.forTask !== undefined;
    const actions = answersForUse({
      owner,
      request,
      pending,
      refs: use.secrets.map((secret) => secret.ref),
      ask,
      now: this.host.now,
      say,
      reoffer: (message) => this.drawCard(owner, card, message),
      prompting,
      offers: { where, short: use.shortReadEligible, forTask },
    });
    this.host.offer(
      group,
      ask.run.kind === "program"
        ? words.titleProgram(names, secretProgramName(ask.run.program))
        : words.title(named, ask.task),
      secretApprovalBody(
        use,
        ask,
        identities,
        notice,
        forTask,
        where,
        secretApprovers(owner.protected),
      ),
      actions,
      this.host.requesters.first(request),
      card,
    );
  }

  /** The waiting use whose card a new ask of this task revises in place (`UseCards.revisable`). */
  revisable(owner: Owner, request: string, task: string): string | undefined {
    return this.host.useCards.revisable(request, task, {
      requester: (one) => this.host.requesters.first(one),
      waiting: (one) => owner.requests.status(one)?.state === "waiting",
      secrets: (one) =>
        (
          owner.protected.describe(one)?.secrets ??
          owner.protected.describeBrokered(one)?.secrets ??
          []
        ).map((secret) => secret.ref),
      // The program a run hands the secrets to, and a script's interpreter; a service by its operation.
      program: (one) => {
        const script = owner.protected.describe(one);
        if (script)
          return JSON.stringify([
            script.facts.executable.path,
            script.facts.interpreter?.path ?? null,
          ]);
        return owner.protected.describeBrokered(one)?.operation;
      },
    });
  }
}
