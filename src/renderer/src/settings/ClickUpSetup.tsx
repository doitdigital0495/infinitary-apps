import * as m from "@shared/i18n/messages.generated";
import type { IntegrationsView } from "@shared/integrations";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useShellStore } from "../app/shellStore";
import { Button, SecretField, type SecretFieldHandle } from "../design";
import { plusIcon } from "./ForgeSection";
import { SettingError } from "./settingRows";

/**
 * Captain-only ClickUp setup. The personal API token is typed only into `SecretField`, sent once
 * to the main process (which checks it and keeps it as a hidden Secrets entry), and cleared from
 * the field at once. Connecting again with a new token replaces the stored one.
 */
export function ClickUpSetup({
  replace = false,
  onConnected,
  onCancel,
}: {
  replace?: boolean;
  onConnected: (view: IntegrationsView) => void;
  onCancel: () => void;
}) {
  const tokenField = useRef<SecretFieldHandle | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const token = tokenField.current?.value.trim() ?? "";
    if (!token) {
      setError(m.integrationsClickUpTokenPlaceholder());
      tokenField.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const view = await window.infinitary.integrations.clickup.connect({ token });
      if (tokenField.current) tokenField.current.value = "";
      onConnected(view);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      data-clickup-setup=""
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
        padding: "var(--space-3)",
        borderRadius: "var(--radius-md)",
        border: "1px solid var(--line-2)",
        background: "var(--bg-2)",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
        <label
          htmlFor={fieldId}
          style={{ fontSize: "var(--text-sm)", fontWeight: 500, color: "var(--fg-1)" }}
        >
          {m.integrationsClickUpToken()}
        </label>
        <SecretField
          id={fieldId}
          data-clickup-token=""
          placeholder={m.integrationsClickUpTokenPlaceholder()}
          disabled={busy}
          autoFocus
          handle={(handle) => {
            tokenField.current = handle;
          }}
        />
        <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
          {m.integrationsClickUpSetupLead()}
        </p>
      </div>
      <SettingError error={error} />
      <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {m.integrationsOnePasswordCancel()}
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={busy} data-clickup-submit="">
          {busy
            ? m.integrationsOnePasswordConnecting()
            : replace
              ? m.integrationsClickUpReplace()
              : m.integrationsClickUpConnect()}
        </Button>
      </div>
    </form>
  );
}

/**
 * Where ClickUp's token form is open in Settings -> Integrations: a new connection (`true`) or
 * a row's token being replaced (its id). A card's ClickUp (`settingsItem` "clickup") opens the
 * form too; connecting stays the person's press.
 */
export function useClickUpSetup(loaded: boolean, setView: (view: IntegrationsView) => void) {
  const [open, setOpen] = useState<string | true | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const arrival = useShellStore(
    (s) => s.settingsItem?.section === "integrations" && s.settingsItem.item === "clickup",
  );
  useEffect(() => {
    if (!arrival || !loaded) return;
    useShellStore.getState().clearSettingsItem();
    setOpen(true);
  }, [arrival, loaded]);
  const connected = (view: IntegrationsView) => {
    setView(view);
    setOpen(null);
  };
  return { open, setOpen, chip, connected };
}

export function ClickUpChip({
  name,
  setup,
  onPress,
}: {
  name: string;
  setup: ReturnType<typeof useClickUpSetup>;
  /** Closes what the other chips opened. */
  onPress: () => void;
}) {
  return (
    <button
      ref={setup.chip}
      type="button"
      className="fm-connect-chip"
      data-forge-chip="clickup"
      aria-expanded={setup.open === true}
      onClick={() => {
        onPress();
        setup.setOpen((cur) => (cur === true ? null : true));
      }}
    >
      {plusIcon}
      <span>{name}</span>
    </button>
  );
}
