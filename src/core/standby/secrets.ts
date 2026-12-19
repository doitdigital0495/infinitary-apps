import { createHash, randomUUID } from "node:crypto";
import { STANDBY_LOCK_ORDER, type StandbyLock } from "@shared/standby";
import type { StandbyFiles } from "../secrets/carriedApprovers";
import type { SealedForCopies } from "../secrets/carriedLinks";
import type { SecretCustody } from "../secrets/custody";
import { readStandbyHalf, readStandbyLock } from "./lock";
import {
  isHalfKey,
  isLockKey,
  openKeyWith,
  readSealedHere,
  readSealedSecrets,
  readStandbyLocks,
  readTakenFile,
  type SealedSecrets,
  type StandbyLocks,
  sealedFileId,
  sealedFor,
  sealKeyTo,
  writeSealedHere,
  writeSealedSecrets,
  writeStandbyLocks,
  writeTakenFile,
} from "./sealedSecrets";
import { STANDBY_WORDS } from "./words";

/** The card a start from a copy or a move raises while its store keeps the values sealed. */
const WAITING_GROUP = "standby-waiting";

/** How often the home reads a computer's answer while the person there has not confirmed yet. */
const ASKING_POLL_MS = 2_000;

/** What the home's Secrets owner offers the copies: no value ever crosses here. */
export type StandbySecretsOwner = {
  /** What the values are now; undefined while Secrets are not open on this home. */
  sealedState: () => Promise<{ home: string; revisions: string[] } | undefined>;
  sealForStandbys: <T>(
    seal: (files: SealedForCopies, home: string) => T,
  ) => Promise<T | "unavailable">;
  /** Takes the copy's values; `replaceOwn` only on the captain's word over values of this computer's own. */
  adoptStandby: (files: StandbyFiles, replaceOwn?: boolean) => Promise<string>;
  /** One question on a card, each answer run here when the captain picks it. */
  offer: (
    group: string,
    title: string,
    body: string,
    actions: { label: string; run: () => Promise<void> }[],
  ) => void;
};

export type StandbySecretsOptions = {
  /** The home's data folder: the record the sealed file and the locks live in. */
  userData: string;
  secrets: StandbySecretsOwner | undefined;
  /** This computer's own lock, read when the first mate starts here from a copy. */
  ownLock: SecretCustody | undefined;
  /** Whether a computer's version can keep secrets with its copy. */
  speaks: (deviceId: string) => boolean;
  /**
   * Whether a computer in reach lists `standby-secrets-hybrid`; undefined
   * while it is out of reach or has not said, so a computer away keeps its
   * half (docs/devices.md, "The post-quantum half").
   */
  hybrid?: (deviceId: string) => boolean | undefined;
  ask: (deviceId: string, channel: string, args: unknown[]) => Promise<unknown>;
  /** The computers that keep a copy now. */
  listed: () => string[];
  /** Something a computer's line shows changed. */
  changed: () => void;
  log: (line: string) => void;
  now?: () => number;
  /** How often an unanswered confirmation is read; `ASKING_POLL_MS` unless a test says. */
  pollMs?: number;
};

export type StandbySecretsState = "none" | "asking" | "kept";

/**
 * The home's side of keeping the first mate's secrets with each copy
 * (docs/devices.md, "Secrets on a computer that keeps a copy"). Each computer
 * the captain names keeps them only once the person confirmed there: that
 * computer then hands its lock's public half, and the home seals a recovery
 * archive of the values under a fresh key and that key to every lock, in one
 * file of the record that the stream carries like any other change. A first
 * mate that starts from a copy opens it with its own lock and takes the
 * values as a restore would.
 */
