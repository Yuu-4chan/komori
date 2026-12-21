import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { themeScopeProps, useThemeScope } from "../components/ui/themeScope";
import { useBackCloser } from "./system";

interface MobileSheetProps {
  open: boolean;
  /** Kept open but out of sight, such as under what was opened from it. */
  hidden?: boolean;
  onClose: () => void;
  label: string;
  className?: string;
  children: ReactNode;
}

// How many sheets are open; while any is, the page under them keeps still.
let openSheets = 0;

// The layers of the sheets in sight, oldest first. Everything under the latest is inert.
const shownLayers: HTMLElement[] = [];
// What `inertUnder` made inert, which it alone gives back.
let madeInert: Element[] = [];

/**
 * Makes the page and the sheets under the latest sheet in sight inert, as a modal dialog does,
 * so neither a tap that gets through nor TalkBack reaches them. What opened after that sheet,
 * such as a confirmation from it, stays as it is.
 */
function inertUnder() {
  for (const element of madeInert) element.removeAttribute("inert");
  madeInert = [];
  const top = shownLayers.at(-1);
  if (!top) return;
  for (const element of Array.from(document.body.children)) {
    if (element === top) break;
    if (element.hasAttribute("inert") || element.tagName === "SCRIPT") continue;
    element.setAttribute("inert", "");
    madeInert.push(element);
  }
  for (const layer of shownLayers)
    if (layer !== top && !layer.hasAttribute("inert")) {
      layer.setAttribute("inert", "");
      madeInert.push(layer);
    }
}

/**
 * A sheet rising from the bottom of the phone over a dimmed page. Tapping the page or Back
 * closes it, as does swiping the sheet down from its top (from anywhere in it while what is under
 * the finger is scrolled to its top). While it is open the page under it keeps still, however
 * the sheet is swiped, and is inert. It takes the focus as it opens and gives it back to what
 * had it as it closes.
 */
export function MobileSheet({
  open,
  hidden,
  onClose,
  label,
  className,
  children,
}: MobileSheetProps) {
  const shown = open && !hidden;
  // A sheet the Reader opens wears the Reader theme's colors, as the PC's sidebar does.
  const scope = useThemeScope();
  useBackCloser(shown, onClose);
  const sheet = useRef<HTMLElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // What had the focus as the sheet opened, to which it goes back as the sheet closes.
  const opener = useRef<HTMLElement | null>(null);
  // Declared first, so the page is no longer inert when the focus goes back to it.
  useLayoutEffect(() => {
    const element = layer.current;
    if (!shown || !element) return;
    const focused = document.activeElement;
    if (!opener.current && focused instanceof HTMLElement && !element.contains(focused))
      opener.current = focused;
    shownLayers.push(element);
    inertUnder();
    if (!element.contains(document.activeElement)) sheet.current?.focus({ preventScroll: true });
    return () => {
      const index = shownLayers.lastIndexOf(element);
      if (index >= 0) shownLayers.splice(index, 1);
      inertUnder();
    };
  }, [shown]);
  useLayoutEffect(() => {
    if (!open) return;
    return () => {
      const back = opener.current;
      opener.current = null;
      if (back?.isConnected && !back.closest("[inert]")) back.focus({ preventScroll: true });
    };
  }, [open]);
  useEffect(() => {
    const element = sheet.current;
    if (!open || !element) return;
    return dragToClose(element, () => close.current());
  }, [open]);
  useEffect(() => {
    if (!open) return;
    openSheets += 1;
    document.documentElement.dataset.sheetOpen = "";
    return () => {
      openSheets -= 1;
      if (!openSheets) delete document.documentElement.dataset.sheetOpen;
    };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div
      className="mobile-sheet-layer"
      hidden={hidden}
      ref={layer}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        aria-label={label}
        aria-modal="true"
        className={["mobile-sheet", className].filter(Boolean).join(" ")}
        ref={sheet}
        role="dialog"
        tabIndex={-1}
        {...themeScopeProps(scope)}
      >
        <span aria-hidden="true" className="mobile-sheet__handle" />
        {children}
      </section>
    </div>,
    document.body,
  );
}

/** How far a finger moves before a touch is a swipe, in CSS pixels. */
const SLOP = 10;

/**
 * Lets the sheet follow a finger swiping down and closes it past a quarter of its height (at
 * most 120px) or on a quick flick; a shorter swipe returns it. A swipe starts only where nothing
 * between the finger and the sheet is scrolled down, so lists still scroll back up first.
 */
function dragToClose(sheet: HTMLElement, close: () => void) {
  let start: { x: number; y: number; at: number } | null = null;
  let dragging = false;
  let offset = 0;
  const scrolledDown = (target: EventTarget | null) => {
    for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
      if (node.scrollTop > 0) return true;
      if (node === sheet) break;
    }
    return false;
  };
  const settle = (closing: boolean) => {
    dragging = false;
    start = null;
    sheet.style.transition = closing ? "" : "transform 160ms ease-out";
    if (closing) close();
    // A sheet still open (its owner kept it) slides back.
    requestAnimationFrame(() => {
      sheet.style.transform = "";
    });
    offset = 0;
  };
  const touchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    start =
      event.touches.length === 1 && touch && !scrolledDown(event.target)
        ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp }
        : null;
  };
  const touchMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!start || !touch) return;
    const down = touch.clientY - start.y;
    if (!dragging) {
      const across = Math.abs(touch.clientX - start.x);
      if (down > SLOP && down > across) {
        dragging = true;
        sheet.style.transition = "none";
      } else if (across > SLOP || down < -SLOP) {
        start = null;
        return;
      } else return;
    }
    if (event.cancelable) event.preventDefault();
    offset = Math.max(0, down - SLOP);
    sheet.style.transform = `translateY(${offset}px)`;
  };
  const touchEnd = (event: TouchEvent) => {
    if (!dragging || !start) {
      start = null;
      return;
    }
    const speed = offset / Math.max(1, event.timeStamp - start.at);
    settle(offset > Math.min(120, sheet.offsetHeight / 4) || (offset > 24 && speed > 0.6));
  };
  const touchCancel = () => {
    if (dragging) settle(false);
    start = null;
  };
  sheet.addEventListener("touchstart", touchStart, { passive: true });
  sheet.addEventListener("touchmove", touchMove, { passive: false });
  sheet.addEventListener("touchend", touchEnd);
  sheet.addEventListener("touchcancel", touchCancel);
  return () => {
    sheet.removeEventListener("touchstart", touchStart);
    sheet.removeEventListener("touchmove", touchMove);
    sheet.removeEventListener("touchend", touchEnd);
    sheet.removeEventListener("touchcancel", touchCancel);
  };
}
