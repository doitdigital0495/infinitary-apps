import * as m from "@shared/i18n/messages.generated";
import { type ReactNode, useRef } from "react";
import { createPortal } from "react-dom";
import { useModalKeys } from "../design/core/modalKeys";

/** The same bounded, focus-contained aside at every entry point: first setup, Add and Edit. */
export function CustomApiDialog({
  children,
  label = m.accountsCustomApiDialogLabel(),
  onClose,
}: {
  children: ReactNode;
  label?: string;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useModalKeys(root, onClose);
  return createPortal(
    <div className="fm-custom-overlay">
      <div
        ref={root}
        className="fm-custom-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={label}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
