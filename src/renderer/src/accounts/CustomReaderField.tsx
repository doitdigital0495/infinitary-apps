import { ALLOWANCE_READER_COMMAND_MAX } from "@shared/allowanceReader";
import * as m from "@shared/i18n/messages.generated";
import { useEffect } from "react";
import { focusWithRing } from "../design/focus";
import { readerFormatPage } from "../settings/AllowanceReaderSheet";
import { FormInput } from "./FormInput";

/**
 * When a card's reader button opened Edit with a draft command, land keyboard
 * focus on the reader field after CustomApiDialog's useModalKeys effect runs.
 */
export function useFocusReaderOnArrival(id: string, focus: boolean): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus once on arrival, never while typing.
  useEffect(() => {
    if (!focus) return;
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      const field = document.getElementById(`${id}-reader`);
      if (field instanceof HTMLElement) {
        field.scrollIntoView({ block: "nearest" });
        focusWithRing(field);
      }
    });
    return () => {
      live = false;
    };
  }, []);
}

/**
 * A custom connection's allowance reader, under its token command
 * (docs/custom-api.md, "An allowance reader"): the field, its hint and the
 * link to the JSON it prints.
 */
export function CustomReaderField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={`${id}-reader`}>
        {m.accountsCustomApiReader()}{" "}
        <span className="fm-custom-hint">{m.accountsCustomApiKeyOptional()}</span>
      </label>
      <FormInput
        id={`${id}-reader`}
        mono
        value={value}
        autoComplete="off"
        maxLength={ALLOWANCE_READER_COMMAND_MAX}
        data-custom-reader=""
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="fm-custom-hint">{m.accountsCustomApiReaderHint()}</span>
      <div>
        <button
          type="button"
          className="fm-custom-link"
          data-custom-reader-format=""
          onClick={() =>
            void window.infinitary.app.openExternal(readerFormatPage()).catch(() => {})
          }
        >
          {m.settingsReaderFormat()}
        </button>
      </div>
    </>
  );
}

/** What Save approves beside the token command: the reader exactly as it runs. */
export function CustomReaderApproval({ command }: { command: string }) {
  return (
    <div className="fm-custom-command-approval" data-custom-reader-approval>
      <p className="fm-custom-hint">{m.accountsCustomApiReaderApproval()}</p>
      <pre>{command}</pre>
    </div>
  );
}
