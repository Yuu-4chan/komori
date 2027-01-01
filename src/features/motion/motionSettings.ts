import { useSyncExternalStore } from "react";

import { isAndroid } from "../../app/platform";

/** How a page of a book turns. */
export type TurnStyle = "slide" | "fade" | "none";

/** How a book opens from its card: as its page, as its cover, or by a plain fade. */
export type BookStyle = "page" | "cover" | "fade" | "none";

const turnStyles: readonly unknown[] = ["slide", "fade", "none"];
const bookStyles: readonly unknown[] = ["page", "cover", "fade", "none"];

/** The animations that are only on or off. */
const switches = [
  "drag",
  "scrolling",
  "pages",
  "covers",
  "cards",
  "popup",
  "statistics",
  "themes",
] as const;
export type MotionSwitch = (typeof switches)[number];

export interface MotionSettings extends Record<MotionSwitch, boolean> {
  enabled: boolean;
  turns: TurnStyle;
  books: BookStyle;
  /** How long an animation takes, in milliseconds. */
  duration: number;
}

export const motionDuration = { min: 50, max: 1000, step: 10 } as const;

/** Kept apart from the saved appearance record, so removing the experiment leaves no trace there. */
const KEY = "komori.motion-test";

/** The phone draws its own motion, and a browser without View Transitions has none to offer. */
export const motionSupported =
  !isAndroid &&
  typeof document !== "undefined" &&
  typeof document.startViewTransition === "function";

/** Whether Windows' "Animation effects" are off. */
export function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function defaults(): MotionSettings {
  return {
    // Until the reader chooses, Komori does as Windows does.
    enabled: !reducedMotion(),
    turns: "slide",
    books: "page",
    drag: true,
    scrolling: true,
    pages: true,
    covers: true,
    cards: true,
    popup: true,
    statistics: true,
    themes: true,
    duration: 220,
  };
}

export function readMotionSettings(text: string | null): MotionSettings {
  const base = defaults();
  let saved: Partial<Record<keyof MotionSettings, unknown>> = {};
  try {
    saved = (JSON.parse(text ?? "{}") as typeof saved | null) ?? {};
  } catch {
    // An unreadable record is as none.
  }
  const flag = (key: "enabled" | MotionSwitch) =>
    typeof saved[key] === "boolean" ? saved[key] : base[key];
  const { books, duration, turns } = saved;
  return {
    ...base,
    ...Object.fromEntries(switches.map((key) => [key, flag(key)])),
    enabled: flag("enabled"),
    turns: turnStyles.includes(turns) ? (turns as TurnStyle) : base.turns,
    books: bookStyles.includes(books) ? (books as BookStyle) : base.books,
    duration:
      typeof duration === "number" && Number.isFinite(duration)
        ? Math.min(motionDuration.max, Math.max(motionDuration.min, Math.round(duration)))
        : base.duration,
  };
}

function load(): MotionSettings {
  try {
    return readMotionSettings(localStorage.getItem(KEY));
  } catch {
    return readMotionSettings(null);
  }
}

let settings = load();
const listeners = new Set<() => void>();

/** The stylesheet reads what is on from the root element; nothing there is as before. */
function apply(): void {
  const root = document.documentElement;
  if (!motionSupported || !settings.enabled) {
    root.removeAttribute("data-motion");
    root.style.removeProperty("--motion-duration");
    return;
  }
  const on = switches.filter((key) => settings[key]);
  root.setAttribute(
    "data-motion",
    ["on", ...(settings.books === "none" ? [] : ["books"]), ...on].join(" "),
  );
  root.style.setProperty("--motion-duration", `${settings.duration}ms`);
}
apply();

export function motionSettings(): MotionSettings {
  return settings;
}

/** Whether one kind of animation plays. */
export function motionOn(kind: "turns" | "books" | MotionSwitch): boolean {
  if (!motionSupported || !settings.enabled) return false;
  return kind === "turns" || kind === "books" ? settings[kind] !== "none" : settings[kind];
}

export function updateMotionSettings(change: Partial<MotionSettings>): void {
  settings = { ...settings, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // It still holds until Komori closes.
  }
  apply();
  for (const listener of listeners) listener();
}

export function useMotionSettings(): MotionSettings {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, motionSettings);
}
