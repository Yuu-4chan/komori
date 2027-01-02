import { useEffect, type RefObject } from "react";

import { motionOn, motionSettings, motionSupported } from "./motionSettings";
import { holdNextTurn, type HeldTurn } from "./transitions";

type Direction = "advance" | "retreat";

interface DragBook {
  host: RefObject<HTMLElement | null>;
  turnPage: (direction: Direction, onDone?: () => void) => boolean;
  pageTurns: {
    canAdvance: boolean;
    canRetreat: boolean;
    forwardArrow?: string;
    scrollAxis?: unknown;
  };
}

interface Drag {
  x: number;
  y: number;
  /** Set once the press has become a drag. */
  direction?: Direction;
  sign: number;
  share: number;
  /** Shares of the page per millisecond, lately. */
  speed: number;
  time: number;
  turn?: HeldTurn;
  released?: boolean;
}

/** How far a press moves before it drags the page. */
const START_PX = 8;
/** The share of a page, or the speed, from which a released page turns. */
const TURN_SHARE = 0.28;
const TURN_SPEED = 0.0012;
/** Around a character, still its text: a press between two lines begins a selection. */
const TEXT_MARGIN = 14;

let book: DragBook | null = null;
let drag: Drag | null = null;
let endedAt = -Infinity;

/** Whether a press lands beside the text, or on a picture, and not on something to press. */
function grabs(event: PointerEvent, document: Document): boolean {
  const target = event.target as Element | null;
  if (!target?.closest || target.closest("a, button, input, textarea, select, audio, video"))
    return false;
  if (document === window.document) return !!target.closest(".reader-viewport");
  if (target.closest("img, svg")) return true;
  const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  const node = caret?.offsetNode;
  if (!caret || node?.nodeType !== Node.TEXT_NODE) return true;
  const range = document.createRange();
  const length = (node as Text).length;
  range.setStart(node, Math.max(0, caret.offset - 1));
  range.setEnd(node, Math.min(length, caret.offset + 1));
  return ![...range.getClientRects()].some(
    (box) =>
      event.clientX > box.left - TEXT_MARGIN &&
      event.clientX < box.right + TEXT_MARGIN &&
      event.clientY > box.top - TEXT_MARGIN &&
      event.clientY < box.bottom + TEXT_MARGIN,
  );
}

/** Turn back the page that was only looked at, under the picture of the page it returns to. */
function turnBack(direction: Direction): Promise<void> {
  return new Promise((resolve) => {
    let tries = 0;
    // The Reader takes the next turn once it has drawn the last one.
    const attempt = () => {
      if (!book || tries++ > 60) return resolve();
      if (!book.turnPage(direction === "advance" ? "retreat" : "advance", resolve))
        requestAnimationFrame(attempt);
    };
    attempt();
  });
}

async function release(ended: Drag): Promise<void> {
  const { turn, direction } = ended;
  if (!turn || !direction) return;
  const turns = ended.share > TURN_SHARE ? ended.speed > -TURN_SPEED : ended.speed > TURN_SPEED;
  if (turns) await turn.finish();
  else await turn.undo(() => turnBack(direction));
}

function end(): void {
  const ended = drag;
  drag = null;
  if (!ended?.direction) return;
  endedAt = performance.now();
  ended.released = true;
  void release(ended);
}

function move(event: PointerEvent): void {
  if (!drag || !book) return;
  if (!(event.buttons & 1)) return end();
  const x = event.screenX - drag.x;
  if (!drag.direction) {
    if (Math.abs(x) < START_PX) return;
    // An up and down movement is no page's.
    if (Math.abs(x) < Math.abs(event.screenY - drag.y) * 1.5) {
      drag = null;
      return;
    }
    const { pageTurns } = book;
    const direction = x < 0 === (pageTurns.forwardArrow !== "ArrowLeft") ? "advance" : "retreat";
    if (!pageTurns[direction === "advance" ? "canAdvance" : "canRetreat"]) {
      drag = null;
      return;
    }
    const started = drag;
    started.direction = direction;
    started.sign = Math.sign(x);
    const held = holdNextTurn();
    if (!book.turnPage(direction)) {
      held.forget();
      drag = null;
      return;
    }
    void held.turn.then((turn) => {
      if (!turn) return;
      started.turn = turn;
      turn.to(started.share);
      if (started.released) void release(started);
    });
  }
  const width = book.host.current?.clientWidth || innerWidth;
  const share = Math.min(1, Math.max(0, (x * drag.sign) / width));
  const now = performance.now();
  const elapsed = Math.max(1, now - drag.time);
  drag.speed = drag.speed * 0.6 + ((share - drag.share) / elapsed) * 0.4;
  drag.share = share;
  drag.time = now;
  drag.turn?.to(share);
}

/** Let a document's pages be dragged: the Reader's own, or a section of the book's. */
export function dragPages(document: Document): () => void {
  if (!motionSupported) return () => {};
  const down = (event: PointerEvent) => {
    drag = null;
    if (!book || event.button !== 0 || event.pointerType === "touch") return;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!motionOn("drag") || motionSettings().turns === "none" || book.pageTurns.scrollAxis) return;
    if (!grabs(event, document)) return;
    drag = {
      x: event.screenX,
      y: event.screenY,
      sign: 1,
      share: 0,
      speed: 0,
      time: performance.now(),
    };
  };
  // A page being dragged selects nothing, and a picture on it is not picked up.
  const keep = (event: Event) => {
    if (drag) event.preventDefault();
  };
  const click = (event: MouseEvent) => {
    if (performance.now() - endedAt > 250) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", end, true);
  document.addEventListener("pointercancel", end, true);
  document.addEventListener("selectstart", keep, true);
  document.addEventListener("dragstart", keep, true);
  document.addEventListener("click", click, true);
  return () => {
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", end, true);
    document.removeEventListener("pointercancel", end, true);
    document.removeEventListener("selectstart", keep, true);
    document.removeEventListener("dragstart", keep, true);
    document.removeEventListener("click", click, true);
  };
}

/** Lets the open book's pages be dragged by their empty parts and pictures. */
export function usePageDrag(current: DragBook): void {
  useEffect(() => {
    book = current;
  });
  useEffect(() => {
    const stop = dragPages(document);
    return () => {
      stop();
      end();
      book = null;
    };
  }, []);
}
