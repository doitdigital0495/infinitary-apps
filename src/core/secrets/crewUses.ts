import { rm } from "node:fs/promises";
import { join } from "node:path";
import { GRANT_HOME_COMPUTER } from "@shared/secrets";
import { secretAllowsWhere } from "./approvalCard";
import type { RemoteApprovals } from "./approvals";
import type { Authority, Evaluation, ProtectedAuthority, RunPlace } from "./authority";
import type { SourceOutput } from "./bringOutput";
import { canonical, sha256 } from "./custody";
import type { UseJournal } from "./journal";
import {
  type LinkedSecretHistory,
  type LinkedSecretSource,
  LinkedSecretUnavailable,
} from "./linkedSource";
import type { LinkEntry, SecretLinks } from "./links";
import type { ProtectedSecretsOptions, UseDescription } from "./protectedTypes";
import {
  elsewhereInCopy,
  elsewhereOperations,
  type PreparedRecipient,
  prepareRecipient,
} from "./recipient";
import {
  type ElsewhereUse,
  elsewhereInjection,
  type Injection,
  inputDigest,
  type Prepared,
  type UseAsker,
  type UseComputer,
  type UseState,
} from "./requests";
import type { TaskUse, TaskUseSecret, TaskUses } from "./taskUses";
import { preparedSecret, type SecretVault, type VaultEntry } from "./vault";

type Ready = {
  vault: SecretVault;
  links: SecretLinks;
  authority: ProtectedAuthority;
  journal: UseJournal;
  remote: RemoteApprovals;
};

type Ended = Exclude<UseState, "waiting" | "executing" | "completed">;

/**
 * The crew's program runs (docs/secrets.md), here or on a computer that runs
 * work: each one prepared and checked, the saved decision or task allowance
 * it meets, its journal lines and the launch behind every check. The
 * protected owner (`protected.ts`) keeps custody, the linked sources, the
 * task allowances, each secret's count of writes and each waiting use's
 * facts, which its approvals read, and hands them in.
 */
export class CrewUses {
  constructor(
    private readonly ready: Ready | undefined,
    private readonly options: ProtectedSecretsOptions,
    private readonly host: {
      stopped: () => boolean;
      current: () => Promise<boolean>;
      described: Map<string, UseDescription>;
      forTaskRecords: Map<string, TaskUseSecret[]>;
      secretWrites: ReadonlyMap<string, number>;
      taskUses: TaskUses;
      linkedSources: ReadonlyMap<string, LinkedSecretSource>;
      anyEntry: (ready: Ready, ref: string) => Promise<VaultEntry | LinkEntry | undefined>;
      canConfirm: () => Promise<boolean>;
      approvers: () => Authority["devices"];
    },
  ) {}

  async prepareProgram(
    input: Injection,
    request: string,
    capture?: { limitMs: number; authorized(): boolean; receive(output: SourceOutput): void },
    asker?: UseAsker,
  ): Promise<Prepared> {
    if (this.host.stopped()) return undefined;
    const ready = this.ready;
    if (!ready || !input.cwd || !(await this.host.current())) return undefined;
    const entries = await this.crewEntries(ready, input.env);
    if (!entries) return undefined;
    const runDir = join(this.options.dir, "runs", request);
    const base = this.options.environment();
    const place = asker ? this.options.workingCopy?.(asker.task) : undefined;
    const recipientFor = (inPlace: boolean) =>
      prepareRecipient(
        { argv: input.argv, cwd: input.cwd as string, env: input.env, ...(place ? { place } : {}) },
        runDir,
        base.PATH ?? "",
        capture,
        inPlace,
      ).catch(() => undefined);
    // A task holding an allowance for these secrets runs in place when the
    // allowance covers the program; otherwise the run is prepared again as an
    // exact run, from private copies.
    const holds =
      !capture &&
      !!asker &&
      this.host.taskUses.holds(
        asker.task,
        entries.map((entry) => entry.ref),
      );
    let recipient = await recipientFor(holds);
    let allowance: TaskUse | undefined;
    if (holds && recipient && !("refused" in recipient)) {
      allowance = this.allowanceFor(ready, asker, entries, recipient, undefined);
      if (!allowance) {
        await recipient.dispose().catch(() => undefined);
        recipient = await recipientFor(false);
      }
    }
    if (!recipient || "refused" in recipient) {
      await rm(runDir, { recursive: true, force: true });
      return undefined;
    }
    return this.offerUse(
      ready,
      request,
      input,
      entries,
      recipient,
      base,
      undefined,
      !!capture,
      asker,
      allowance,
    );
  }

