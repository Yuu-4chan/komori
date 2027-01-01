import { startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLocation, type Location } from "react-router-dom";

import { navigationItems } from "../../app/navigation";
import type { ReaderScrollMetrics } from "../reader/renderer";
import { glidePages } from "./glide";
import { animateLibrary } from "./library";
import { countNumbers } from "./numbers";
import { motionOn, motionSettings, motionSupported } from "./motionSettings";
import "./motion.css";

/*
 * Every animation here is a View Transition: the browser moves pictures of the old and the new
 * screen over the real one, which has already changed. Nothing in a book is moved or measured
 * mid-way, so lookups, notes and the reading position never see an animation.
 */

const noop = () => {};

let stopCurrent = noop;

/** Run `update` with its change animated as `kind`; a newer one ends this one at once. */
async function animate(
  kind: string,
  update: () => Promise<void>,
  cleanup: () => void = noop,
  /** Called as the animation would start, or with null where there is none. */
  started: (running: Animation[] | null) => void = noop,
): Promise<void> {
  const root = document.documentElement;
  const transition = document.startViewTransition(update);
  const stop = () => {
    if (stopCurrent !== stop) return;
    stopCurrent = noop;
    delete root.dataset.motionKind;
    cleanup();
    transition.skipTransition();
  };
  stopCurrent = stop;
  // The old screen is captured at the next frame, so this still names its parts.
  root.dataset.motionKind = kind;
  // A skipped transition rejects `ready`; the change itself is made all the same.
  transition.ready.then(
    () =>
      started(
        document
          .getAnimations()
          .filter(({ effect }) =>
            (effect as KeyframeEffect | null)?.pseudoElement?.startsWith("::view-transition"),
          ),
      ),
    () => started(null),
  );
  transition.finished.then(stop, stop);
  await transition.updateCallbackDone;
}

function setVariables(values: Record<string, string>): void {
  for (const [name, value] of Object.entries(values))
    document.documentElement.style.setProperty(name, value);
}

export interface TurningPage {
  host: HTMLElement | null;
  direction: "advance" | "retreat";
  /** Whether the book reads from right to left. */
  reversed: boolean;
  metrics: () => ReaderScrollMetrics | null | undefined;
}

/**
 * How far, as parts of the reading area, the new page comes in from: a whole page, or only what
 * a scrolling book moved by, so that the lines in both pictures stay together.
 */
export function turnOffset(
  direction: TurningPage["direction"],
  reversed: boolean,
  before: ReaderScrollMetrics | null | undefined,
  after: ReaderScrollMetrics | null | undefined,
): { x: number; y: number } {
  const sign = direction === "advance" ? 1 : -1;
  const moved = before && after ? ((after.position - before.position) * sign) / after.visible : 0;
  const share = sign * (moved > 0 && moved < 1 ? moved : 1);
  if (after?.axis === "vertical") return { x: 0, y: share };
  return { x: (after?.reversed ?? reversed) ? -share : share, y: 0 };
}

/**
 * What the old page leaves out: the lines the new one shows too, which would otherwise be drawn
 * twice, and bolder, while both move.
 */
export function sharedPart({ x, y }: { x: number; y: number }): string {
  const share = `${Math.round((1 - Math.abs(x || y)) * 1e4) / 100}%`;
  if (y) return y > 0 ? `inset(0 0 ${share} 0)` : `inset(${share} 0 0 0)`;
  return x > 0 ? `inset(0 ${share} 0 0)` : `inset(0 0 0 ${share})`;
}

/** A turn that follows the pointer: its page is turned already, under a picture held part-way. */
export interface HeldTurn {
  to: (share: number) => void;
  /** Let the page fall where it was going. */
  finish: () => Promise<void>;
  /** Let it fall back, then have `turnBack` return the book to the old page under it. */
  undo: (turnBack: () => Promise<void>) => Promise<void>;
}

let hold: ((turn: HeldTurn | null) => void) | null = null;
/** Whether the next turn shows nothing of itself, as it only undoes a held one. */
let quiet = false;

/** Have the next page turn wait for the pointer rather than play. */
export function holdNextTurn(): { turn: Promise<HeldTurn | null>; forget: () => void } {
  const turn = new Promise<HeldTurn | null>((resolve) => (hold = resolve));
  return {
    turn,
    forget: () => {
      hold?.(null);
      hold = null;
    },
  };
}

