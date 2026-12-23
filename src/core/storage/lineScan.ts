import { closeSync, openSync, readSync } from "node:fs";

const PIECE_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * Each line of a JSON-lines file that holds `text`, oldest first; a missing
 * file has none. The file is read a piece at a time and only a line that holds
 * `text` becomes a string, so asking for one line of a large file keeps
 * nothing of the rest. The last line counts without its newline too: a stop
 * can cut that alone, and `AppendLog.read` takes such a line as whole.
 */
export function* linesHolding(file: string, text: string): Generator<string> {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const wanted = Buffer.from(text);
    const piece = Buffer.allocUnsafe(PIECE_BYTES);
    let unfinished = Buffer.alloc(0);
    for (;;) {
      const read = readSync(fd, piece, 0, piece.length, null);
      const bytes = Buffer.concat([unfinished, piece.subarray(0, read)]);
      const whole = read === 0 ? bytes : bytes.subarray(0, bytes.lastIndexOf(NEWLINE) + 1);
      let at = whole.indexOf(wanted);
      while (at >= 0) {
        const newline = whole.indexOf(NEWLINE, at);
        const end = newline < 0 ? whole.length : newline;
        yield whole.toString("utf8", whole.lastIndexOf(NEWLINE, at) + 1, end);
        at = whole.indexOf(wanted, end);
      }
      if (read === 0) return;
      unfinished = bytes.subarray(whole.length);
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Each line of a file's bytes, one at a time, the last with or without its
 * newline. A whole file is never one string: in Electron every thread shares
 * one region of JavaScript memory, and a string the size of a long session
 * can find no unbroken room in it and end the app (docs/freeze-recorder.md,
 * "One shared region of JavaScript memory"). Bytes live outside that region.
 */
export function* linesOf(bytes: Buffer): Generator<string> {
  for (let start = 0; start < bytes.length; ) {
    const newline = bytes.indexOf(NEWLINE, start);
    const end = newline < 0 ? bytes.length : newline;
    yield bytes.toString("utf8", start, end);
    start = end + 1;
  }
}
