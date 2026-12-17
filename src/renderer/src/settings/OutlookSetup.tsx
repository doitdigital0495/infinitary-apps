import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_NAME_MAX } from "@shared/integrations";
import {
  isValidOutlookClientId,
  isValidOutlookTenantId,
  OUTLOOK_ENTRA_REGISTER_PAGE,
  OUTLOOK_NAME,
  type OutlookMailboxType,
  outlookRunsFor,
} from "@shared/outlook";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button, Input } from "../design";
import { addSigningIn, type McpFormWait } from "./McpAddForm";

/**
 * Outlook read-and-draft guided setup (docs/integrations.md, "Outlook"):
 * guides the person through registering a public Microsoft Entra app (no
 * client secret, delegated Mail.Read and Mail.ReadWrite only, never
 * Mail.Send), collects the Account type, Tenant ID (for work/school), and
 * Application (client) ID, and starts loopback PKCE sign-in on Connect.
 */
export function OutlookSetup({
  name: named,
  attempts,
  waiting,
  onSigningIn,
  onAdded,
  onCancel,
}: {
  /** The name a card asked for, or none for Outlook's own. */
  name: string | undefined;
  /** The home names a sign-in's attempt, so each connect makes its own. */
  attempts: boolean;
  /** The sign-in its connect waits on, which takes the place of Connect and Cancel. */
  waiting: ReactNode;
  onSigningIn: (attempt: Omit<McpFormWait, "form"> | null) => void;
  onAdded: (id: string) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const box = useRef<HTMLFormElement>(null);
  const [mailboxType, setMailboxType] = useState<OutlookMailboxType>("work");
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [name, setName] = useState(named || OUTLOOK_NAME);
  const [connecting, setConnecting] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    box.current?.focus();
  }, []);

  const trimmedName = name.trim();
  const trimmedTenant = tenantId.trim();
  const trimmedClient = clientId.trim();
  const nameTooLong = trimmedName.length > INTEGRATION_NAME_MAX;
  const tenantInvalid =
    mailboxType === "work" && trimmedTenant !== "" && !isValidOutlookTenantId(trimmedTenant);
  const clientInvalid = trimmedClient !== "" && !isValidOutlookClientId(trimmedClient);

  const ready =
    trimmedName !== "" &&
    !nameTooLong &&
    isValidOutlookClientId(trimmedClient) &&
    (mailboxType === "personal" || isValidOutlookTenantId(trimmedTenant));

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || connecting) return;
    setConnecting(true);
    setProblem("");
    try {
      const runs = outlookRunsFor(
        mailboxType === "personal"
          ? { mailboxType: "personal" }
          : { mailboxType: "work", tenantId: trimmedTenant },
      );
      onAdded(
        await addSigningIn({
          server: { name: trimmedName, runs },
          app: { clientId: trimmedClient },
          attempts,
          onSigningIn,
        }),
      );
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setConnecting(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing && !connecting) {
      // The settings window closes on Escape too; here it only closes the form.
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };

  return (
    <div className="fm-connect-aside fm-forges-aside">
      <form
        ref={box}
        tabIndex={-1}
        className="fm-integrations-notice"
        data-integration-outlook-setup=""
        aria-labelledby={`${ids}-title`}
        onSubmit={(event) => void connect(event)}
        onKeyDown={onKeyDown}
      >
        <div id={`${ids}-title`} className="fm-integrations-notice-title">
          {m.integrationsOutlookSetupTitle()}
        </div>
        <p className="fm-integrations-notice-lead">{m.integrationsOutlookSetupLead()}</p>
        <fieldset
          style={{
            border: "none",
            margin: 0,
            padding: 0,
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-2)",
          }}
        >
          <legend
            style={{
              padding: 0,
              marginBlockEnd: "var(--space-1)",
              fontSize: "var(--text-xs)",
              color: "var(--fg-3)",
            }}
          >
            {m.integrationsOutlookSetupAccountType()}
          </legend>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-4)" }}>
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "var(--space-2)",
                fontSize: "var(--text-sm)",
                color: "var(--fg-1)",
                cursor: connecting ? "default" : "pointer",
              }}
            >
              <input
                type="radio"
                name={`${ids}-mailbox-type`}
                value="work"
                checked={mailboxType === "work"}
                disabled={connecting}
                data-integration-outlook-type="work"
                onChange={() => setMailboxType("work")}
              />
              <span>{m.integrationsOutlookSetupWork()}</span>
            </label>
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "var(--space-2)",
                fontSize: "var(--text-sm)",
                color: "var(--fg-1)",
                cursor: connecting ? "default" : "pointer",
              }}
            >
              <input
                type="radio"
                name={`${ids}-mailbox-type`}
                value="personal"
                checked={mailboxType === "personal"}
                disabled={connecting}
                data-integration-outlook-type="personal"
                onChange={() => setMailboxType("personal")}
              />
              <span>{m.integrationsOutlookSetupPersonal()}</span>
            </label>
          </div>
        </fieldset>
        <ol className="fm-integrations-setup-steps">
          <li>
            <p>{m.integrationsOutlookSetupStepRegister()}</p>
            <div className="fm-forges-aside-actions">
              <Button
                variant="secondary"
                size="sm"
                data-integration-outlook-page=""
                onClick={() => void window.infinitary.app.openExternal(OUTLOOK_ENTRA_REGISTER_PAGE)}
              >
                {m.integrationsOutlookSetupOpenEntra()}
              </Button>
            </div>
          </li>
          <li>
            <p>{m.integrationsOutlookSetupStepConfigure()}</p>
          </li>
          <li>
            <p>{m.integrationsOutlookSetupStepPermissions()}</p>
          </li>
          <li>
            <p>{m.integrationsOutlookSetupStepIds()}</p>
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
              {mailboxType === "work" && (
                <div className="fm-forges-field">
                  <label htmlFor={`${ids}-tenant`}>{m.integrationsOutlookSetupTenantId()}</label>
                  <Input
                    mono
                    id={`${ids}-tenant`}
                    value={tenantId}
                    // i18n-exempt: GUID format placeholder
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    autoComplete="off"
                    spellCheck={false}
                    aria-required
                    aria-invalid={tenantInvalid || undefined}
                    aria-describedby={
                      tenantInvalid ? `${ids}-tenant-invalid` : `${ids}-tenant-hint`
                    }
                    disabled={connecting}
                    data-integration-outlook-tenant-id=""
                    onChange={(event) => setTenantId(event.target.value)}
                  />
                  {tenantInvalid ? (
                    <span
                      id={`${ids}-tenant-invalid`}
                      style={{ fontSize: "var(--text-sm)", color: "var(--danger)" }}
                    >
                      {m.integrationsOutlookSetupTenantInvalid()}
                    </span>
                  ) : (
                    <span
                      id={`${ids}-tenant-hint`}
                      style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)" }}
                    >
                      {m.integrationsOutlookSetupTenantHint()}
                    </span>
                  )}
                </div>
              )}
              <div className="fm-forges-field">
                <label htmlFor={`${ids}-client`}>{m.integrationsOutlookSetupClientId()}</label>
                <Input
                  mono
                  id={`${ids}-client`}
                  value={clientId}
                  // i18n-exempt: GUID format placeholder
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  autoComplete="off"
                  spellCheck={false}
                  aria-required
                  aria-invalid={clientInvalid || undefined}
                  aria-describedby={clientInvalid ? `${ids}-client-invalid` : undefined}
                  disabled={connecting}
                  data-integration-outlook-client-id=""
                  onChange={(event) => setClientId(event.target.value)}
                />
                {clientInvalid && (
                  <span
                    id={`${ids}-client-invalid`}
                    style={{ fontSize: "var(--text-sm)", color: "var(--danger)" }}
                  >
                    {m.integrationsOutlookSetupClientInvalid()}
                  </span>
                )}
              </div>
              <div className="fm-forges-field">
                <label htmlFor={`${ids}-name`}>{m.integrationsOutlookSetupName()}</label>
                <Input
                  id={`${ids}-name`}
                  value={name}
                  autoComplete="off"
                  disabled={connecting}
                  aria-invalid={nameTooLong || undefined}
                  aria-describedby={nameTooLong ? `${ids}-name-long` : undefined}
                  data-integration-outlook-name=""
                  onChange={(event) => setName(event.target.value)}
                />
                {nameTooLong && (
                  <span
                    id={`${ids}-name-long`}
                    style={{ fontSize: "var(--text-sm)", color: "var(--danger)" }}
                  >
                    {m.integrationsMcpNameTooLong({ max: formatNumber(INTEGRATION_NAME_MAX) })}
                  </span>
                )}
              </div>
            </div>
          </li>
          <li>
            <p>{m.integrationsOutlookSetupStepConnect()}</p>
          </li>
        </ol>
        <span
          role="alert"
          data-integration-outlook-problem=""
          className="fm-integrations-setup-problem"
        >
          {problem}
        </span>
        <p className="fm-integrations-notice-closing">{m.integrationsOutlookSetupStays()}</p>
        {waiting || (
          <div className="fm-forges-aside-actions">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              pending={connecting}
              pendingLabel={m.integrationsOutlookSetupConnecting()}
              disabled={!ready}
            >
              {m.integrationsOutlookSetupConnect()}
            </Button>
            <Button variant="ghost" size="sm" disabled={connecting} onClick={onCancel}>
              {m.integrationsSignInCancel()}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
