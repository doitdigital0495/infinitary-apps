import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_NAME_MAX } from "@shared/integrations";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button, Input } from "../design";

/**
 * A connection's Rename, in place under its row (docs/integrations.md,
 * "Banks"; design skill `IntegrationRow`): the name every list shows and
 * the first mate and the crew reach it by. An empty field sends `null`,
 * which the core turns back into the name the connection was given. A
 * refusal, such as a name another connection holds, stays under the field
 * with what was typed.
 */
export function IntegrationRename({
  name,
  onSave,
  onClose,
}: {
  /** The name it shows now. */
  name: string;
  onSave: (name: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const typed = draft.trim();
  const ready = typed !== name;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setProblem("");
    try {
      await onSave(typed === "" ? null : typed);
      // Settings may have closed this form, or the tab, while the core answered.
      if (form.current) onClose();
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="fm-integrations-rename" data-integration-renaming="">
      <form
        ref={form}
        aria-label={m.settingsIntegrationsRenameForm({ name })}
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) {
            // Escape closes this form alone, never Settings around it.
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="fm-forges-field">
          <label htmlFor={id}>{m.settingsIntegrationsRenameLabel()}</label>
          <Input
            id={id}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={INTEGRATION_NAME_MAX}
            value={draft}
            readOnly={saving}
            aria-describedby={`${id}-hint ${id}-status`}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setDraft(event.target.value);
              setProblem("");
            }}
          />
        </div>
        <p id={`${id}-hint`}>{m.settingsIntegrationsRenameHint()}</p>
        <p id={`${id}-status`} role="status" data-integration-rename-refusal="">
          {problem}
        </p>
        <div className="fm-forges-aside-actions">
          <Button type="submit" variant="primary" size="sm" pending={saving} disabled={!ready}>
            {m.settingsIntegrationsRenameSave()}
          </Button>
          <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            {m.settingsIntegrationsRenameCancel()}
          </Button>
        </div>
      </form>
    </div>
  );
}
