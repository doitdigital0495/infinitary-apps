import type { IntegrationsView } from "@shared/integrations";
import { useEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";

/**
 * The e-Boekhouden token form's state in Settings -> Integrations: `open` is true for a new
 * connection and a row's id to replace its token. Opening it closes the other setup forms through
 * `closeOthers`, and any of them opening (`othersOpen`) closes it, so two never stand open together.
 */
export function useEboekhoudenForm({
  loaded,
  othersOpen,
  closeOthers,
  setView,
}: {
  loaded: boolean;
  othersOpen: boolean;
  closeOthers: () => void;
  setView: (view: IntegrationsView) => void;
}) {
  const [open, setOpen] = useState<string | true | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const toggle = (force?: true) => {
    closeOthers();
    setOpen((cur) => (cur === true && !force ? null : true));
  };
  const replace = (id: string) => {
    closeOthers();
    setOpen(id);
  };
  const close = (next?: IntegrationsView) => {
    if (next) setView(next);
    else if (open === true) chip.current?.focus();
    setOpen(null);
  };
  // A first mate's card (`settingsItem` "eboekhouden") opens the form; connecting stays the person's press.
  const arrived = useShellStore(
    (s) => s.settingsItem?.section === "integrations" && s.settingsItem.item === "eboekhouden",
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens once per arrival
  useEffect(() => {
    if (!arrived || !loaded) return;
    useShellStore.getState().clearSettingsItem();
    toggle(true);
  }, [arrived, loaded]);
  useEffect(() => {
    if (othersOpen) setOpen(null);
  }, [othersOpen]);
  return { open, replace, chip, toggle, close };
}
