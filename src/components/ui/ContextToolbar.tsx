import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef } from "react";

import type { ContextMenuItem } from "./ContextMenu";
import { useThemeScope } from "./themeScope";

interface ContextToolbarProps {
  label: string;
  items: ContextMenuItem[];
  onClose: () => void;
  /**
   * The point it shows just above, centred: the pointer where the right-click happened, or the
   * selection's start when opened from the keyboard. `below` is where it goes instead when there
   * is no room above (the selection's foot; the point itself by default). `keyboard` says the
   * keyboard opened it, which focuses its first button; a right-click focuses the row itself, so
   * no button looks chosen until an arrow key picks one.
   */
  position: { x: number; y: number; below?: number; keyboard?: boolean } | null;
}

/** The gap between the toolbar and its point, and its least distance from the window's edges. */
const gap = 8;
const gutter = 8;

/**
 * A right-click toolbar: a row of icon buttons, each named by its tooltip and accessible name,
 * just above the pointer (below it without room), always inside the window. The arrow keys move
 * between buttons, Enter acts, and Escape, Tab, a press elsewhere, scrolling or leaving the window
 * close it, giving focus back. An action runs once: the toolbar closes before it runs.
 */
export function ContextToolbar({ items, label, onClose, position }: ContextToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const scope = useThemeScope();
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const open = position !== null;
  const x = position?.x ?? 0;
  const y = position?.y ?? 0;
  const below = position?.below ?? y;
  const keyboard = position?.keyboard ?? false;
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !open) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    const { width, height } = toolbar.getBoundingClientRect();
    const above = y - gap - height;
    const top = above >= gutter ? above : below + gap;
    toolbar.style.left = `${Math.max(gutter, Math.min(x - width / 2, window.innerWidth - width - gutter))}px`;
    toolbar.style.top = `${Math.max(gutter, Math.min(top, window.innerHeight - height - gutter))}px`;
    if (keyboard) toolbar.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    else toolbar.focus({ preventScroll: true });
  }, [open, x, y, below, keyboard]);

  useEffect(() => {
    if (!open) return;
    const close = () => closeRef.current();
    function handlePointerDown(event: MouseEvent) {
      if (!toolbarRef.current?.contains(event.target as Node)) close();
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Tab") {
        close();
        return;
      }
      const keys = ["Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        close();
        return;
      }
      const buttons = Array.from(
        toolbarRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
      );
      if (buttons.length === 0) return;
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      // The row mirrors in a right-to-left interface, and the arrows follow what they point at.
      const forward =
        event.key === "ArrowDown" ||
        event.key === (document.documentElement.dir === "rtl" ? "ArrowLeft" : "ArrowRight");
      const next =
        event.key === "Home" || (current < 0 && forward)
          ? 0
          : event.key === "End" || current < 0
            ? buttons.length - 1
            : (current + (forward ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
    function handleFocusIn(event: FocusEvent) {
      if (!toolbarRef.current?.contains(event.target as Node)) close();
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("focusin", handleFocusIn);
    window.addEventListener("blur", close);
    window.addEventListener("wheel", close, { capture: true, passive: true });
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("blur", close);
      window.removeEventListener("wheel", close, { capture: true });
      window.removeEventListener("resize", close);
      returnFocusRef.current?.focus();
      returnFocusRef.current = null;
    };
  }, [open, x, y, below]);

  if (!position) return null;

  return createPortal(
    <div
      aria-label={label}
      className="context-toolbar"
      ref={toolbarRef}
      role="toolbar"
      data-theme-scope={scope ? "" : undefined}
      style={{ ...scope, left: position.x, top: position.y }}
      tabIndex={-1}
    >
      {items.map((item) => (
        <button
          aria-label={item.label}
          className="context-toolbar__button"
          disabled={item.disabled}
          key={item.label}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
          title={item.label}
          type="button"
        >
          {item.icon}
        </button>
      ))}
    </div>,
    document.body,
  );
}
