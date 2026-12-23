/**
 * One fact per key, read inside a synchronous projection
 * (docs/task-record.md, "Reads made once for every task"). A pass over many
 * tasks asks the same fact of each, and one statement a task was a measured
 * share of the presentation refresh (INA-462); a projection about a single
 * task must not pay for every task's. So the first key asked is read alone,
 * and the first other key asked reads every key's at once.
 */
export class BatchedReads<T> {
  private alone: string | undefined;
  private every: ReadonlyMap<string, T> | undefined;

  /** Every key's reading once two keys were asked; undefined while `key` is the only one, for its own read. */
  forKey(key: string, readEvery: () => ReadonlyMap<string, T>): ReadonlyMap<string, T> | undefined {
    if (this.every) return this.every;
    this.alone ??= key;
    if (this.alone === key) return undefined;
    this.every = readEvery();
    return this.every;
  }

  /** A write moved what was read; the next key asked starts over. */
  clear(): void {
    this.alone = undefined;
    this.every = undefined;
  }
}
