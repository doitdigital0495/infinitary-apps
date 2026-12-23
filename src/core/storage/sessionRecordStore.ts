import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { appendFile, open } from "node:fs/promises";
import { join } from "node:path";
import { linesHolding } from "./lineScan";
import { sidecarPathOf } from "./sessionReader";

/**
 * A Claude-served rolling session's durable record (W1 S6): the app's own
 * copy of the client's transcript, one JSONL file per session in the spec's
 * record dir - the seat's `userData/firstmate/claude/`, a crewmate's
 * `crewmates/<task>/sessions/` - and beside each one a sidecar
 * `<sessionId>.served.jsonl` carrying what the transcript cannot: the
 * contract that served the session, when its spec stamps one, and where
 * each prompt landed.
 *
 * Why a copy at all: Claude's client keeps its own transcript under its
 * config dir and sweeps it after `cleanupPeriodDays` (30 by default), and
 * every session runs with `settingSources: []`, so no person's longer
 * setting is ever read. "Sessions are durable and nothing prunes them"
 * (AGENTS.md) therefore needs a copy the app owns. The session copies the
 * client's file here at every boundary (`mirror`): the copy is the client's
 * file, byte for byte, so it grows only by what the client appended since.
 * (The SDK's own session store is not used: resuming from it makes the SDK
 * read the person's Claude credential and copy it into a temporary config
 * dir, and the app never reads a provider token - docs/claude-client.md.)
 *
 * One writer: this class is the only code that writes these files, and
 * nothing here deletes.
 */

export type SessionRecordEntry = { type: string; uuid?: string; [key: string]: unknown };

/**
 * One served message, by the id the client acknowledged it under: its
 * transcript records a prompt as its own entry under that uuid, and a steer
 * folded into a running turn as an attachment naming it as `source_uuid`.
 */
export type SessionServedMessage = { textSha256: string; uuid: string };

export type SessionSidecarRecord =
  | {
      kind: "contract";
      at: number;
      version: string;
      prompt_sha: string;
      instructions_sha?: string;
      tools_sha: string;
      /** Each tool's own sha, when the role's stamp names them (`ContractStamp.tools`). */
      tool_shas?: Record<string, string>;
    }
  | {
      kind: "served";
      /** Digests of the explicit personal instruction file and SKILL.md index. */
      personalResources?: { instructions: string | null; skills: string };
      at: number;
      /** The prompt, when the client took it in. */
      prompt: SessionServedMessage | null;
      steers: SessionServedMessage[];
    };

export type SessionMirrorOutcome =
  /** The copy now holds the client's file up to this many bytes. */
  | { kind: "copied"; bytes: number }
  /** The client has no file for the session (yet, or any more); the copy is untouched. */
  | { kind: "no-source" }
  /** The client's file no longer extends the copy; the copy is left as it was. */
  | { kind: "diverged" };

/** A session id is a file name here, so only the client's own id shape is accepted. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** How much of the copy's tail a mirror pass compares before it extends it. */
const PREFIX_CHECK_BYTES = 4096;

/**
 * A copy's lines, parsed once and extended as the copy grows: a rolling
 * session is never re-read or re-parsed whole at a turn's end. What is kept
 * of each line is an `IndexedEntry`, never its words.
 */
type ParsedCopy = {
  entries: IndexedEntry[];
  byUuid: Map<string, IndexedEntry>;
  /** Bytes of the copy read so far. */
  offset: number;
  /** The bytes after the last newline read: a line the client was still writing. */
  partial: Buffer;
  /** The file read, by its inode: a copy written again whole (`SavedOutsideData`) is read from its start. */
  ino: number;
};

/**
 * What a held copy keeps of a line: the ids the seat's turn close follows, and
 * where the line stands in the file. A long conversation's lines held whole
 * took more heap than the file takes on disk, for as long as its session was
 * open (INA-484). Serializing one reads its line back, so the prefix
 * fingerprint hashes the same bytes a whole entry gives.
 */
