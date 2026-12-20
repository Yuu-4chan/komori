import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import { useThemeScope } from "./themeScope";

export interface ContextMenuItem {
  label: string;
  icon?: ReactNode;
  tone?: "default" | "danger";
  disabled?: boolean;
  onSelect: () => void;
}

interface ContextMenuProps {
  label: string;
  items: ContextMenuItem[];
  onClose: () => void;
  position: { x: number; y: number } | null;
  /** Where the menu is placed; a modal dialog's own menus belong inside it. */
  container?: HTMLElement;
}

export function ContextMenu({ items, label, onClose, position, container }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const scope = useThemeScope();
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // An owner that renders again passes a new position object and close handler each time;
  // the open menu keeps its focus and listeners until it moves or closes.
  const open = position !== null;
  const x = position?.x ?? 0;
  const y = position?.y ?? 0;
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu || !open) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    const { width, height } = menu.getBoundingClientRect();
    const gutter = 8;
    // The menu opens toward the reading direction's end (leftward of the point when mirrored)
    // and below the point; where that side has no room it flips to the other side of the
    // point rather than covering it, and only a window too small for either is it pushed in.
    const fitsAfter = x + width <= window.innerWidth - gutter;
    const fitsBefore = x - width >= gutter;
    const start =
      document.documentElement.dir === "rtl"
        ? fitsBefore || !fitsAfter
          ? x - width
          : x
        : fitsAfter || !fitsBefore
          ? x
          : x - width;
    const top = y + height <= window.innerHeight - gutter || y - height < gutter ? y : y - height;
    menu.style.left = `${Math.max(gutter, Math.min(start, window.innerWidth - width - gutter))}px`;
    menu.style.top = `${Math.max(gutter, Math.min(top, window.innerHeight - height - gutter))}px`;
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [open, x, y]);

  useEffect(() => {
    if (!open) return;
    const onClose = () => closeRef.current();
    function handlePointerDown(event: MouseEvent) {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    }
    // The open menu owns Escape, the arrows, Home and End: taken before any other key handler,
    // Escape closes only the menu, never the surface behind it. Tab closes it and moves on
    // from where it was opened, as a menu button's menu does.
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Tab") {
        onClose();
        return;
      }
      if (!["Escape", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        onClose();
        return;
      }
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
      );
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
    // Focus moved elsewhere (a click on a focusable control, or code) leaves the menu behind.
    function handleFocusIn(event: FocusEvent) {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    }
    // A press in a book section's frame reaches only the frame; the window loses focus.
    function handleBlur() {
      onClose();
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("focusin", handleFocusIn);
    window.addEventListener("blur", handleBlur);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("blur", handleBlur);
      returnFocusRef.current?.focus();
      returnFocusRef.current = null;
    };
  }, [open, x, y]);

  if (!position) return null;

  return createPortal(
    <div
      aria-label={label}
      className="context-menu"
      ref={menuRef}
      role="menu"
      data-theme-scope={scope ? "" : undefined}
      style={{ ...scope, left: position.x, top: position.y }}
    >
      {items.map((item) => (
        <button
          className={item.tone === "danger" ? "context-menu__item--danger" : undefined}
          disabled={item.disabled}
          key={item.label}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
          role="menuitem"
          type="button"
        >
          {item.icon ? <span className="context-menu__icon">{item.icon}</span> : null}
          <span>{item.label}</span>
        </button>
      ))}
    </div>,
    container ?? document.body,
  );
}