  /** Where a crew run comes from for Always allowed: its task's project and the computer it runs on. */
  placeOf(asker: UseAsker | undefined, computer: string | undefined, inCopy: boolean): RunPlace {
    // A run outside the working copy the host recorded for the task asks, whatever its task's project.
    const project = asker && inCopy ? this.options.projectOf?.(asker.task) : undefined;
    return { ...(project ? { project } : {}), computer: computer ?? GRANT_HOME_COMPUTER };
  }

  /**
   * The task allowance that covers this run (docs/secrets.md, "Allow for this
   * task"): the asking task's, on the computer the program runs on (absent
   * for this one), for the program that runs and these exact secrets, and
   * only where no saved decision covers the run, so Never and Ask still win.
   */
  allowanceFor(
    ready: Ready,
    asker: UseAsker | undefined,
    entries: VaultEntry[],
    recipient: Pick<PreparedRecipient, "facts" | "operations" | "inCopy">,
    computer: string | undefined,
  ): TaskUse | undefined {
    if (!asker) return undefined;
    const saved = ready.authority.evaluate(
      entries.map((entry) => entry.ref),
      recipient.operations,
      this.placeOf(asker, computer, recipient.inCopy === true),
    );
    if (saved.effect !== "ask" || saved.matched.length > 0) return undefined;
    const program = recipient.facts.interpreter ?? recipient.facts.executable;
    return this.host.taskUses.find(
      asker.task,
      computer,
      { path: program.path, sha256: program.sha256 },
      entries.map(({ ref, version, revision }) => ({ ref, version, revision })),
    );
  }

  /**
   * A use whose program runs on a computer that runs work (docs/secrets.md,
   * "On a computer that runs work"). That computer's recipient bound the
   * facts; this owner checks the secrets, meets the saved decisions on the
   * run's keys there (`elsewhereOperations`), journals the use, raises the
   * same approval, and after its last authorization check hands the values
   * to that computer once, which checks its bound facts again right before
   * the program starts. A run the asking task's allowance covers there runs
   * with no card, bound again in place (docs/secrets.md, "Allow for this
   * task"); only a computer that does so (`inPlace`) is offered or covered.
   */
  async prepareElsewhere(
    use: ElsewhereUse,
    request: string,
    _expires: number,
    asker?: UseAsker,
  ): Promise<Prepared> {
    if (this.host.stopped()) return undefined;
    const ready = this.ready;
    const input = elsewhereInjection(use);
    if (!ready || !input || !(await this.host.current())) return undefined;
    const entries = await this.crewEntries(ready, input.env);
    if (!entries) return undefined;
    const facts = structuredClone(use.facts);
    const place = asker ? this.options.placedCopy?.(asker.task, use.computer.id) : undefined;
    const recipient: PreparedRecipient = {
      facts,
      ...elsewhereOperations(use.computer.id, facts, place),
      inCopy: elsewhereInCopy(facts, place),
      // That computer checks its bound files again right before the start.
      check: async () => true,
      launch: async (values, _base, authorized, launched) =>
        authorized() ? use.hand(request, values, authorized, launched) : "changed",
      dispose: async () => {},
    };
    const allowance =
      asker && use.computer.inPlace
        ? this.allowanceFor(ready, asker, entries, recipient, use.computer.id)
        : undefined;
    return this.offerUse(
      ready,
      request,
      { ...input, asked: use.asked },
      entries,
      recipient,
      {},
      use.computer,
      false,
      asker,
      allowance,
    );
  }