export class StandbySecrets {
  private readonly asking = new Map<string, { request: string; timer?: NodeJS.Timeout }>();
  /** Computers asked for their half since they came into reach: asked again only on the next connection. */
  private readonly upgradeAsked = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  /**
   * Values another home sealed to this computer's lock that it did not take:
   * the record keeps them as they are, never sealed over. `retry` tries again
   * at the next change of Secrets here that the taking did not make itself,
   * when what stopped it - a locked store, a use under way - may be gone;
   * `run` holds for this run: Secrets of its own here, or an archive this
   * build cannot open.
   */
  private holding: "retry" | "run" | null = null;
  /** The card that says what to do while a locked or busy store keeps the values sealed is up. */
  private waiting = false;
  /** While the taking runs: the change it announces itself is no reason to try again. */
  private adopting = false;
  private readonly now: () => number;

  constructor(private readonly options: StandbySecretsOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Where one computer stands, for its line in Settings, Devices: kept only
   * while the sealed file holds a key for it, never on its lock alone.
   */
  state(deviceId: string): StandbySecretsState {
    if (this.asking.has(deviceId)) return "asking";
    return sealedFor(this.options.userData, deviceId) ? "kept" : "none";
  }

  /** Whether the secrets kept with copies can work here at all. */
  offered(): boolean {
    return this.options.secrets !== undefined;
  }

  /**
   * The captain's Keep secrets there: asks the computer to confirm the
   * person on it, then reads its answer until they did. Nothing is kept
   * there before that.
   */
  async keep(deviceId: string): Promise<StandbyLock["state"]> {
    if (!this.options.secrets || !this.options.speaks(deviceId)) return "unavailable";
    if (this.asking.has(deviceId)) return "asking";
    const request = randomUUID();
    let answer: StandbyLock;
    try {
      answer = await this.lockOrder(
        deviceId,
        request,
        true,
        this.options.hybrid?.(deviceId) === true,
      );
    } catch (error) {
      this.options.log(`asking ${deviceId} to keep secrets failed: ${messageOf(error)}`);
      return "unavailable";
    }
    if (answer.state === "kept") return this.kept(deviceId, answer);
    if (answer.state !== "asking") return answer.state;
    this.asking.set(deviceId, { request });
    this.options.changed();
    this.poll(deviceId, request);
    return "asking";
  }

  private poll(deviceId: string, request: string): void {
    const entry = this.asking.get(deviceId);
    if (!entry || entry.request !== request || this.disposed) return;
    entry.timer = setTimeout(() => {
      void this.lockOrder(deviceId, request, false, false).then(
        async (answer) => {
          if (this.asking.get(deviceId)?.request !== request) return;
          if (answer.state === "asking") return this.poll(deviceId, request);
          // Its line says kept only once the values are sealed to its lock.
          try {
            if (answer.state === "kept") await this.kept(deviceId, answer);
            else this.options.log(`${deviceId} kept no secrets: ${answer.state}`);
          } catch (error) {
            this.options.log(`keeping ${deviceId}'s lock failed: ${messageOf(error)}`);
          } finally {
            if (this.asking.get(deviceId)?.request === request) this.asking.delete(deviceId);
            this.options.changed();
          }
        },
        (error: unknown) => {
          // Out of reach a while: ask again once it answers.
          this.options.log(`reading ${deviceId}'s answer failed: ${messageOf(error)}`);
          this.poll(deviceId, request);
        },
      );
    }, this.options.pollMs ?? ASKING_POLL_MS);
    entry.timer.unref?.();
  }

  private async lockOrder(
    deviceId: string,
    request: string,
    ask: boolean,
    hybrid: boolean,
    upgrade?: string,
  ): Promise<StandbyLock> {
    const answer = (await this.options.ask(deviceId, STANDBY_LOCK_ORDER, [
      { request, ask, ...(hybrid ? { hybrid } : {}), ...(upgrade ? { upgrade } : {}) },
    ])) as StandbyLock;
    return answer;
  }

  /** An answer's ML-KEM half, kept only from a computer that lists the change now. */
  private halfOf(deviceId: string, answer: StandbyLock): { pq: string } | object {
    return answer.pq && isHalfKey(answer.pq) && this.options.hybrid?.(deviceId) === true
      ? { pq: answer.pq }
      : {};
  }

  private kept(deviceId: string, answer: StandbyLock): Promise<"kept" | "unavailable"> {
    const key = answer.key;
    if (!key || !isLockKey(key)) return Promise.resolve("unavailable");
    return this.inTurn(async () => {
      if (!this.options.listed().includes(deviceId)) return "unavailable";
      const locks = readStandbyLocks(this.options.userData);
      writeStandbyLocks(this.options.userData, {
        locks: [
          ...locks.locks.filter((each) => each.device !== deviceId),
          { device: deviceId, key, ...this.halfOf(deviceId, answer), at: this.now() },
        ],
      });
      await this.sealNow();
      this.options.changed();
      return "kept";
    });
  }

  /**
   * A computer that keeps no copy now keeps no secrets: its lock leaves the
   * list and the file is sealed again without it.
   */
  sweep(): Promise<void> {
    const listed = new Set(this.options.listed());
    for (const [deviceId, entry] of this.asking)
      if (!listed.has(deviceId)) {
        clearTimeout(entry.timer);
        this.asking.delete(deviceId);
      }
    const swept = this.inTurn(async () => {
      const locks = readStandbyLocks(this.options.userData);
      // A computer that no longer lists the change, as after a downgrade, is sealed X25519 again.
      const kept = locks.locks
        .filter((each) => listed.has(each.device))
        .map((lock) => {
          if (!lock.pq || this.options.hybrid?.(lock.device) !== false) return lock;
          const { pq: _dropped, ...each } = lock;
          return each;
        });
      if (JSON.stringify(kept) !== JSON.stringify(locks.locks))
        writeStandbyLocks(this.options.userData, { locks: kept });
      await this.sealNow();
      return kept;
    });
    return swept.then((locks) => this.askHalves(locks));
  }

  /**
   * Each lock without its ML-KEM half, of a computer in reach that lists the
   * change, is asked for it once per connection (docs/devices.md, "The
   * post-quantum half"). No confirmation is shown: the computer answers only
   * for the lock the person already confirmed there.
   */
  private async askHalves(locks: StandbyLocks["locks"]): Promise<void> {
    if (!this.options.secrets || this.disposed) return;
    for (const lock of locks) {
      const hybrid = this.options.hybrid?.(lock.device);
      if (hybrid === undefined) this.upgradeAsked.delete(lock.device);
      if (hybrid !== true || lock.pq || this.upgradeAsked.has(lock.device)) continue;
      this.upgradeAsked.add(lock.device);
      void this.lockOrder(lock.device, randomUUID(), false, true, lock.key).then(
        (answer) => this.upgraded(lock.device, lock.key, answer),
        (error: unknown) =>
          // i18n-exempt: a developer log line.
          this.options.log(`asking ${lock.device} for its lock's half failed: ${messageOf(error)}`),
      );
    }
  }

  private upgraded(deviceId: string, confirmed: string, answer: StandbyLock): Promise<void> {
    const half = this.halfOf(deviceId, answer);
    if (answer.state !== "kept" || answer.key !== confirmed || !("pq" in half)) {
      // i18n-exempt: a developer log line.
      this.options.log(`${deviceId} gave no half for its lock: ${answer.state}`);
      return Promise.resolve();
    }
    return this.inTurn(async () => {
      const locks = readStandbyLocks(this.options.userData);
      // Only the very lock that was asked about takes the half.
      if (!locks.locks.some((each) => each.device === deviceId && each.key === confirmed)) return;
      writeStandbyLocks(this.options.userData, {
        locks: locks.locks.map((each) =>
          each.device === deviceId && each.key === confirmed ? { ...each, ...half } : each,
        ),
      });
      await this.sealNow();
      this.options.changed();
    });
  }

  /** The values or the locks may have changed: seal again if they did. */
  seal(): Promise<void> {
    const ownChange = this.adopting;
    return this.inTurn(async () => {
      // A taking that a locked or busy store stopped is tried again first.
      if (this.holding === "retry" && !ownChange) await this.adoptNow();
      await this.sealNow();
    });
  }

  private async sealNow(): Promise<void> {
    const secrets = this.options.secrets;
    if (!secrets || this.disposed || this.holding !== null) return;
    const userData = this.options.userData;
    const locks = readStandbyLocks(userData).locks;
    if (locks.length === 0) {
      if (readSealedSecrets(userData)) writeSealedSecrets(userData, null);
      return;
    }
    const state = await secrets.sealedState();
    // Secrets not open here now: the copies keep what was sealed last.
    if (!state) return;
    const made = createHash("sha256")
      .update(
        JSON.stringify({
          home: state.home,
          revisions: state.revisions,
          locks: locks
            .map(({ device, key, pq }) => (pq ? `${device}:${key}:${pq}` : `${device}:${key}`))
            .sort(),
        }),
      )
      .digest("hex");
    const current = readSealedSecrets(userData);
    if (current?.made === made && current.source === state.home) {
      // A file sealed before the marker existed has none beside it, though it is this home's own.
      writeSealedHere(userData, current);
      return;
    }
    const at = this.now();
    const sealed = await secrets.sealForStandbys(
      (files, home): SealedSecrets => ({
        format: 1,
        source: home,
        made,
        at,
        archive: files.archive.toString("base64"),
        ...(files.links ? { links: files.links } : {}),
        keys: locks.map((lock) => sealKeyTo(lock, files.archive, files.key)),
      }),
    );
    if (sealed === "unavailable") {
      this.options.log("sealing secrets for the copies failed");
      return;
    }
    writeSealedSecrets(userData, sealed);
    writeSealedHere(userData, sealed);
  }

  /**
   * A first mate that starts from a copy: when the record carries values
   * another home sealed and this computer's own lock opens them, take them
   * as a restore would, then seal them again for the other copies.
   */
  adopt(): Promise<void> {
    return this.inTurn(() => this.adoptNow());
  }

  private async adoptNow(replaceOwn = false): Promise<void> {
    this.holding = null;
    if (this.disposed) return;
    const secrets = this.options.secrets;
    const custody = this.options.ownLock;
    const userData = this.options.userData;
    if (!secrets || !custody) return;
    const sealed = readSealedSecrets(userData);
    if (!sealed) return;
    const state = await secrets.sealedState();
    if (state?.home === sealed.source) {
      writeSealedHere(userData, sealed);
      return;
    }
    const held = await readStandbyLock(custody);
    // A hybrid entry opens only with the lock's ML-KEM half, read from its own item.
    const half =
      held &&
      held !== "unavailable" &&
      sealed.keys.some((each) => each.key === held.publicKey && each.kem)
        ? await readStandbyHalf(custody)
        : undefined;
    // Its own store locked or refusing: the lock may open them later.
    if (held === "unavailable" || half === "unavailable") {
      this.holding = "retry";
      // Its own file for the copies holds no key for it: nothing waits for it.
      if (readSealedHere(userData) !== sealedFileId(sealed)) this.sayWaiting();
      return;
    }
    if (!held) return;
    const key = openKeyWith(held, sealed, half);
    if (!key) return;
    const archive = Buffer.from(sealed.archive, "base64");
    let result: string;
    this.adopting = true;
    try {
      // A move's approving devices, which only the lock it was sealed for takes.
      const carried = sealed.approvers && { approvers: sealed.approvers, lock: held.publicKey };
      result = await secrets.adoptStandby(
        {
          archive,
          key,
          ...(sealed.links ? { links: sealed.links } : {}),
          ...(carried ? { carried } : {}),
        },
        replaceOwn,
      );
      this.options.log(`taking the copy's secrets: ${result}`);
    } catch (error) {
      result = `failed: ${messageOf(error)}`;
      this.options.log(`taking the copy's secrets ${result}`);
    } finally {
      this.adopting = false;
      archive.fill(0);
      key.fill(0);
    }
    // An unknown answer took them when the values are here now.
    if (result === "unknown" && ((await secrets.sealedState())?.revisions.length ?? 0) > 0)
      result = "restored";
    if (result === "restored") writeTakenFile(userData, sealed);
    // Values of its own that it took from this very file before it could seal again.
    else if (result === "kept-own" && readTakenFile(userData) === sealedFileId(sealed))
      result = "restored";
    // Not taken: the values stay sealed as they are, for a later try.
    if (result !== "restored") {
      this.holding = result === "kept-own" || result === "invalid" ? "run" : "retry";
      // Both sets stay until the captain chooses which this first mate uses.
      if (result === "kept-own") this.askWhich(sealed);
      if (this.holding === "retry") this.sayWaiting();
      return;
    }
    // The taking replaced the home of Secrets here, which took the card down.
    this.waiting = false;
    await this.becomeHome(held.publicKey);
  }

  /**
   * Values sealed to this computer's lock that its store was locked or busy
   * to take: one card says what to do here, and its Try again takes them
   * then. A later change of Secrets tries again too, and a taking that works
   * replaces the home of Secrets here, which takes every card it raised down.
   */
  private sayWaiting(): void {
    const secrets = this.options.secrets;
    if (!secrets || this.waiting) return;
    this.waiting = true;
    secrets.offer(WAITING_GROUP, STANDBY_WORDS.waitingTitle, STANDBY_WORDS.waitingBody, [
      {
        label: STANDBY_WORDS.waitingRetry,
        run: () => {
          this.waiting = false;
          return this.inTurn(() => this.adoptNow());
        },
      },
    ]);
  }

  /** This computer is the home now and keeps no copy of its own: its lock leaves the list, and the values are sealed for the others. */
  private async becomeHome(ownKey: string): Promise<void> {
    const userData = this.options.userData;
    const locks = readStandbyLocks(userData);
    const others = locks.locks.filter((each) => each.key !== ownKey);
    if (others.length !== locks.locks.length) writeStandbyLocks(userData, { locks: others });
    await this.sealNow();
  }

  /**
   * This computer kept Secrets of its own and started from a copy that holds
   * others, sealed by the earlier home: one card asks which to use. Until
   * the captain answers, both stay as they are.
   */
  private askWhich(sealed: SealedSecrets): void {
    const secrets = this.options.secrets;
    if (!secrets) return;
    const file = sealedFileId(sealed);
    // An answer counts only while the copy still holds the file it was asked about.
    const same = () => {
      const now = readSealedSecrets(this.options.userData);
      return now !== undefined && sealedFileId(now) === file;
    };
    secrets.offer("standby-which", STANDBY_WORDS.whichTitle, STANDBY_WORDS.whichBody, [
      {
        label: STANDBY_WORDS.whichCopy,
        run: () =>
          this.inTurn(async () => {
            if (same()) await this.adoptNow(true);
          }),
      },
      {
        label: STANDBY_WORDS.whichOwn,
        run: () =>
          this.inTurn(async () => {
            const custody = this.options.ownLock;
            const now = readSealedSecrets(this.options.userData);
            if (!custody || !now || sealedFileId(now) !== file) return;
            // Decided: a later start knows this file and never asks again.
            writeTakenFile(this.options.userData, now);
            const held = await readStandbyLock(custody);
            // A locked store finishes at the next change, through the taken file.
            this.holding = "retry";
            if (!held || held === "unavailable") return;
            this.holding = null;
            await this.becomeHome(held.publicKey);
          }),
      },
    ]);
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch((error: unknown) =>
      this.options.log(`secrets for the copies: ${messageOf(error)}`),
    );
    return next;
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.asking.values()) clearTimeout(entry.timer);
    this.asking.clear();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
