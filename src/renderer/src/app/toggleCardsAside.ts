import { isHeldEntry, isProtectedRetry, stackOf } from "./stack";
import type { ShellState } from "./store";

export function toggleCardsAside(shell: ShellState): void {
  if (stackOf(shell).some((entry) => isHeldEntry(entry) || !isProtectedRetry(entry)))
    shell.putEveryCardAside();
  else shell.bringBackEveryCard();
}