  /**
   * A bring's kept keys for a program on a computer that runs work
   * (docs/secrets.md, "A tool on a computer that runs work"): the run that
   * computer bound, as one-time a use as a bring here (`prepareBringProgram`),
   * so a saved Allow never skips the confirmation, and its keys go there once
   * through `use.hand`. No allowance or project key: a bring here has neither.
   */
  async prepareBringElsewhere(use: ElsewhereUse, request: string): Promise<Prepared> {
    if (this.host.stopped()) return undefined;
    const ready = this.ready;
    const input = elsewhereInjection(use);
    // A bring reads only what the program prints: no file argument is bound.
    if (!ready || !input || use.facts.inputs.length > 0 || !(await this.host.current()))
      return undefined;
    const entries = await this.crewEntries(ready, input.env);
    if (!entries) return undefined;
    const facts = structuredClone(use.facts);
    const recipient: PreparedRecipient = {
      facts,
      ...elsewhereOperations(use.computer.id, facts, undefined),
      inCopy: false,
      // That computer checks its bound files again right before the start.
      check: async () => true,
      launch: async (values, _base, authorized, launched) =>
        authorized() ? use.hand(request, values, authorized, launched) : "changed",
      dispose: async () => {},
    };
    return this.offerUse(ready, request, input, entries, recipient, {}, use.computer, true);
  }

  /** Every secret a crew request names, each one the crew may use; nothing when any is not. */
  async crewEntries(
    ready: Ready,
    env: Record<string, string>,
  ): Promise<(VaultEntry | LinkEntry)[] | undefined> {
    const entries: (VaultEntry | LinkEntry)[] = [];
    for (const ref of [...new Set(Object.values(env))].sort()) {
      const entry = await this.host.anyEntry(ready, ref);
      // Unknown and hidden references answer the same: unavailable, naming nothing.
      if (!entry?.discoverable) return undefined;
      entries.push(entry);
    }
    return entries;
  }

