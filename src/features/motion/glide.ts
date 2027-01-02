import { useEffect, useRef } from "react";

import { wholeWheelSteps, wheelSteps } from "../reader/navigationInput";
import { motionOn, motionSettings, reducedMotion } from "./motionSettings";

/**
 * Spreads a scroll over the next frames, fast at first. It moves by steps rather than to a
 * place, so content that takes its length meanwhile never pulls it back.
 */
export class Glide {
  private rest = 0;
  private frame = 0;
  private last = 0;

  /** `move` scrolls by whole pixels and returns false once it cannot. */
  constructor(private move: (distance: number) => boolean) {}

  /** What is still to be scrolled. */
  get remaining(): number {
    return this.rest;
  }

  add(distance: number): void {
    // Turning back starts from here rather than from where the scroll was going.
    this.rest = this.rest * distance < 0 ? distance : this.rest + distance;
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  stop = (): void => {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.rest = 0;
  };

  private tick = (time: number): void => {
    // At least one frame's worth, and no leap after a stall.
    const elapsed = Math.min(50, Math.max(4, time - this.last));
    this.last = time;
    // An exponential approach is within 1% of its end after five time constants.
    const share = 1 - Math.exp((-5 * elapsed) / motionSettings().duration);
    const size = Math.min(
      Math.abs(this.rest),
      Math.max(1, Math.round(Math.abs(this.rest) * share)),
    );
    const step = Math.sign(this.rest) * size;
    this.rest -= step;
    if (!step || !this.move(step) || Math.abs(this.rest) < 0.5) return this.stop();
    this.frame = requestAnimationFrame(this.tick);
  };
}

interface BookScroll {
  scrollBy: (distance: number) => boolean;
  scrollWithin: (distance: number) => "scrolled" | "edge" | "unavailable";
  chapterEdge: (direction: "advance" | "retreat") => boolean;
}

/** A continuous book's wheel and arrow scrolling, gliding while that is on. */
export function useBookGlide(book: BookScroll): Pick<BookScroll, "scrollBy" | "scrollWithin"> {
  const latest = useRef(book);
  latest.current = book;
  const glide = useRef<Glide>(null);
  glide.current ??= new Glide((distance) => latest.current.scrollWithin(distance) === "scrolled");
  useEffect(() => () => glide.current?.stop(), []);

  const scrollWithin: BookScroll["scrollWithin"] = (distance) => {
    if (!distance || !motionOn("scrolling")) return book.scrollWithin(distance);
    // Scrolling by nothing tells whether the book scrolls now.
    if (book.scrollWithin(0) === "unavailable") return "unavailable";
    if (book.chapterEdge(distance > 0 ? "advance" : "retreat")) return "edge";
    glide.current?.add(distance);
    return "scrolled";
  };
  return {
    scrollWithin,
    scrollBy: (distance) => {
      const scrolled = scrollWithin(distance);
      // At a chapter's edge the book's own scroll turns to the next one.
      return scrolled === "edge" ? book.scrollBy(distance) : scrolled === "scrolled";
    },
  };
}

/** The element a wheel over `target` scrolls up or down, if the page may move it. */
function wheelTarget(target: EventTarget | null, distance: number): HTMLElement | null {
  for (let node = target as Element | null; node; node = node.parentElement) {
    if (!(node instanceof HTMLElement) || node.scrollHeight <= node.clientHeight) continue;
    const { overflowY, overscrollBehaviorY } = getComputedStyle(node);
    if (!/auto|scroll/.test(overflowY)) continue;
    const room =
      distance < 0
        ? node.scrollTop > 0
        : node.scrollTop < node.scrollHeight - node.clientHeight - 1;
    if (room) return node;
    if (overscrollBehaviorY !== "auto") return null;
  }
  return null;
}

/**
 * Glides the mouse wheel over Komori's own pages, lists and popups. The browser does so itself
 * unless Windows' animation effects are off. A touchpad's fine movement stays the browser's.
 */
export function glidePages(): () => void {
  let element: HTMLElement | null = null;
  const glide = new Glide((distance) => {
    if (!element?.isConnected) return false;
    const before = element.scrollTop;
    element.scrollTop += distance;
    return element.scrollTop !== before;
  });
  const wheel = (event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!motionOn("scrolling") || !reducedMotion()) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    if (wholeWheelSteps(wheelSteps(event.deltaY, event.deltaMode)) === null) return;
    const distance =
      event.deltaMode === 0 ? event.deltaY : wheelSteps(event.deltaY, event.deltaMode) * 100;
    const target = wheelTarget(event.target, distance);
    if (!target) return;
    event.preventDefault();
    if (target !== element) glide.stop();
    element = target;
    glide.add(distance);
  };
  // After every other listener, so one that takes the wheel for itself keeps it.
  window.addEventListener("wheel", wheel, { passive: false });
  return () => {
    window.removeEventListener("wheel", wheel);
    glide.stop();
  };
}
