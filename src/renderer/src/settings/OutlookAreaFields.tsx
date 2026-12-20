import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  isValidOutlookMailbox,
  OUTLOOK_AREAS,
  OUTLOOK_MAILBOXES_MAX,
  type OutlookArea,
  type OutlookMailboxType,
} from "@shared/outlook";
import { useEffect, useId, useRef } from "react";
import { Input } from "../design";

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

/**
 * What the ticks and the mailbox field mean together: a personal Outlook.com
 * account has no shared mailboxes, so that area is never offered or kept.
 */
export function outlookAreaChoice(
  mailboxType: OutlookMailboxType,
  areas: readonly OutlookArea[],
  mailboxText: string,
) {
  const offered = OUTLOOK_AREAS.filter((area) => mailboxType === "work" || area !== "shared");
  const chosen = offered.filter((area) => areas.includes(area));
  const mailboxes = chosen.includes("shared")
    ? [...new Set(mailboxesIn(mailboxText).map((x) => x.toLowerCase()))]
    : [];
  const mailboxesInvalid =
    mailboxes.length > OUTLOOK_MAILBOXES_MAX || !mailboxes.every(isValidOutlookMailbox);
  // Shared permissions with no listed mailbox would serve nothing, so setup and the editor wait for an address.
  const mailboxesMissing = chosen.includes("shared") && mailboxes.length === 0;
  return { offered, chosen, mailboxes, mailboxesInvalid, mailboxesMissing };
}

/** The four optional areas as ticks, and the shared mailbox field while shared is ticked. */
export function OutlookAreaFields({
  mailboxType,
  areas,
  onAreas,
  mailboxText,
  onMailboxText,
  disabled,
  autoFocusFirst,
}: {
  mailboxType: OutlookMailboxType;
  areas: readonly OutlookArea[];
  onAreas: (next: OutlookArea[]) => void;
  mailboxText: string;
  onMailboxText: (next: string) => void;
  disabled: boolean;
  /** Focus the first tick on mount, for an editor opened from the keyboard. */
  autoFocusFirst?: boolean;
}) {
  const ids = useId();
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocusFirst) first.current?.focus();
  }, [autoFocusFirst]);
  const { offered, chosen, mailboxesInvalid, mailboxesMissing } = outlookAreaChoice(
    mailboxType,
    areas,
    mailboxText,
  );
  return (
    <fieldset
      className="fm-forges-field"
      style={{ maxWidth: "none" }}
      data-integration-outlook-areas=""
      disabled={disabled}
    >
      <legend style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}>
        {m.integrationsOutlookSetupAreas()}
      </legend>
      {offered.map((area, index) => (
        <label
          key={area}
          style={{ display: "flex", gap: "var(--space-2)", alignItems: "baseline" }}
        >
          <input
            type="checkbox"
            ref={index === 0 ? first : undefined}
            data-integration-outlook-area={area}
            checked={areas.includes(area)}
            onChange={(event) =>
              onAreas(event.target.checked ? [...areas, area] : areas.filter((x) => x !== area))
            }
          />
          <span>{AREA_LABELS[area]()}</span>
        </label>
      ))}
      {chosen.includes("shared") && (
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
            onChange={(event) => onMailboxText(event.target.value)}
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
              : mailboxesMissing
                ? m.integrationsOutlookSetupMailboxesMissing()
                : m.integrationsOutlookSetupMailboxesHint()}
          </span>
        </div>
      )}
    </fieldset>
  );
}