  /**
   * The checked crew use, here or on a computer that runs work: its saved
   * decision, digest and journal lines, and the launch behind every check.
   */
  private async offerUse(
    ready: Ready,
    request: string,
    input: Injection & Pick<ElsewhereUse, "asked">,
    entries: VaultEntry[],
    recipient: PreparedRecipient,
    base: NodeJS.ProcessEnv,
    computer?: UseComputer,
    freshOnly = false,
    asker?: UseAsker,
    allowance?: TaskUse,
  ): Promise<Prepared> {
    const refs = entries.map((entry) => entry.ref);
    const authority = ready.authority.authority;
    const place = this.placeOf(asker, computer?.id, recipient.inCopy === true);
    const saved = ready.authority.evaluate(refs, recipient.operations, place);
    // Only a run that no saved decision covers can be allowed for its task:
    // here, or on a computer that binds a covered run again in place. One
    // without that change keeps today's card, since it would run the next
    // run from private copies, where the files beside a script are missing.
    const forTask =
      asker &&
      (!computer || computer.inPlace) &&
      !freshOnly &&
      saved.effect === "ask" &&
      saved.matched.length === 0
        ? asker.task
        : undefined;
    const covered = forTask && allowance?.task === forTask ? allowance : undefined;
    const evaluation: Evaluation =
      freshOnly && saved.effect === "allow"
        ? { effect: "ask", matched: [] }
        : covered
          ? { effect: "allow", matched: [] }
          : saved;
    // Only the captain's card could allow it, and no allow can be carried out here.
    if (evaluation.effect === "ask" && (await secretAllowsWhere(this.host)) === "nowhere")
      return recipient.dispose().then(() => ({ refused: "confirmation" }));
    const versions = entries.map(({ ref, version, revision }) => ({ ref, version, revision }));
    const requestedLinked: LinkedSecretHistory[] = [];
    for (const entry of entries) {
      if (!("linked" in entry)) continue;
      const opened = await ready.links.open(entry.ref);
      if (
        !opened ||
        opened.entry.version !== entry.version ||
        opened.entry.revision !== entry.revision
      ) {
        await recipient.dispose();
        return undefined;
      }
      requestedLinked.push({
        ref: entry.ref,
        source: opened.target.source,
        vaultId: opened.target.vaultId,
        vaultName: opened.target.vaultName,
        itemId: opened.target.itemId,
        itemName: opened.target.itemName,
        fieldId: opened.target.fieldId,
        fieldName: opened.target.fieldName,
      });
    }
    const digest = sha256(
      canonical({
        home: authority.home,
        request,
        operation: recipient.operation,
        facts: recipient.facts,
        secrets: versions,
        authority: authority.revision,
        ...(freshOnly ? { delivery: "bring" } : {}),
      }),
    );
    try {
      await ready.journal.append({
        kind: "requested",
        request,
        intent: input.asked?.intent ?? input.id,
        inputDigest: input.asked?.inputDigest ?? inputDigest(input),
        digest,
        secrets: refs,
        program: recipient.facts.executable.path,
        reason: input.reason,
        rule: evaluation.effect,
        ...(computer ? { computer: computer.label } : {}),
        ...(covered ? { forTask: true as const } : {}),
        ...(saved.grant && !freshOnly ? { grant: saved.grant } : {}),
        ...(requestedLinked.length ? { linked: requestedLinked } : {}),
      });
      if (evaluation.effect === "allow" && !covered)
        await ready.journal.append({ kind: "approved", request, method: "rule" });
    } catch {
      // A use the journal cannot hold is never offered.
      await recipient.dispose();
      return undefined;
    }
    this.host.described.set(request, {
      request,
      operation: recipient.operation,
      operations: [...recipient.operations],
      facts: recipient.facts,
      ...(computer ? { computer: { id: computer.id, label: computer.label } } : {}),
      secrets: entries.map(preparedSecret),
      reason: input.reason,
      evaluation,
      ...(forTask && !covered ? { forTask } : {}),
      ...(covered ? { allowance: covered.id } : {}),
    });

    if (forTask && !covered) this.host.forTaskRecords.set(request, versions);

    let recorded = false;
    const end = async (state: Ended) => {
      if (recorded) return;
      recorded = true;
      await ready.journal.append({ kind: "ended", request, state }).catch(() => {});
    };
    // A waiting use is bound to its own facts only (INF-7339's plan, piece 4,
    // the captain's answer): its secrets' records, checked in `current`, and
    // the saved decisions that meet this run, evaluated again here, so another
    // secret's write or a rule for another run leaves it waiting. A restore or
    // start-over retires this owner. A run under a task allowance stops if that
    // allowance ended before it started.
    const decided = canonical(saved);
    const writes = () => refs.map((ref) => this.host.secretWrites.get(ref) ?? 0).join();
    const written = writes();
    const authorized = () =>
      !this.host.stopped() &&
      this.ready === ready &&
      writes() === written &&
      canonical(ready.authority.evaluate(refs, recipient.operations, place)) === decided &&
      (!covered || this.host.taskUses.has(covered.id));
    const current = async (): Promise<boolean> => {
      if (!(await this.host.current()) || !authorized()) return false;
      for (const { ref, version, revision } of versions) {
        const entry = await this.host.anyEntry(ready, ref);
        if (
          !authorized() ||
          !entry?.discoverable ||
          entry.version !== version ||
          entry.revision !== revision
        )
          return false;
      }
      return (await recipient.check()) && authorized();
    };

    return {
      digest,
      rule: evaluation.effect,
      current,
      execute: async (began) => {
        try {
          await ready.journal.append({ kind: "consumed", request });
        } catch {
          // Consumption could not be made durable: nothing starts.
          await end("unavailable");
          return { state: "unavailable" };
        }
        const values: Record<string, Buffer> = {};
        const completedLinked: LinkedSecretHistory[] = [];
        try {
          for (const [name, ref] of Object.entries(input.env)) {
            const bound = versions.find((one) => one.ref === ref);
            const opened = await ready.vault.open(ref);
            if (opened) {
              if (
                !bound ||
                opened.entry.version !== bound.version ||
                opened.entry.revision !== bound.revision
              ) {
                opened.value.fill(0);
                await end("invalidated");
                return { state: "invalidated" };
              }
              values[name] = opened.value;
              continue;
            }
            const openedLink = await ready.links.open(ref);
            if (
              !openedLink ||
              !bound ||
              openedLink.entry.version !== bound.version ||
              openedLink.entry.revision !== bound.revision
            ) {
              await end("invalidated");
              return { state: "invalidated" };
            }
            const source = this.host.linkedSources.get(openedLink.target.source);
            if (!source) {
              await end("unavailable");
              return { state: "unavailable" };
            }
            let promptWait: LinkedSecretUnavailable | undefined;
            const live = await source.read(openedLink.target).catch((failure: unknown) => {
              if (failure instanceof LinkedSecretUnavailable) promptWait = failure;
              return undefined;
            });
            if (!live || live.value.length === 0) {
              live?.value.fill(0);
              await end("unavailable");
              return promptWait
                ? { state: "unavailable", reason: promptWait.reason, where: promptWait.where }
                : { state: "unavailable" };
            }
            values[name] = live.value;
            const stillLink = await ready.links.entry(ref);
            if (
              !stillLink ||
              !stillLink.discoverable ||
              stillLink.version !== bound.version ||
              stillLink.revision !== bound.revision
            ) {
              await end("invalidated");
              return { state: "invalidated" };
            }
            completedLinked.push({
              ref,
              source: openedLink.target.source,
              vaultId: openedLink.target.vaultId,
              vaultName: live.vaultName ?? openedLink.target.vaultName,
              itemId: openedLink.target.itemId,
              itemName: live.itemName ?? openedLink.target.itemName,
              fieldId: openedLink.target.fieldId,
              fieldName: openedLink.target.fieldName,
              ...(live.itemUpdatedAt !== undefined ? { itemUpdatedAt: live.itemUpdatedAt } : {}),
            });
          }
          if (!(await current())) {
            await end("invalidated");
            return { state: "invalidated" };
          }
          const launched = await recipient
            .launch(values, base, authorized, began)
            .catch(() => "failed" as const);
          if (launched === "changed") {
            await end("invalidated");
            return { state: "invalidated" };
          }
          if (launched === "undeliverable") {
            await end("unavailable");
            return { state: "unavailable" };
          }
          if (launched === "failed" || "signal" in launched) {
            await end("unknown");
            return { state: "unknown" };
          }
          recorded = true;
          await ready.journal
            .append({
              kind: "completed",
              request,
              exitCode: launched.exitCode,
              ...(completedLinked.length ? { linked: completedLinked } : {}),
            })
            .catch(() => {
              // The effect happened; the next open reads this use as unknown, which is honest.
            });
          return { exitCode: launched.exitCode };
        } finally {
          for (const value of Object.values(values)) value.fill(0);
        }
      },
      dispose: async (ended) => {
        this.host.described.delete(request);
        this.host.forTaskRecords.delete(request);
        ready.remote.forget(request);
        try {
          await recipient.dispose();
        } catch (failure) {
          await end("unknown");
          throw failure;
        }
        if (ended !== "waiting" && ended !== "executing" && ended !== "completed") await end(ended);
      },
    };
  }
}
