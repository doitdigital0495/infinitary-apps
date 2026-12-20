import {
  AUTOMATION_LABEL_MAX_CHARS,
  AUTOMATION_LABELS_MAX,
  type AutomationRule,
  normalizeAutomationLabels,
} from "@shared/automation";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Button, IconButton, Input } from "../design";
import { focusWithRing } from "../design/focus";
import { messageOf } from "./automationParts";
import { SettingError } from "./settingRows";

/**
 * A rule's Labels row, under its header (docs/automation.md, "Labels"): its
 * labels as chips, each with a remove, and Add a label, which suggests the
 * labels other rules use. Every change saves at once, like Pause, through
 * `inf:automation:labels`, and makes no new revision. It shows on a rule
 * from a file and on the Heartbeat rule too, whose other fields are fixed.
 */
export function AutomationLabels({
  rule,
  inUse,
}: {
  rule: AutomationRule;
  /** Every label any rule carries, for the suggestions. */
  inUse: readonly string[];
}) {
  const [labels, setLabels] = useState<string[]>(rule.labels ?? []);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const removes = useRef(new Map<string, HTMLButtonElement>());
  // Where the keyboard lands when the control it was on goes: the chip before, else Add a label.
  const [landing, setLanding] = useState<string | "add" | null>(null);
  useEffect(() => {
    if (landing === null || adding) return;
    // At the cap Add a label is gone, so the last chip's remove takes the focus.
    const target =
      (landing === "add" ? null : removes.current.get(landing)) ??
      addButton.current ??
      removes.current.get(labels.at(-1) ?? "");
    if (target) focusWithRing(target);
    setLanding(null);
  }, [landing, adding, labels]);
  const shownKey = (rule.labels ?? []).join("\u0000");
  // The list read after a change, or a change from elsewhere, replaces what shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shownKey` stands for rule.labels
  useEffect(() => setLabels(rule.labels ?? []), [shownKey]);
  useEffect(() => {
    if (adding) field.current?.focus();
  }, [adding]);

  const save = async (next: string[]) => {
    setBusy(true);
    setError(null);
    try {
      const saved2 = await window.infinitary.automation.setLabels(rule.id, next);
      setLabels(saved2.labels ?? []);
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (name: string) => {
    const typed = name.trim();
    if (!typed) return;
    let next: string[];
    try {
      next = normalizeAutomationLabels([...labels, typed]);
    } catch (caught) {
      setError(messageOf(caught));
      return;
    }
    if (await save(next)) {
      setDraft("");
      setAdding(false);
      setLanding("add");
    }
  };
  const taken = new Set(labels.map((label) => label.toLowerCase()));
  const suggestions = inUse.filter((label) => !taken.has(label.toLowerCase()));

  return (
    <div data-automation-labels style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          fontSize: "var(--text-sm)",
        }}
      >
        <span style={{ color: "var(--fg-3)" }}>{m.settingsAutomationLabels()}</span>
        {labels.map((label) => (
          <span key={label} data-automation-label={label} style={CHIP}>
            {label}
            <IconButton
              ref={(button: HTMLButtonElement | null) => {
                if (button) removes.current.set(label, button);
                else removes.current.delete(label);
              }}
              label={m.settingsAutomationRemoveLabel({ label })}
              size={20}
              disabled={busy}
              onClick={() => {
                const before = labels[labels.indexOf(label) - 1];
                void save(labels.filter((one) => one !== label)).then((saved) => {
                  if (saved) setLanding(before ?? "add");
                });
              }}
            >
              ×
            </IconButton>
          </span>
        ))}
        {!adding && labels.length < AUTOMATION_LABELS_MAX && (
          <Button
            ref={addButton}
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => setAdding(true)}
            data-automation-add-label
          >
            {m.settingsAutomationAddLabel()}
          </Button>
        )}
        {adding && (
          <Input
            ref={field}
            aria-label={m.settingsAutomationLabelName()}
            value={draft}
            maxLength={AUTOMATION_LABEL_MAX_CHARS}
            data-automation-label-field
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void add(draft);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDraft("");
                setAdding(false);
                setError(null);
                setLanding(labels.at(-1) ?? "add");
              } else if (event.key === "Backspace" && draft === "" && labels.length > 0) {
                event.preventDefault();
                void save(labels.slice(0, -1));
              }
            }}
            style={{ width: 160 }}
          />
        )}
      </div>
      {adding && suggestions.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }} data-automation-label-suggest>
          {suggestions.map((label) => (
            <button
              key={label}
              type="button"
              disabled={busy}
              onClick={() => void add(label)}
              style={SUGGEST}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <SettingError error={error} />
    </div>
  );
}

const CHIP: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "2px 4px 2px 8px",
  borderRadius: "var(--radius-s)",
  background: "var(--bg-3)",
  fontFamily: "var(--font-mono)",
  fontSize: "var(--text-xs)",
  color: "var(--fg-1)",
};

const SUGGEST: React.CSSProperties = {
  border: "1px solid var(--line-1)",
  borderRadius: "var(--radius-s)",
  background: "transparent",
  color: "var(--fg-3)",
  cursor: "pointer",
  padding: "1px 6px",
  fontFamily: "var(--font-mono)",
  fontSize: 11,
};
