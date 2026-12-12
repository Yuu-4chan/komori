import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * The behaviour of the toolbar menus that open below a button inside `wrapRef`, one at a time:
 * opening moves focus to the menu's checked choice (or its first item), arrows/Home/End move
 * between its items, Escape closes it and returns focus to what opened it, and Tab or a press
 * outside closes it. `open` names the open menu, or is null.
 */
export function useMenu<Name extends string>(wrapRef: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState<Name | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    const menu = wrapRef.current?.querySelector('[role="menu"]');
    (
      menu?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]') ??
      menu?.querySelector<HTMLButtonElement>("button")
    )?.focus();
  }, [open, wrapRef]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(null);
        returnFocus.current?.focus();
        return;
      }
      const menu = wrapRef.current?.querySelector('[role="menu"]');
      if (!menu?.contains(document.activeElement)) return;
      if (event.key === "Tab") {
        setOpen(null);
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>("button"));
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? buttons.length - 1
            : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, wrapRef]);

  return {
    open,
    toggle: (name: Name) => setOpen((current) => (current === name ? null : name)),
    /** Closes the menu after a choice, returning focus to what opened it. */
    choose: () => {
      setOpen(null);
      returnFocus.current?.focus();
    },
  };
}
