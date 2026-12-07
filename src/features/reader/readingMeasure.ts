import { isUnreadElement } from "./hiddenText";
import type { ReaderProgressUnit } from "./renderer";

/** A DOM point: a text node and character offset, or an element and child index. */
export interface TextPoint {
  node: Node;
  offset: number;
}

const letterOrNumber = /[\p{L}\p{N}]/gu;
const word = /[\p{L}\p{N}\p{M}]+(?:['’\-‐][\p{L}\p{N}\p{M}]+)*/gu;
/**
 * Runs of scripts written without spaces between words (Thai, Lao, Khmer, Myanmar), whose
 * words a dictionary finds. Native code (`src-tauri/src/epub/details.rs`) uses the same ranges.
 */
const spaceless =
  /[\u0E00-\u0E7F\u0E80-\u0EFF\u1000-\u109F\u1780-\u17FF\u19E0-\u19FF\uA9E0-\uA9FF\uAA60-\uAA7F]+/gu;
let wordSegmenter: Intl.Segmenter | undefined;
/**
 * Elements whose start or end ends a word, as a line break or block does on the page; other
 * tags (such as a drop capital's `span`) leave a word whole. Native code uses the same list.
 */
const wordBreakingElements = new Set(
  (
    "address article aside blockquote body br caption dd details dialog div dl dt fieldset " +
    "figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li main " +
    "nav ol p pre section summary table tbody td tfoot th thead tr ul"
  ).split(" "),
);
const cjkLetter = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu;
const letter = /\p{L}/gu;

/**
 * The text a reader reads in a section body, optionally only up to a point: every text
 * node except ruby annotations such as furigana (`rt`) and text the reader cannot see
 * (`hiddenText.ts`), with a line break where a block or line break separates two of them.
 */
export function readableText(document: Document, until?: TextPoint): string {
  const body = document.body;
  if (!body) return "";
  let boundary: Range | undefined;
  if (until) {
    if (!body.contains(until.node)) return "";
    boundary = document.createRange();
    boundary.setStart(until.node, until.offset);
  }
  let text = "";
  const breaks = wordBreaks(body);
  for (let node = breaks.next(); node; node = breaks.next()) {
    const data = node.data;
    if (boundary) {
      if (node === until?.node) {
        if (!isUnread(node)) text += breaks.separator() + data.slice(0, until.offset);
        break;
      }
      // A text node that starts at or after the point is past it.
      if (boundary.comparePoint(node, 0) >= 0) break;
    }
    if (!isUnread(node)) text += breaks.separator() + data;
  }
  return text;
}

/**
 * Walks a body's text nodes in order; `separator()` then answers "\n" when an element that
 * ends a word starts or ends between the last read text node and this one, else "".
 */
function wordBreaks(body: HTMLElement) {
  const walker = body.ownerDocument.createTreeWalker(
    body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  let previous: Text | null = null;
  let current: Text | null = null;
  let crossed = false;
  return {
    next(): Text | null {
      if (current && !isUnread(current)) {
        previous = current;
        crossed = false;
      }
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) return (current = node as Text);
        if (wordBreakingElements.has((node as Element).localName)) crossed = true;
      }
      return (current = null);
    },
    separator(): string {
      if (!previous || !current) return "";
      if (crossed) return "\n";
      // An element that ends a word closed after the previous text.
      for (let element = previous.parentElement; element; element = element.parentElement) {
        if (element.contains(current)) break;
        if (wordBreakingElements.has(element.localName)) return "\n";
      }
      return "";
    },
  };
}

/** A section's readable text, with where each text node starts in it. */
interface ReadableIndex {
  body: HTMLElement;
  text: string;
  /** The body's text nodes in document order. */
  nodes: Text[];
  starts: Map<Node, number>;
  /** Units of the whole text, once counted. */
  total: Partial<Record<ReaderProgressUnit, number>>;
  /** Units counted before points, by node, then unit and offset. */
  counted: Map<Node, Map<string, number>>;
  changed: boolean;
  changes: MutationObserver;
}

const readableIndexes = new WeakMap<Document, ReadableIndex>();

/** The units of a section's readable text, as counted from readableText. */
export function readableUnits(document: Document, unit: ReaderProgressUnit): number {
  const index = currentIndex(document);
  if (!index) return 0;
  return (index.total[unit] ??= countUnits(index.text, unit));
}

/**
 * The units of readable text before a point, as counted from readableText up to it. A
 * displayed section's text is read once and kept until it changes, so counting before
 * each page edge does not walk the whole section again.
 */
export function readableUnitsBefore(
  document: Document,
  point: TextPoint,
  unit: ReaderProgressUnit,
): number {
  const index = document.body?.contains(point.node) && currentIndex(document);
  if (!index) return 0;
  let counted = index.counted.get(point.node);
  if (!counted) index.counted.set(point.node, (counted = new Map()));
  const key = `${unit} ${point.offset}`;
  let units = counted.get(key);
  if (units === undefined) {
    units = countUnits(index.text.slice(0, readableEnd(index, document, point)), unit);
    counted.set(key, units);
  }
  return units;
}

function currentIndex(document: Document): ReadableIndex | undefined {
  const body = document.body;
  if (!body) return undefined;
  let index = readableIndexes.get(document);
  if (!index || index.body !== body || index.changed || index.changes.takeRecords().length) {
    index?.changes.disconnect();
    index = indexReadableText(document, body);
    readableIndexes.set(document, index);
  }
  return index;
}

function indexReadableText(document: Document, body: HTMLElement): ReadableIndex {
  const nodes: Text[] = [];
  const starts = new Map<Node, number>();
  let text = "";
  const breaks = wordBreaks(body);
  for (let node = breaks.next(); node; node = breaks.next()) {
    nodes.push(node);
    if (!isUnread(node)) text += breaks.separator();
    starts.set(node, text.length);
    if (!isUnread(node)) text += node.data;
  }
  const index: ReadableIndex = {
    body,
    text,
    nodes,
    starts,
    total: {},
    counted: new Map(),
    changed: false,
    changes: new MutationObserver(() => {
      index.changed = true;
    }),
  };
  index.changes.observe(body, { childList: true, characterData: true, subtree: true });
  return index;
}

/** Where readableText up to a point ends in the indexed text. */
function readableEnd(index: ReadableIndex, document: Document, point: TextPoint): number {
  const start = index.starts.get(point.node);
  if (start !== undefined) {
    const node = point.node as Text;
    return isUnread(node) ? start : start + Math.min(point.offset, node.data.length);
  }
  // A point between nodes ends before the first text node at or after it.
  const boundary = document.createRange();
  boundary.setStart(point.node, point.offset);
  let low = 0;
  let high = index.nodes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (boundary.comparePoint(index.nodes[middle], 0) >= 0) high = middle;
    else low = middle + 1;
  }
  return low < index.nodes.length ? (index.starts.get(index.nodes[low]) ?? 0) : index.text.length;
}

