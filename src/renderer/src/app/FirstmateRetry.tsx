import * as m from "@shared/i18n/messages.generated";
import { Button } from "../design";
import { useShellStore } from "./store";

export function FirstmateRetry() {
  const card = useShellStore((s) =>
    s.cards.find(
      (entry) =>
        entry.author === "host" &&
        entry.actions.some(
          (action) => action.effect?.kind === "host" && action.effect.op === "retry-firstmate",
        ),
    ),
  );
  const busy = useShellStore((s) => s.firstmateBusy);
  const act = useShellStore((s) => s.actOnCard);
  if (!card || busy) return null;
  const retry = card.actions.find(
    (action) => action.effect?.kind === "host" && action.effect.op === "retry-firstmate",
  );
  if (!retry) return null;
  return (
    <div
      data-firstmate-retry=""
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-2)",
        color: "var(--fg-2)",
        fontSize: "var(--text-sm)",
        pointerEvents: "auto",
      }}
    >
      <span>{m.crewmateStoppedFirstmate()}</span>
      <Button variant="ghost" size="sm" onClick={() => void act(card.id, retry.id)}>
        {m.cardBodyRetry()}
      </Button>
    </div>
  );
}
