import { useLayoutEffect } from "react";

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface ShownLookup {
  id: number;
  rect?: Box;
  placement: { left: number; top: number; width: number; height: number };
}

/** The point of a popup nearest to the word it is for, on each axis, for it to grow from. */
export function popupOrigin(
  word: Box,
  popup: { left: number; top: number; width: number; height: number },
): string {
  const near = (at: number, start: number, size: number) =>
    at <= start ? "0%" : at >= start + size ? "100%" : `${Math.round(at - start)}px`;
  const x = near((word.left + word.right) / 2, popup.left, popup.width);
  const y = near((word.top + word.bottom) / 2, popup.top, popup.height);
  return `${x} ${y}`;
}

/** Has the book's lookup popup grow out of the word it looks up. */
export function usePopupOrigin(lookup: ShownLookup | null | undefined): void {
  useLayoutEffect(() => {
    const popup = document.querySelector<HTMLElement>(".reader-shell .reader-lookup");
    const parent = popup?.offsetParent?.getBoundingClientRect();
    if (!popup || !parent || !lookup?.rect) return;
    const { rect, placement } = lookup;
    const origin = popupOrigin(rect, {
      ...placement,
      left: placement.left + parent.left,
      top: placement.top + parent.top,
    });
    popup.style.setProperty("--motion-origin", origin);
  }, [lookup]);
}
