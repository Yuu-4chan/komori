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

/** The saved choices of Settings > General's Animations card. */
export interface AnimationPreferences extends Record<MotionSwitch, boolean> {
  /** Absent until the reader chooses: Komori then does as Windows' "Animation effects" does. */
  enabled?: boolean;
  turns: TurnStyle;
  books: BookStyle;
  /** How long an animation takes, in milliseconds. */
  duration: number;
}

/** Keep in step with `ANIMATION_DURATIONS` in `appearance_preferences.rs`. */
export const motionDuration = { min: 50, max: 1000, step: 10 } as const;

export const defaultAnimations: AnimationPreferences = {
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

/** The valid fields of `value`, each on its own. */
export function validAnimations(value: unknown): Partial<AnimationPreferences> {
  if (!value || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  const { books, duration, turns } = record;
  return {
    ...Object.fromEntries(
      ["enabled", ...switches].flatMap((key) =>
        typeof record[key] === "boolean" ? [[key, record[key]]] : [],
      ),
    ),
    ...(turnStyles.includes(turns) && { turns: turns as TurnStyle }),
    ...(bookStyles.includes(books) && { books: books as BookStyle }),
    ...(Number.isInteger(duration) &&
      (duration as number) >= motionDuration.min &&
      (duration as number) <= motionDuration.max && { duration: duration as number }),
  };
}

/** The phone draws its own motion, and a browser without View Transitions has none to offer. */
export const motionSupported =
  !isAndroid &&
  typeof document !== "undefined" &&
  typeof document.startViewTransition === "function";

const reducedMotionQuery = () => window.matchMedia?.("(prefers-reduced-motion: reduce)");

/** Whether Windows' "Animation effects" are off. */
export function reducedMotion(): boolean {
  return reducedMotionQuery()?.matches ?? false;
}

/** Calls `listener` when Windows' "Animation effects" are switched, until the returned stop. */
export function onReducedMotion(listener: () => void): () => void {
  const query = reducedMotionQuery();
  query?.addEventListener?.("change", listener);
  return () => query?.removeEventListener?.("change", listener);
}

/** What plays now. The code that animates runs outside React as well, so it is kept here. */
let settings = defaultAnimations;

const animating = () => motionSupported && (settings.enabled ?? !reducedMotion());

/** The stylesheet reads what is on from the root element; nothing there is no animation. */
function markRoot(): void {
  const root = document.documentElement;
  if (!animating()) {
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

/** Puts the saved choices to use, following Windows while the reader has not chosen. */
export function applyAnimations(next: AnimationPreferences): () => void {
  settings = next;
  markRoot();
  return motionSupported ? onReducedMotion(markRoot) : () => {};
}

export function motionSettings(): AnimationPreferences {
  return settings;
}

/** Whether one kind of animation plays. */
export function motionOn(kind: "turns" | "books" | MotionSwitch): boolean {
  if (!animating()) return false;
  return kind === "turns" || kind === "books" ? settings[kind] !== "none" : settings[kind];
}
