import { useEffect, useRef } from "react";

import { isAndroid } from "../../app/platform";
import { lookupQuery } from "./lookupPopup";
import {
  lookupTextAllowed,
  triggerEnabled,
  type LookupTrigger,
  type LookupTriggerPreferences,
} from "./lookupTriggers";
import type { ReaderRect } from "./renderer";
import { characterAtPoint, textFromCharacter, wordAt } from "./textSelection";

/** A lookup asked for from inside a popup: its text and where that text shows. */
export interface ChildLookupRequest {
  query: string;
  /** A scan's hyphenated-word part (see `ReaderSelection.part`). */
  part?: number;
  /** How a scan or selection asked for it; a headword kanji or link says nothing. */
  trigger?: LookupTrigger;
  rect: ReaderRect;
}

const tapSlop = 10;
const tapTime = 500;
// The popup's own controls, which a tap presses rather than looks up.
const tapControls = "a, button, summary, input, select, textarea, [role='button']";

/**
 * Looking text up from inside a popup (the lookup popup, or the Wikipedia card), as the book
 * does: a Shift press or a hover over a word, a selection, or a tap on the phone, each as its
 * trigger allows, in the parts `scannable` selects.
 */
export function usePopupScanning(
  root: { current: HTMLElement | null },
  scannable: string,
  onScan: ((request: ChildLookupRequest) => number | undefined) | undefined,
  settings: LookupTriggerPreferences,
  childId: number | undefined,
) {
  const latest = useRef({ onScan, settings, childId });
  latest.current = { onScan, settings, childId };
  const enabled = !!onScan;
  useEffect(() => {
    const element = root.current;
    if (!enabled || !element) return;
    let pointer: { x: number; y: number } | null = null;
    type Scanned = { node: Node; offset: number; part?: number };
    let scanned: Scanned | null = null;
    // The last scan and the child popup it opened: a Shift press over the word that child still
    // shows looks nothing up.
    let lastScan: (Scanned & { id: number }) | null = null;
    const same = (a: Scanned | null, b: Scanned) =>
      !!a && a.node === b.node && a.offset === b.offset && a.part === b.part;
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    const inside = (node: Node) =>
      Array.from(element.querySelectorAll(scannable)).some((part) => part.contains(node));
    let touch: { id: number; x: number; y: number; at: number } | null = null;
    const scan = (origin: "shift" | "hover" | "tap") => {
      const { onScan, settings } = latest.current;
      if (!pointer || !onScan || !triggerEnabled(settings, origin)) return;
      const { range, part, partRange } = wordAt(
        characterAtPoint(document, pointer.x, pointer.y),
        settings,
      );
      if (!range || !inside(range.startContainer)) return;
      const here = { node: range.startContainer, offset: range.startOffset, part };
      if (same(scanned, here)) return;
      scanned = here;
      if (origin === "shift" && same(lastScan, here) && lastScan!.id === latest.current.childId)
        return;
      // A hyphenated word's later part is read for the whole scan length (see `wordAt`).
      const query = lookupQuery(
        textFromCharacter(range, settings.readerPopupScanLength + (part ?? 0)).text,
      );
      if (!query || !lookupTextAllowed(settings, query)) return;
      const id = onScan({
        query,
        trigger: origin,
        ...(part !== undefined && part < [...query].length ? { part } : {}),
        rect: (partRange ?? range).getBoundingClientRect(),
      });
      lastScan = id === undefined ? null : { ...here, id };
    };
    const cancelHover = () => clearTimeout(hoverTimer);
    const move = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      cancelHover();
      if (event.buttons) return;
      const { settings } = latest.current;
      if (event.shiftKey && triggerEnabled(settings, "shift")) scan("shift");
      else if (triggerEnabled(settings, "hover")) {
        scanned = null;
        hoverTimer = setTimeout(() => scan("hover"), settings.readerPopupHoverDelay);
      } else scanned = null;
    };
    const leave = () => {
      pointer = null;
      scanned = null;
      cancelHover();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Shift" && !event.repeat && pointer) scan("shift");
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift") scanned = null;
    };
    const release = (event: PointerEvent) => {
      if (event.button !== 0) return;
      setTimeout(() => {
        const { onScan, settings } = latest.current;
        const selection = document.getSelection();
        if (!onScan || !selection || selection.isCollapsed || !selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (!triggerEnabled(settings, "pointer") || !inside(range.commonAncestorContainer)) return;
        const query = lookupQuery(selection.toString());
        if (query && lookupTextAllowed(settings, query))
          onScan({ query, trigger: "pointer", rect: range.getBoundingClientRect() });
      }, 0);
    };
    // A tap: a touch that stays within a few pixels and lifts soon, away from the popup's controls.
    const touchStart = (event: PointerEvent) => {
      touch =
        event.pointerType === "touch" && event.isPrimary
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp }
          : null;
    };
    const touchEnd = (event: PointerEvent) => {
      const start = touch;
      touch = null;
      if (!start || event.pointerId !== start.id || event.timeStamp - start.at > tapTime) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > tapSlop) return;
      if (event.target instanceof Element && event.target.closest(tapControls)) return;
      pointer = { x: event.clientX, y: event.clientY };
      scanned = null;
      scan("tap");
    };
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("pointerup", release);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", keyUp);
    if (isAndroid) {
      element.addEventListener("pointerdown", touchStart);
      element.addEventListener("pointerup", touchEnd);
    }
    return () => {
      cancelHover();
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("pointerup", release);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", keyUp);
      element.removeEventListener("pointerdown", touchStart);
      element.removeEventListener("pointerup", touchEnd);
    };
  }, [enabled, root, scannable]);
}
