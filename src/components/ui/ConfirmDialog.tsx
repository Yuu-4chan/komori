import { useI18n } from "../../i18n/i18n";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { DialogCaption } from "../layout/WindowControls";
import { useBackdropDismiss } from "./backdropDismiss";
import { Button } from "./Button";
import { themeScopeProps, useThemeScope } from "./themeScope";

interface ConfirmDialogProps {
  busy?: boolean;
  busyLabel?: string;
  /** The dismissing button's label; Cancel by default. */
  cancelLabel?: string;
  /** Shown below the description, for example the items an action affects. */
  children?: ReactNode;
  confirmDisabled?: boolean;
  confirmLabel: string;
  confirmTone?: "primary" | "danger";
  dialogRole?: "dialog" | "alertdialog";
  description?: string;
  error?: string | null;
  /** Opens with the confirming button focused, for an action Enter should take at once. */
  focusConfirm?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  open: boolean;
  /** Where focus returns on close, for an opener disabled while the dialog's content loads. */
  returnFocus?: HTMLElement | null;
  title: string;
  /** Wider, for a list; `large` fits long text in its fields. */
  wide?: boolean | "large";
}

export function ConfirmDialog({
  busy = false,
  busyLabel,
  cancelLabel,
  children,
  confirmDisabled = false,
  confirmLabel,
  confirmTone = "danger",
  dialogRole = "alertdialog",
  description,
  error,
  focusConfirm = false,
  onCancel,
  onConfirm,
  open,
  returnFocus,
  title,
  wide = false,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  const scope = useThemeScope();
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // The dialog Komori closed itself, whose queued `close` event is no Cancel: in dev, StrictMode
  // runs the effect's cleanup and then the effect again, so a dialog that mounts open would
  // otherwise cancel itself.
  const selfClosedRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const backdrop = useBackdropDismiss(() => {
    if (!busy) onCancel();
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    returnFocusRef.current = returnFocus ?? (document.activeElement as HTMLElement | null);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    // A field marked `data-dialog-focus` opens focused, a line field with its text selected
    // and a text area with the caret after its text; else Cancel.
    const field = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      "[data-dialog-focus]",
    );
    if (field) {
      field.focus();
      if (field.tagName === "TEXTAREA")
        field.setSelectionRange(field.value.length, field.value.length);
      else field.select();
    } else
      dialog
        .querySelector<HTMLButtonElement>(
          focusConfirm ? "[data-dialog-confirm]" : "[data-dialog-cancel]",
        )
        ?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === "function") {
        selfClosedRef.current = dialog;
        dialog.close();
      }
      returnFocusRef.current?.focus();
      returnFocusRef.current = null;
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <dialog
      aria-describedby={description ? descriptionId : undefined}
      aria-labelledby={titleId}
      className={
        wide === "large"
          ? "confirm-dialog confirm-dialog--large"
          : wide
            ? "confirm-dialog confirm-dialog--wide"
            : "confirm-dialog"
      }
      {...themeScopeProps(scope)}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      // Chromium may close a modal dialog itself after repeated Escapes (its close watcher), even
      // though Cancel was refused: while busy, open it again so its result can still show.
      onClose={(event) => {
        const dialog = event.currentTarget;
        if (selfClosedRef.current === dialog) {
          selfClosedRef.current = null;
          return;
        }
        if (!busy) onCancel();
        else if (typeof dialog.showModal === "function") dialog.showModal();
        else dialog.setAttribute("open", "");
      }}
      onClick={backdrop.onClick}
      onPointerDown={backdrop.onPointerDown}
      ref={dialogRef}
      role={dialogRole}
    >
      <DialogCaption />
      <div className="confirm-dialog__content">
        <h2 id={titleId}>{title}</h2>
        {description ? <p id={descriptionId}>{description}</p> : null}
        {children}
        {error ? (
          <p className="confirm-dialog__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="confirm-dialog__actions">
          <Button data-dialog-cancel disabled={busy} onClick={onCancel} tone="secondary">
            {cancelLabel ?? t("common.cancel")}
          </Button>
          <Button
            data-dialog-confirm
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
            tone={confirmTone}
          >
            {busy ? (busyLabel ?? t("common.working")) : confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
