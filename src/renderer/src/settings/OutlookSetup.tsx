import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_NAME_MAX } from "@shared/integrations";
import {
  isValidOutlookClientId,
  isValidOutlookMailbox,
  isValidOutlookTenantId,
  OUTLOOK_AREAS,
  OUTLOOK_ENTRA_REGISTER_PAGE,
  OUTLOOK_MAILBOXES_MAX,
  OUTLOOK_NAME,
  type OutlookArea,
  type OutlookMailboxType,
  outlookRunsFor,
  outlookScopesFor,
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
import { Button, GroupedPills, Input } from "../design";
import { addSigningIn, type McpFormWait } from "./McpAddForm";

/**
 * Outlook guided setup (docs/integrations.md, "Outlook"): guides the person
 * through registering a public Microsoft Entra app (no client secret, never
 * Mail.Send), collects the account type, tenant ID (for work or school), the
 * Application (client) ID, which optional areas to ask for and the shared
 * mailboxes, and starts loopback PKCE sign-in on Connect.
 */

const AREA_LABELS: Record<OutlookArea, () => string> = {
  shared: () => m.integrationsOutlookSetupAreaShared(),
  people: () => m.integrationsOutlookSetupAreaPeople(),
  calendar: () => m.integrationsOutlookSetupAreaCalendar(),
  settings: () => m.integrationsOutlookSetupAreaSettings(),
};

/** The shared mailbox addresses in a field, split on commas, spaces and line breaks. */
function mailboxesIn(text: string): string[] {
  return text.split(/[\s,;]+/).filter(Boolean);
}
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
  const [areas, setAreas] = useState<OutlookArea[]>([...OUTLOOK_AREAS]);
  const [mailboxText, setMailboxText] = useState("");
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

  // A personal Outlook.com account has no shared mailboxes, so that area never applies.
  const offered = OUTLOOK_AREAS.filter((area) => mailboxType === "work" || area !== "shared");
  const chosen = offered.filter((area) => areas.includes(area));
  const wantsShared = chosen.includes("shared");
  const mailboxes = wantsShared
    ? [...new Set(mailboxesIn(mailboxText).map((x) => x.toLowerCase()))]
    : [];
  const mailboxesInvalid =
    mailboxes.length > OUTLOOK_MAILBOXES_MAX || !mailboxes.every(isValidOutlookMailbox);
  const permissions = outlookScopesFor(chosen, mailboxType)
    .filter((scope) => !["openid", "profile", "email", "offline_access"].includes(scope))
    .join(", ");

  const ready =
    !mailboxesInvalid &&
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
          ? { mailboxType: "personal", areas: chosen, mailboxes }
          : { mailboxType: "work", tenantId: trimmedTenant, areas: chosen, mailboxes },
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
        <div className="fm-forges-field" style={{ maxWidth: "none" }}>
          <span style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}>
            {m.integrationsOutlookSetupAccountType()}
          </span>
          <div>
            <GroupedPills<OutlookMailboxType>
              name={m.integrationsOutlookSetupAccountType()}
              htmlName={`${ids}-mailbox-type`}
              value={mailboxType}
              disabled={connecting}
              options={[
                { value: "work", label: m.integrationsOutlookSetupWork() },
                { value: "personal", label: m.integrationsOutlookSetupPersonal() },
              ]}
              onChange={setMailboxType}
            />
          </div>
        </div>
        <fieldset
          className="fm-forges-field"
          style={{ maxWidth: "none" }}
          data-integration-outlook-areas=""
          disabled={connecting}
        >
          <legend style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}>
            {m.integrationsOutlookSetupAreas()}
          </legend>
          {offered.map((area) => (
            <label
              key={area}
              style={{ display: "flex", gap: "var(--space-2)", alignItems: "baseline" }}
            >
              <input
                type="checkbox"
                data-integration-outlook-area={area}
                checked={areas.includes(area)}
                onChange={(event) =>
                  setAreas((now) =>
                    event.target.checked ? [...now, area] : now.filter((x) => x !== area),
                  )
                }
              />
              <span>{AREA_LABELS[area]()}</span>
            </label>
          ))}
          {wantsShared && (
            <div className="fm-forges-field">
              <label htmlFor={`${ids}-mailboxes`}>{m.integrationsOutlookSetupMailboxes()}</label>
              <Input
                mono
                id={`${ids}-mailboxes`}
                value={mailboxText}
                // i18n-exempt: address format placeholder
                placeholder="team@contoso.com, support@contoso.com"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={mailboxesInvalid || undefined}
                aria-describedby={`${ids}-mailboxes-note`}
                data-integration-outlook-mailboxes=""
                onChange={(event) => setMailboxText(event.target.value)}
              />
              <span
                id={`${ids}-mailboxes-note`}
                style={{
                  fontSize: mailboxesInvalid ? "var(--text-sm)" : "var(--text-xs)",
                  color: mailboxesInvalid ? "var(--danger)" : "var(--fg-3)",
                }}
              >
                {mailboxesInvalid
                  ? m.integrationsOutlookSetupMailboxesInvalid({
                      max: formatNumber(OUTLOOK_MAILBOXES_MAX),
                    })
                  : m.integrationsOutlookSetupMailboxesHint()}
              </span>
            </div>
          )}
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
            <p>{m.integrationsOutlookSetupStepPermissions({ permissions })}</p>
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
