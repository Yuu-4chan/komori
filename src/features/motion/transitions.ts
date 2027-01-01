import { startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, type Location } from "react-router-dom";

import { navigationItems } from "../../app/navigation";
import type { ReaderScrollMetrics } from "../reader/renderer";
import { glidePages } from "./glide";
import { motionOn, motionSettings } from "./motionSettings";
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
  transition.ready.catch(noop);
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

/** Turn a page of a book, animated as the reader chose. */
export async function animateTurn(page: TurningPage, turn: () => Promise<void>): Promise<void> {
  const { host } = page;
  if (!host || !motionOn("turns")) return turn();
  stopCurrent();
  const before = page.metrics();
  host.style.viewTransitionName = "komori-page";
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
  );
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

/** Name a cover for its flight to or from the middle of the window. */
function nameCover(cover: HTMLElement | null): void {
  if (!cover) return;
  const box = cover.getBoundingClientRect();
  cover.style.viewTransitionName = "komori-cover";
  setVariables({
    "--motion-cover-x": `${innerWidth / 2 - (box.left + box.width / 2)}px`,
    "--motion-cover-y": `${innerHeight / 2 - (box.top + box.height / 2)}px`,
    "--motion-cover-scale": String((innerHeight * 0.8) / box.height),
  });
}

async function animateRoute(
  motion: RouteMotion,
  from: Location,
  to: Location,
  commit: () => Promise<void>,
): Promise<void> {
  stopCurrent();
  let cover: HTMLElement | null = null;
  if (motion === "open") nameCover((cover = coverOf(to)));
  if (motion === "page") {
    const inline = getComputedStyle(document.documentElement).direction === "rtl" ? -1 : 1;
    setVariables({ "--motion-x": `${(isForward(from, to) ? 32 : -32) * inline}px` });
  }
  await animate(
    motion,
    async () => {
      await commit();
      if (motion === "close") nameCover((cover = coverOf(from)));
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

  return held ? shown : location;
}