class IndexedEntry implements SessionRecordEntry {
  [key: string]: unknown;
  readonly type: string;
  readonly uuid?: string;
  readonly parentUuid?: string;
  readonly attachment?: { source_uuid: string };
  readonly #path: string;
  readonly #start: number;
  readonly #length: number;

  constructor(entry: SessionRecordEntry, path: string, start: number, length: number) {
    this.type = entry.type;
    if (typeof entry.uuid === "string") this.uuid = entry.uuid;
    if (typeof entry.parentUuid === "string") this.parentUuid = entry.parentUuid;
    const source = (entry.attachment as { source_uuid?: unknown } | null | undefined)?.source_uuid;
    if (typeof source === "string") this.attachment = { source_uuid: source };
    this.#path = path;
    this.#start = start;
    this.#length = length;
  }

  toJSON(): SessionRecordEntry {
    const fd = openSync(this.#path, "r");
    try {
      const [entry] = parseLines(readAt(fd, this.#start, this.#length).toString("utf8"));
      if (!entry || entry.uuid !== this.uuid) {
        throw new Error("The transcript copy no longer holds a line where it was read.");
      }
      return entry;
    } finally {
      closeSync(fd);
    }
  }
}

export type SessionRecordIndex = {
  entries: readonly SessionRecordEntry[];
  byUuid: ReadonlyMap<string, SessionRecordEntry>;
};

export class SessionRecordStore {
  /** Each sidecar's pending append, so stamps land in call order. */
  private readonly tails = new Map<string, Promise<void>>();
  private readonly parsed = new Map<string, ParsedCopy>();
  /** Each copy's read in progress (`catchUp`), so two never parse the same lines. */
  private readonly reading = new Map<string, Promise<void>>();

  constructor(private readonly dir: string) {}

  transcriptPath(sessionId: string): string {
    return join(this.dir, `${checked(sessionId)}.jsonl`);
  }

  sidecarPath(sessionId: string): string {
    return sidecarPathOf(this.transcriptPath(sessionId));
  }

  has(sessionId: string): boolean {
    const path = this.transcriptPath(sessionId);
    return existsSync(path) && statSync(path).size > 0;
  }

  /**
   * Bring the copy up to the client's file: append whatever the client
   * wrote since the last pass. The copy must be a prefix of the client's
   * file - the client only ever appends - so a file that no longer extends
   * it (rewritten, or a different session under the same id) is never
   * spliced in; the pass reports it and leaves the copy alone.
   */
  mirror(sessionId: string, source: string | null): SessionMirrorOutcome {
    if (!source || !existsSync(source)) return { kind: "no-source" };
    const target = this.transcriptPath(sessionId);
    const copied = existsSync(target) ? statSync(target).size : 0;
    const available = statSync(source).size;
    if (available < copied) return { kind: "diverged" };
    const fd = openSync(source, "r");
    try {
      if (copied > 0) {
        const span = Math.min(copied, PREFIX_CHECK_BYTES);
        if (!readAt(fd, copied - span, span).equals(readTail(target, copied, span))) {
          return { kind: "diverged" };
        }
      }
      if (available === copied) return { kind: "copied", bytes: copied };
      const fresh = Buffer.alloc(available - copied);
      readSync(fd, fresh, 0, fresh.length, copied);
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(target, fresh);
      return { kind: "copied", bytes: available };
    } finally {
      closeSync(fd);
    }
  }

  /** Every complete line of the copy, parsed whole and kept by nobody here. */
  entries(sessionId: string): readonly SessionRecordEntry[] {
    const path = this.transcriptPath(sessionId);
    if (!existsSync(path)) return [];
    const bytes = readFileSync(path);
    return parseLines(bytes.toString("utf8", 0, bytes.lastIndexOf(0x0a) + 1));
  }

  /**
   * The copy's lines and their index by uuid, as `IndexedEntry` keeps them,
   * reading only what the copy gained since the last call. A complete line is
   * parsed once; a line the client was still writing waits for its end.
   */
  index(sessionId: string): SessionRecordIndex {
    const path = this.transcriptPath(sessionId);
    const { copy, size } = this.parsedCopy(path);
    if (size > copy.offset) {
      const fd = openSync(path, "r");
      let fresh: Buffer;
      try {
        fresh = readAt(fd, copy.offset, size - copy.offset);
      } finally {
        closeSync(fd);
      }
      const bytes = Buffer.concat([copy.partial, fresh]);
      const start = copy.offset - copy.partial.length;
      copy.offset += fresh.length;
      let from = 0;
      for (let end = bytes.indexOf(0x0a); end >= 0; end = bytes.indexOf(0x0a, from)) {
        take(copy, path, bytes.subarray(from, end), start + from);
        from = end + 1;
      }
      // A copy of the unfinished line, never a view: a view keeps the whole
      // read alive for as long as the copy is held (INF-2392).
      copy.partial = Buffer.from(bytes.subarray(from));
    }
    return copy;
  }

  /**
   * The copy's first entry that holds `text` as a whole string and that
   * `wanted` accepts, found without parsing the other lines or keeping any:
   * for a session whose entries nothing else reads. An index parses every line
   * and keeps each one's ids for as long as its session is open.
   */
  find(
    sessionId: string,
    text: string,
    wanted: (entry: SessionRecordEntry) => boolean,
  ): SessionRecordEntry | undefined {
    for (const line of linesHolding(this.transcriptPath(sessionId), JSON.stringify(text))) {
      const entry = parseLines(line).find(wanted);
      if (entry) return entry;
    }
    return undefined;
  }

  /**
   * Let go of the session's index: its session ended, or a renewal moved it
   * to a new id. The copy on disk stays; a later `index` reads it again from
   * its start. Without this, the index of every session the app ever read
   * stayed in memory for as long as the app ran (INF-2392).
   */
  release(sessionId: string): void {
    this.parsed.delete(this.transcriptPath(sessionId));
  }

  /** Each copy's index entries as held now, reading nothing; for the memory reading. */
  heldEntries(): (readonly SessionRecordEntry[])[] {
    return [...this.parsed.values()].map((copy) => copy.entries);
  }

  holdsParsed(sessionId: string): boolean {
    return this.parsed.has(this.transcriptPath(sessionId));
  }

  /**
   * Read what the copy gained since the last read without holding the main
   * thread (INF-2408): the bytes are read off it, and their lines are parsed
   * one per turn of the event loop. Each line parsed moves the copy on by
   * itself, so an `index` in between carries on from where the read stands.
   * One read runs per copy at a time; a second waits for it and reads what
   * came after. It settles once the copy holds every complete line the file
   * had; a line the client was still writing waits for its end, as in `index`.
   * A copy let go of while it reads (`release`) stays let go of.
   */
  async catchUp(sessionId: string): Promise<void> {
    const path = this.transcriptPath(sessionId);
    let held = this.parsed.get(path);
    for (;;) {
      const running = this.reading.get(path);
      if (running) {
        await running;
        continue;
      }
      if (held && !this.parsed.has(path)) return;
      const { copy, size } = this.parsedCopy(path);
      held = copy;
      const offset = copy.offset;
      if (size <= offset) return;
      const read = this.readLines(path, copy, size).finally(() => {
        if (this.reading.get(path) === read) this.reading.delete(path);
      });
      this.reading.set(path, read);
      await read;
      // A file that gave no more than it had read before has nothing left to read.
      if (this.parsed.get(path) === copy && copy.offset === offset) return;
    }
  }

  private async readLines(path: string, copy: ParsedCopy, size: number): Promise<void> {
    const start = copy.offset;
    const carried = copy.partial;
    const fresh = await readRange(path, start, size - start);
    const bytes = Buffer.concat([carried, fresh]);
    // The read stops wherever anything else read further or started the copy over.
    const ours = (at: number) => this.parsed.get(path) === copy && copy.offset === at;
    let from = 0;
    let at = start;
    for (let end = bytes.indexOf(0x0a); end >= 0; end = bytes.indexOf(0x0a, from)) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!ours(at)) return;
      take(copy, path, bytes.subarray(from, end), start - carried.length + from);
      at = start + end + 1 - carried.length;
      copy.offset = at;
      copy.partial = Buffer.alloc(0);
      from = end + 1;
    }
    if (!ours(at)) return;
    copy.offset = start + fresh.length;
    // A copy of the unfinished line, never a view of the whole read (INF-2392).
    copy.partial = Buffer.from(bytes.subarray(from));
  }

  /** A copy's parsed state, started over when the file was written again whole. */
  private parsedCopy(path: string): { copy: ParsedCopy; size: number } {
    const facts = existsSync(path) ? statSync(path) : undefined;
    const size = facts?.size ?? 0;
    const ino = facts?.ino ?? 0;
    let copy = this.parsed.get(path);
    if (!copy || (copy.offset > 0 && copy.ino !== ino)) {
      copy = { entries: [], byUuid: new Map(), offset: 0, partial: Buffer.alloc(0), ino };
      this.parsed.set(path, copy);
    }
    copy.ino = ino;
    return { copy, size };
  }

  stamp(sessionId: string, record: SessionSidecarRecord): Promise<void> {
    const path = this.sidecarPath(sessionId);
    const previous = this.tails.get(path) ?? Promise.resolve();
    const next = previous.then(async () => {
      mkdirSync(this.dir, { recursive: true });
      await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
    });
    // A failed write fails its own caller; the next one still runs.
    this.tails.set(
      path,
      next.catch(() => {}),
    );
    return next;
  }

  sidecar(sessionId: string): SessionSidecarRecord[] {
    const path = this.sidecarPath(sessionId);
    return existsSync(path) ? (readEntries(path) as unknown as SessionSidecarRecord[]) : [];
  }

  async flushed(): Promise<void> {
    await Promise.all([...this.tails.values()]);
  }
}

/**
 * One store per record dir, so every session's stamps on it land in order, with
 * every store it made, for the memory reading.
 */
export function sessionRecordStores() {
  const stores = new Map<string, SessionRecordStore>();
  return {
    of(dir: string): SessionRecordStore {
      let store = stores.get(dir);
      if (!store) {
        store = new SessionRecordStore(dir);
        stores.set(dir, store);
      }
      return store;
    },
    all: (): ReadonlyMap<string, SessionRecordStore> => stores,
  };
}

function checked(sessionId: string): string {
  if (!SESSION_ID.test(sessionId)) throw new Error(`Not a session id: ${sessionId}`);
  return sessionId;
}

function readAt(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, read);
}

/** `length` bytes of a file from `position`, read off the main thread. */
async function readRange(path: string, position: number, length: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

function readTail(path: string, size: number, span: number): Buffer {
  const fd = openSync(path, "r");
  try {
    return readAt(fd, size - span, span);
  } finally {
    closeSync(fd);
  }
}

/** Notes a complete line, which starts at byte `start` of the file, in the copy that reads it. */
function take(copy: ParsedCopy, path: string, line: Buffer, start: number): void {
  for (const entry of parseLines(line.toString("utf8"))) {
    const indexed = new IndexedEntry(entry, path, start, line.length);
    copy.entries.push(indexed);
    if (indexed.uuid !== undefined) copy.byUuid.set(indexed.uuid, indexed);
  }
}

/** Every complete JSON line of a file; a torn line (a crash mid-append) is skipped. */
function readEntries(path: string): SessionRecordEntry[] {
  return parseLines(readFileSync(path, "utf8"));
}

function parseLines(text: string): SessionRecordEntry[] {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const parsed = JSON.parse(line) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? [parsed as SessionRecordEntry]
        : [];
    } catch {
      return [];
    }
  });
}
