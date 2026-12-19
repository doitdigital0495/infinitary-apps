import * as m from "@shared/i18n/messages.generated";
import type { IntegrationsView } from "@shared/integrations";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button, SecretField, type SecretFieldHandle } from "../design";
import { plusIcon } from "./ForgeSection";
import { SettingError } from "./settingRows";

/**
 * Captain-only setup for e-Boekhouden: one secret field for the API token, or the replacement token
 * of the row `replace` names. The token is typed only into `SecretField`, sent once to the core,
 * kept there as a hidden Secrets entry and cleared from the field once Connect succeeds.
 */
export function EboekhoudenSetup({
  replace,
  onClose,
}: {
  replace?: string;
  /** Called with the new view once connected, and with none when the person cancels. */
  onClose: (view?: IntegrationsView) => void;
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
      setError(m.integrationsEboekhoudenTokenPlaceholder());
      tokenField.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const view = await window.infinitary.integrations.eboekhouden.connect({
        token,
        ...(replace ? { replace } : {}),
      });
      if (tokenField.current) tokenField.current.value = "";
      onClose(view);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      data-eboekhouden-setup=""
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
          {m.integrationsEboekhoudenToken()}
        </label>
        <SecretField
          id={fieldId}
          data-eboekhouden-token=""
          placeholder={m.integrationsEboekhoudenTokenPlaceholder()}
          disabled={busy}
          handle={(handle) => {
            tokenField.current = handle;
          }}
        />
        <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
          {m.integrationsEboekhoudenTokenHint()}
        </p>
      </div>
      <SettingError error={error} />
      <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
        <Button type="button" variant="ghost" size="sm" onClick={() => onClose()} disabled={busy}>
          {m.integrationsEboekhoudenCancel()}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={busy}
          data-eboekhouden-submit=""
        >
          {busy
            ? m.integrationsEboekhoudenConnecting()
            : replace
              ? m.integrationsEboekhoudenSaveToken()
              : m.integrationsEboekhoudenConnect()}
        </Button>
      </div>
    </form>
  );
}

/** The chip in the connections list that opens the form. */
export function EboekhoudenChip({
  form,
}: {
  form: {
    chip: React.RefObject<HTMLButtonElement | null>;
    open: string | true | null;
    toggle: () => void;
  };
}) {
  return (
    <button
      ref={form.chip}
      type="button"
      className="fm-connect-chip"
      data-forge-chip="eboekhouden"
      aria-expanded={form.open === true}
      onClick={() => form.toggle()}
    >
      {plusIcon}
      <span>{m.integrationsEboekhoudenChip()}</span>
    </button>
  );
}

/** The token form for a new connection, or for the row `row` when the hook's `open` names it. */
export function EboekhoudenForm({
  form,
  row,
}: {
  form: { open: string | true | null; close: (view?: IntegrationsView) => void };
  row?: string;
}) {
  if (form.open !== (row ?? true)) return null;
  return <EboekhoudenSetup key={row ?? "new"} replace={row} onClose={form.close} />;
}
