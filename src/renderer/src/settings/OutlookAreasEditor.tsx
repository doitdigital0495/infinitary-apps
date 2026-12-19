import * as m from "@shared/i18n/messages.generated";
import { INTEGRATIONS_MCP_WORDS } from "@shared/integrations";
import { type OutlookArea, outlookRunsFor, parseOutlookRuns } from "@shared/outlook";
import { type FormEvent, useRef, useState } from "react";
import { Button } from "../design";
import { McpCommandEditor } from "./McpCommandEditor";
import { OutlookAreaFields, outlookAreaChoice } from "./OutlookAreaFields";

/**
 * Changes the ticked areas and shared mailboxes of an existing Outlook row,
 * which are all its saved command line holds that a person may change: the
 * account type and tenant are what its sign-in binds.
 */
export function OutlookAreasEditor({
  runs,
  revision,
  onSave,
  onClose,
}: {
  runs: string;
  revision: string;
  onSave: (runs: string, expected: string) => Promise<void>;
  onClose: () => void;
}) {
  const [opening] = useState(() => ({ revision, config: parseOutlookRuns(runs) }));
  const [areas, setAreas] = useState<OutlookArea[]>(opening.config?.areas ?? []);
  const [mailboxText, setMailboxText] = useState(opening.config?.mailboxes.join(", ") ?? "");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const config = opening.config;
  // Only an Outlook row has areas; any other row keeps the generic command editor.
  if (!config)
    return <McpCommandEditor runs={runs} revision={revision} onSave={onSave} onClose={onClose} />;
  const { chosen, mailboxes, mailboxesInvalid, mailboxesMissing } = outlookAreaChoice(
    config.mailboxType,
    areas,
    mailboxText,
  );
  const complete = !mailboxesInvalid && !mailboxesMissing;
  const next = complete ? outlookRunsFor({ ...config, areas: chosen, mailboxes }) : undefined;
  const ready = next !== undefined && next !== outlookRunsFor(config);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next === undefined || !ready || saving) return;
    setSaving(true);
    setProblem("");
    try {
      await onSave(next, opening.revision);
      if (form.current) onClose();
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="fm-integrations-command">
      <form
        ref={form}
        aria-label={m.integrationsOutlookAreasEdit()}
        data-integration-outlook-areas-editor=""
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <OutlookAreaFields
          mailboxType={config.mailboxType}
          areas={areas}
          onAreas={(now) => {
            setAreas(now);
            setProblem("");
          }}
          mailboxText={mailboxText}
          onMailboxText={(now) => {
            setMailboxText(now);
            setProblem("");
          }}
          disabled={saving}
          autoFocusFirst
        />
        <p>{m.integrationsOutlookAreasHint()}</p>
        <p role="status">{problem}</p>
        <div className="fm-forges-aside-actions">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            pending={saving}
            pendingLabel={INTEGRATIONS_MCP_WORDS.connecting}
            disabled={!ready}
          >
            {m.integrationsMcpEditSave()}
          </Button>
          <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            {INTEGRATIONS_MCP_WORDS.cancel}
          </Button>
        </div>
      </form>
    </div>
  );
}