function isUnread(node: Node): boolean {
  return isUnreadElement(node.parentElement);
}

/**
 * Letters and numbers (code points) as characters, or words; never whitespace or punctuation.
 * A word is a run of letters, numbers and marks, joined across an apostrophe or hyphen; in
 * Thai, Lao, Khmer and Myanmar text, each word a dictionary finds.
 */
export function countUnits(text: string, unit: ReaderProgressUnit): number {
  if (unit === "characters") return text.match(letterOrNumber)?.length ?? 0;
  let words = 0;
  const spaced = text.replace(spaceless, (run) => {
    wordSegmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
    for (const segment of wordSegmenter.segment(run)) if (segment.isWordLike) words++;
    return " ";
  });
  return words + (spaced.match(word)?.length ?? 0);
}

/** Letters in Chinese, Japanese, or Korean scripts, and all letters. */
export function scriptCounts(text: string): { cjk: number; letters: number } {
  return {
    cjk: text.match(cjkLetter)?.length ?? 0,
    letters: text.match(letter)?.length ?? 0,
  };
}

/**
 * Primary language subtags written in Chinese, Japanese, or Korean script, two- or three-letter,
 * as native code tells them after normalizing a declared language (`normalize_language` and
 * `text_language` in `details.rs`).
 */
const cjkLanguages = new Set([
  "ja",
  "jpn",
  "ko",
  "kor",
  "zh",
  "zho",
  "chi",
  "yue",
  "cmn",
  "wuu",
  "lzh",
]);

/** Whether a declared language tag (`ja`, `ja-JP`, `ja_JP`, `jpn`, in either case) is one of them. */
function declaresCjk(language: string): boolean {
  return cjkLanguages.has(language.trim().split(/[-_]/u)[0].toLowerCase());
}

/**
 * Characters for mostly Chinese, Japanese, or Korean text, or for a book that declares one of
 * those languages and has any of their text (an English licence must not outweigh a short
 * story); otherwise words. Native `details.rs` decides the same way.
 */
export function progressUnit(
  counts: { cjk: number; letters: number },
  language?: string,
): ReaderProgressUnit {
  const declared = !!language && declaresCjk(language) && counts.cjk > 0;
  return counts.letters > 0 && (declared || counts.cjk * 2 >= counts.letters)
    ? "characters"
    : "words";
}
