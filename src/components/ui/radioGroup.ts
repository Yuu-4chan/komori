import type { KeyboardEvent } from "react";

/**
 * Keyboard for a group of `role="radio"` buttons, as a radio group behaves: the group is one Tab
 * stop (the chosen radio), the arrows move to the next or previous radio and choose it (Right
 * is next, mirrored in a right-to-left interface; Down is next), Home and End the first and
 * last. Give each radio `tabIndex={radioTabIndex(checked)}`.
 */
export function radioGroupKeyDown(event: KeyboardEvent<HTMLElement>) {
  const radios = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)'),
  );
  const current = radios.indexOf(document.activeElement as HTMLElement);
  if (current < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
  const mirrored = getComputedStyle(event.currentTarget).direction === "rtl";
  const steps: Record<string, number> = {
    ArrowDown: 1,
    ArrowUp: -1,
    ArrowRight: mirrored ? -1 : 1,
    ArrowLeft: mirrored ? 1 : -1,
  };
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? radios.length - 1
        : event.key in steps
          ? (current + steps[event.key]! + radios.length) % radios.length
          : null;
  if (next === null) return;
  event.preventDefault();
  radios[next]?.focus();
  if (next !== current) radios[next]?.click();
}

/** A radio's place in the Tab order: only the chosen one is a stop. */
export function radioTabIndex(checked: boolean) {
  return checked ? 0 : -1;
}
