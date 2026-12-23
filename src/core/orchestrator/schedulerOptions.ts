/**
 * What the scheduler is handed and the outside it reaches through it, kept
 * apart from `Scheduler` so its file holds the rules' behavior;
 * `scheduler.ts` re-exports every shape here for its importers.
 */
import type { AutomationEventItem } from "@shared/automation";
import type { FmEvent } from "@shared/events";
import type { InboxRow } from "../storage/inboxStore";
import type { ScheduleRecord, ScheduleStore } from "../storage/scheduleStore";
import type { HeartbeatBeat } from "./heartbeat";
import type { TypedWake } from "./wakes";

/**
 * The durable inbox as the scheduler follows its deliveries
 * (docs/automation.md, "Deliveries"): it reads a waiting delivery's row,
 * rewrites it while it is unsent, and takes it back.
 */
export type SchedulerInbox = {
  get(id: number): Pick<InboxRow, "deliveredAt" | "attempts" | "failures" | "cuts"> | undefined;
  withdraw(ids: readonly number[]): number[];
  revise(id: number, body: TypedWake): boolean;
};

/** An event a rule listens for, as the integrations find it by id or name. */
export type ListenedEvent = {
  /** The integration's id, which the rule keeps. */
  integration: string;
  /** Which connection the id stands for now, which the rule keeps beside it. */
  connection: string;
  /** Its name as the person reads it. */
  name: string;
  event: string;
  label: string;
  /** How often to look, in ticks. */
  every: number;
  /** The turned-on rules on this event that look share `every`: n of them each look every `every` times n ticks. */
  shared?: boolean;
  /** A `required` one must be named, since the integration cannot look without it. */
  filters?: readonly { name: string; label: string; defaultValue?: string; required?: true }[];
  /** The integration says when something arrives, so a rule finds its place as soon as it listens. */
  atOnce?: boolean;
  /** The event happens once for a rule: a rule that delivered it completes and looks no more. */
  once?: true;
  /** The person paused the integration: it answers no look, and its rules wait without looking. */
  paused?: boolean;
  /** Why a filter's value could never match, refused when the rule is saved; undefined when it can. */
  checkFilter?: (filter: Record<string, string> | undefined) => string | undefined;
};

/** One look's answer: where to look from next and what arrived. */
export type EventLook = { cursor: string; items: AutomationEventItem[]; resynced?: boolean };

export type EventFinder = Pick<SchedulerEvents, "find">;

/** One reading of what is connected that finds and looks as the integrations do. */
export type EventReading = Pick<SchedulerEvents, "find" | "look">;

/**
 * The integrations as an event rule reaches them (docs/automation.md,
 * "Events"): find the event a rule names, and look at it from a cursor.
 */
export type SchedulerEvents = {
  find(integration: string, event: string): ListenedEvent | undefined;
  /**
   * One reading of what is connected that finds and looks as `find` and
   * `look` do, for a caller asking about many rules at once (the Automation
   * list, the tick); without it, each lookup and each look reads again.
   */
  snapshot?(): EventReading;
  /**
   * Look from a cursor, only while the id stands for `connection`; throws
   * when it cannot look now (paused, gone, replaced), and the rule waits.
   * `task` names the task a hold's rule hands what arrived to, which then
   * holds the outside words (docs/automation.md, "A rule that ends a hold");
   * absent, they reach the first mate.
   */
  look(
    integration: string,
    event: string,
    cursor: string | null,
    filter: Record<string, string> | undefined,
    connection: string,
    task?: string,
  ): Promise<EventLook>;
};

export type SchedulerOptions = {
  store: ScheduleStore;
  /**
   * Delivers the fired prompt to the Firstmate agent (the durable inbox),
   * stamped with its origin - always `scheduled` - which is what keeps a
   * scheduled turn from creating a durable note. Answers the id of the
   * inbox row it queued, which the run follows; any other answer is none.
   */
  notify: (wake: TypedWake, origin: "scheduled") => unknown;
  /** Absent, deliveries are recorded but neither folded, recalled nor followed. */
  inbox?: SchedulerInbox;
  broadcastEvent: (event: FmEvent) => void;
  /** The host's one clock (the ticker's); absent reads `Date.now()`. */
  now?: () => number;
  /**
   * A project a rule may be about, by id: its key and name while it is
   * live, undefined once it is gone or archived. Absent, any id is taken.
   */
  projectOf?: (id: string) => { key: string; name: string } | undefined;
  /** Absent, no event rule can be made, and none looks. */
  events?: SchedulerEvents;
  /**
   * The event screen (docs/automation.md, "The event screen"): a rule that
   * says what it waits for has each look's new events asked about, and
   * answers them with those plainly not it marked `screened`. Absent, or
   * for a rule that says nothing, every event reaches the first mate. The
   * signal ends its questions once the rule or the app stops the look.
   */
  screen?: (
    rule: { waitsFor: string; event: string },
    items: readonly AutomationEventItem[],
    signal: AbortSignal,
  ) => Promise<AutomationEventItem[]>;
  /**
   * Told the events of an event rule's delivery once a first mate turn
   * handled it, by the integration the rule listens to (the inbox's
   * receipts, docs/integrations.md "The inbox").
   */
  handled?: (integration: string, events: string[], at: number) => void;
  /**
   * Show a kept card again (docs/automation.md, "A rule that shows a card"):
   * a rule that names a card raises it when it runs, instead of waking the
   * first mate. Absent, such a run raises nothing.
   */
  raise?: (cardId: string) => void;
  /**
   * End a started task's hold (docs/automation.md, "A rule that ends a
   * hold"): a rule that names a task ends the hold whose gate names the
   * rule, with the events that arrived, instead of waking the first mate.
   * Absent, such a run ends nothing.
   */
  endHold?: (taskId: string, ruleId: string, events: string) => void;
  /** Told each rule taken away, with the task it is tied to and what it watched, so a part it alone could start is not left waiting unseen. */
  removed?: (rule: ScheduleRecord) => void;
  /**
   * Told each rule that is saved or turned on and ends enabled, so the
   * event screen can be offered for one with an Only if condition while it
   * is off (docs/automation.md, "Offering the screen"). Absent, nothing is
   * offered.
   */
  enabled?: (record: ScheduleRecord) => void;
  /**
   * The automation run a task's work came from, and when it was saved
   * (`TaskCapture.automationStart`, INF-2326): a turn that handled several
   * runs links each only to the tasks its own run led to in that turn
   * (docs/automation.md, "Deliveries"). Absent, no task has one.
   */
  startedBy?: (taskId: string) => { ruleId: string; run?: number; at: number } | undefined;
  /**
   * The beat due now for the rule the heartbeat wake brings
   * (docs/automation.md, "The heartbeat"), or undefined when none is.
   * Absent, that rule never runs.
   */
  heartbeat?: (now: number) => HeartbeatBeat | undefined;
  /** A repository by id, for the wake of a rule its project file declares. */
  repositoryOf?: (repoId: string) => { name: string } | undefined;
  /**
   * Whether a project file rule that came due may run now: its repository's
   * files were read since it came due (docs/project-files.md, "Reading the
   * files"). Asking starts that read when it is missing, and a false answer
   * leaves the rule due for a later tick. Absent, every such rule runs.
   */
  fileRuleReady?: (record: ScheduleRecord) => boolean;
};
