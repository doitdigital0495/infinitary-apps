/**
 * A fixed number of places, handed out in the order they were asked for. A
 * caller past the number waits in line, and a place that frees goes straight
 * to the one waiting longest, so a newcomer never takes it first.
 */
export class Slots {
  private readonly waiting: (() => void)[] = [];

  constructor(private free: number) {}

  /** Resolves with the function that gives the place back; a second call of it does nothing. */
  async take(): Promise<() => void> {
    if (this.free > 0) this.free -= 1;
    else await new Promise<void>((given) => this.waiting.push(given));
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const next = this.waiting.shift();
      if (next) next();
      else this.free += 1;
    };
  }
}