function heldTurn(running: Animation[]): HeldTurn {
  const stop = stopCurrent;
  const length = Math.max(...running.map(({ effect }) => Number(effect?.getTiming().duration)));
  let shown = 0;
  const to = (share: number) => {
    shown = share;
    // Just short of its end, where the browser would take the pictures away.
    for (const animation of running) animation.currentTime = Math.min(share, 0.999) * length;
  };
  for (const animation of running) animation.pause();
  to(0);
  const fall = (target: number) =>
    new Promise<void>((resolve) => {
      let last = performance.now();
      const step = (time: number) => {
        const elapsed = Math.min(50, Math.max(4, time - last));
        last = time;
        const next =
          target + (shown - target) * Math.exp((-5 * elapsed) / motionSettings().duration);
        if (Math.abs(next - target) < 0.004) {
          to(target);
          return resolve();
        }
        to(next);
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  return {
    to,
    finish: async () => {
      await fall(1);
      stop();
    },
    undo: async (turnBack) => {
      await fall(0);
      quiet = true;
      await turnBack();
      quiet = false;
      stop();
    },
  };
}

/** The color of the book's paper, for the picture of a book as it opens and closes. */
function paperOf(element: HTMLElement | null): string {
  const color = element && getComputedStyle(element).getPropertyValue("--reader-page").trim();
  return color || "transparent";
}

/** Turn a page of a book, animated as the reader chose. */
export async function animateTurn(page: TurningPage, turn: () => Promise<void>): Promise<void> {
  const { host } = page;
  if (quiet) return turn();
  const held = hold;
  hold = null;
  if (!host || !motionOn("turns")) {
    held?.(null);
    return turn();
  }
  stopCurrent();
  const before = page.metrics();
  host.style.viewTransitionName = "komori-page";
  setVariables({ "--motion-turn-ease": held ? "linear" : "cubic-bezier(0.22, 0.8, 0.3, 1)" });
  await animate(
    `turn-${motionSettings().turns}`,
    async () => {
      await turn();
      const offset = turnOffset(page.direction, page.reversed, before, page.metrics());
      setVariables({
        "--motion-x": `${offset.x * 100}%`,
        "--motion-y": `${offset.y * 100}%`,
        "--motion-shared": sharedPart(offset),
      });
    },
    () => host.style.removeProperty("view-transition-name"),
    held ? (running) => held(running?.length ? heldTurn(running) : null) : undefined,
  );
}

/** How long the open book may take to put on a new theme with the rest of the screen. */
const REPAINT_MS = 40;

/** Change a theme, the old colors fading into the new ones. */
export function crossfade(change: () => void): void {
  if (!motionOn("themes")) return change();
  stopCurrent();
  void animate("theme", async () => {
    flushSync(change);
    await new Promise((resolve) => setTimeout(resolve, REPAINT_MS));
  });
}

type RouteMotion = "open" | "close" | "page";

const isReader = (path: string) => /^\/reader(\/|$)/.test(path);
/** The pages from the dock's first to Settings, which sits apart at its end. */
const order = [...navigationItems.map(({ path }) => path), "/settings"];
const groupOf = ({ search }: Pick<Location, "search">) => new URLSearchParams(search).get("group");

/** The animation that leads from one address to another, if any. */
export function routeMotion(
  from: Pick<Location, "pathname" | "search">,
  to: Pick<Location, "pathname" | "search">,
): RouteMotion | null {
  const leaving = order.includes(from.pathname);
  const entering = order.includes(to.pathname);
  if (leaving && isReader(to.pathname)) return "open";
  if (isReader(from.pathname) && entering) return "close";
  if (!leaving || !entering) return null;
  return from.pathname !== to.pathname || groupOf(from) !== groupOf(to) ? "page" : null;
}

/** Whether a page lies further along than another: to the dock's right, or inside a group. */
export function isForward(
  from: Pick<Location, "pathname" | "search">,
  to: Pick<Location, "pathname" | "search">,
): boolean {
  const step = order.indexOf(to.pathname) - order.indexOf(from.pathname);
  return step ? step > 0 : groupOf(to) !== null;
}

/** The cover in view of the book an address opens: the one just chosen, where it shows twice. */
function coverOf({ pathname }: Location): HTMLElement | null {
  const id = decodeURIComponent(pathname.split("/")[2] ?? "");
  if (!id) return null;
  const cards = [
    ...document.querySelectorAll<HTMLElement>(`[data-catalog-id="${CSS.escape(id)}"]`),
  ];
  const covers = cards
    .sort(
      (a, b) =>
        Number(b.contains(document.activeElement)) - Number(a.contains(document.activeElement)),
    )
    .map((card) => card.querySelector<HTMLElement>(".library-book__cover"));
  return (
    covers.find((cover) => {
      const box = cover?.getBoundingClientRect();
      return (
        box?.height &&
        box.bottom > 0 &&
        box.top < innerHeight &&
        box.right > 0 &&
        box.left < innerWidth
      );
    }) ?? null
  );
}

async function animateRoute(
  motion: RouteMotion,
  from: Location,
  to: Location,
  commit: () => Promise<void>,
): Promise<void> {
  stopCurrent();
  let cover: HTMLElement | null = null;
  let kind: string = motion;
  const setPaper = () =>
    setVariables({ "--motion-paper": paperOf(document.querySelector(".reader-shell")) });
  if (motion !== "page") {
    // The cover and the book share a name, so the browser grows one into the other. A book
    // without its card in view has nothing to grow from, and comes and goes on its own.
    const { books } = motionSettings();
    if (motion === "open" && books !== "fade") cover = coverOf(to);
    if (cover) cover.style.viewTransitionName = "komori-book";
    kind = `${motion}-${motion === "open" && books !== "fade" && !cover ? "alone" : books}`;
    if (motion === "close") setPaper();
  }
  if (motion === "page") {
    const inline = getComputedStyle(document.documentElement).direction === "rtl" ? -1 : 1;
    setVariables({ "--motion-x": `${(isForward(from, to) ? 32 : -32) * inline}px` });
  }
  await animate(
    kind,
    async () => {
      await commit();
      if (motion === "open") setPaper();
      if (motion !== "close" || kind === "close-fade") return;
      cover = coverOf(from);
      if (cover) cover.style.viewTransitionName = "komori-book";
      else if (document.documentElement.dataset.motionKind === kind)
        document.documentElement.dataset.motionKind = "close-alone";
    },
    () => cover?.style.removeProperty("view-transition-name"),
  );
}

/** The longest the old screen is held for a new one that is slow to render. */
const COMMIT_MS = 500;

/**
 * The address whose page shows. It follows the router's at once, except where the change is
 * animated: then the old page stays until the browser has its picture, a frame or two later.
 */
export function useMotion(): Location {
  const location = useLocation();
  const [shown, setShown] = useState(location);
  const latest = useRef({ location, shown });
  const committed = useRef(noop);
  const motion = shown === location ? null : routeMotion(shown, location);
  const held = motion !== null && motionOn(motion === "page" ? "pages" : "books");
  if (shown !== location && !held) setShown(location);

  useEffect(glidePages, []);

  useLayoutEffect(() => {
    latest.current = { location, shown };
    committed.current();
  }, [location, shown]);

  useLayoutEffect(() => {
    if (!held) return;
    const from = latest.current.shown;
    const commit = () =>
      new Promise<void>((resolve) => {
        const done = () => {
          if (latest.current.shown !== latest.current.location) return;
          committed.current = noop;
          resolve();
        };
        committed.current = done;
        setTimeout(resolve, COMMIT_MS);
        done();
        // As the router's own changes are, so a page still loading never shows a blank one.
        startTransition(() => setShown(latest.current.location));
      });
    void (async () => {
      // Loaded before the screen is held, which the first book opened would otherwise prolong.
      if (motion === "open") await import("../../pages/ReaderPage").catch(noop);
      if (latest.current.location === location) await animateRoute(motion!, from, location, commit);
    })();
  }, [held, motion, location]);

  const { pathname } = held ? shown : location;
  useEffect(() => {
    const content = document.getElementById("main-content");
    if (!content || !motionSupported) return;
    if (pathname === "/library") return animateLibrary(content);
    if (pathname === "/statistics") return countNumbers(content);
  }, [pathname]);

  return held ? shown : location;
}
