"use client";

import { createContext, useContext, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "./Icons";

// A modal makes the page-level notice inert. Announce new failures in the
// active sheet, without repeating a message left over from a previous action.
export const ActionError = createContext<{ text: string } | null>(null);

export function ActionDialog({ title, closeLabel, busy, onDismiss, children, hasInlineError = false }: {
  title: string;
  closeLabel: string;
  busy: boolean;
  onDismiss: () => void;
  children: ReactNode;
  hasInlineError?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const error = useContext(ActionError);
  const initialError = useRef(error);

  useLayoutEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    element.showModal();
    element.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
    return () => {
      element.close();
      // After a successful action the original ticket button may be gone.
      if (!(trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(":disabled"))) {
        document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
      }
    };
  }, []);

  return (
    <dialog ref={dialog} className="modal-backdrop" aria-labelledby={id} aria-busy={busy}
      onCancel={event => {
        event.preventDefault();
        if (!busy) onDismiss();
      }}>
      <div className="modal-sheet">
        <div className="modal-header">
          <h2 id={id} className="display" style={{ fontSize: 17, margin: 0 }}>{title}</h2>
          <button type="button" className="dialog-close" aria-label={closeLabel} disabled={busy} onClick={onDismiss}>
            <CloseIcon size={20} />
          </button>
        </div>
        <div className="modal-body">
          {children}
          {!hasInlineError && error && error !== initialError.current && <p role="alert">{error.text}</p>}
        </div>
      </div>
    </dialog>
  );
}
