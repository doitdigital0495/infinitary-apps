import * as m from "@shared/i18n/messages.generated";
import type { IntegrationsView, OnePasswordDesktopSupportView } from "@shared/integrations";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button, Input, SecretField, type SecretFieldHandle } from "../design";
import { SettingError } from "./settingRows";

/**
 * Captain-only setup for 1Password: the person's own account through the
 * 1Password app (its own prompt is the sign-in, so only the account name is
 * typed), or a service account token / token replacement. The token is typed
 * only into `SecretField`, sent once to the main process, kept as a hidden
 * Secrets entry, and cleared from the field immediately.
 */
export function OnePasswordSetup({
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
  const [support, setSupport] = useState<OnePasswordDesktopSupportView | null>(null);
  const [supportRead, setSupportRead] = useState(false);
  const [choice, setChoice] = useState<"account" | "service" | null>(null);
  const [accountName, setAccountName] = useState("");
  const fieldId = useId();
  const accountId = useId();

  useEffect(() => {
    if (replace) return;
    let live = true;
    void window.infinitary.integrations.onepassword.desktop().then(
      (next) => {
        if (live) {
          setSupport(next);
          setSupportRead(true);
        }
      },
      () => {
        if (live) setSupportRead(true);
      },
    );
    return () => {
      live = false;
    };
  }, [replace]);

  // The form shows nothing to type into until this computer says whether an own account is
  // offered, so the default route never switches under someone who started typing.
  const ready = replace || supportRead;
  const accountOffered = !replace && support?.state === "available";
  const mode = replace ? "service" : (choice ?? (accountOffered ? "account" : "service"));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (mode === "account") {
      const name = accountName.trim();
      if (!name) {
        setError(m.integrationsOnePasswordAccountNamePlaceholder());
        return;
      }
      setBusy(true);
      setError(null);
      try {
        onConnected(
          await window.infinitary.integrations.onepassword.connect({ desktopAccount: name }),
        );
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
      return;
    }
    const token = tokenField.current?.value.trim() ?? "";
    if (!token) {
      setError(m.integrationsOnePasswordTokenPlaceholder());
      tokenField.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const view = await window.infinitary.integrations.onepassword.connect({
        token,
        ...(replace ? { replace: true } : {}),
      });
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
      data-onepassword-setup=""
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
      {!replace && support && (
        <div
          role="radiogroup"
          aria-label={m.integrationsOnePasswordMode()}
          style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}
        >
          <label style={{ display: "flex", gap: "var(--space-2)", fontSize: "var(--text-sm)" }}>
            <input
              type="radio"
              name={`${fieldId}-mode`}
              data-onepassword-mode="account"
              checked={mode === "account"}
              disabled={busy || !accountOffered}
              onChange={() => setChoice("account")}
            />
            {m.integrationsOnePasswordModeAccount()}
          </label>
          <label style={{ display: "flex", gap: "var(--space-2)", fontSize: "var(--text-sm)" }}>
            <input
              type="radio"
              name={`${fieldId}-mode`}
              data-onepassword-mode="service"
              checked={mode === "service"}
              disabled={busy}
              onChange={() => setChoice("service")}
            />
            {m.integrationsOnePasswordModeService()}
          </label>
          {support.state === "no-app" && (
            <p
              style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}
              data-onepassword-no-app=""
            >
              {m.integrationsOnePasswordNoApp({ computer: support.computer })}
            </p>
          )}
          {support.state === "deferred" && (
            <p
              style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}
              data-onepassword-deferred=""
            >
              {m.integrationsOnePasswordDeferred()}
            </p>
          )}
          {support.state === "no-screen" && (
            <p
              style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}
              data-onepassword-no-screen=""
            >
              {m.integrationsOnePasswordNoScreen({ computer: support.computer })}
            </p>
          )}
        </div>
      )}
      {!ready ? null : mode === "account" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
          <label
            htmlFor={accountId}
            style={{ fontSize: "var(--text-sm)", fontWeight: 500, color: "var(--fg-1)" }}
          >
            {m.integrationsOnePasswordAccountName()}
          </label>
          <Input
            id={accountId}
            data-onepassword-account=""
            value={accountName}
            onChange={(event) => setAccountName(event.target.value)}
            placeholder={m.integrationsOnePasswordAccountNamePlaceholder()}
            disabled={busy}
          />
          <p
            style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}
            data-onepassword-account-hint=""
          >
            {m.integrationsOnePasswordAccountHint({ computer: support?.computer ?? "" })}
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
          <label
            htmlFor={fieldId}
            style={{ fontSize: "var(--text-sm)", fontWeight: 500, color: "var(--fg-1)" }}
          >
            {m.integrationsOnePasswordToken()}
          </label>
          <SecretField
            id={fieldId}
            data-onepassword-token=""
            placeholder={m.integrationsOnePasswordTokenPlaceholder()}
            disabled={busy}
            handle={(handle) => {
              tokenField.current = handle;
            }}
          />
          <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
            {m.integrationsOnePasswordTokenHint()}
          </p>
        </div>
      )}
      <SettingError error={error} />
      <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {m.integrationsOnePasswordCancel()}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={busy || !ready}
          data-onepassword-submit=""
        >
          {busy
            ? m.integrationsOnePasswordConnecting()
            : mode === "account"
              ? m.integrationsOnePasswordConnectAccount()
              : replace
                ? m.integrationsOnePasswordSaveToken()
                : m.integrationsOnePasswordConnect()}
        </Button>
      </div>
    </form>
  );
}
