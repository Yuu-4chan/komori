import type { ReaderRect, ReaderSelection } from "./renderer";
import {
  defaultLookupTriggers,
  editableTarget,
  matchesLookupShortcut,
  lookupTextAllowed,
  triggerEnabled,
  type LookupTrigger,
  type LookupTriggerPreferences,
} from "./lookupTriggers";
import { noteAtPoint } from "./noteHighlights";
import { spacesWords, type LookupLanguage } from "../dictionary/lookupLanguage";

export type SelectionWatch = (() => void) & {
  cancelPending: () => void;
  setSettings: (settings: LookupTriggerPreferences) => void;
  /** Looks up the word at a tapped point of the document; false when no text is there. */
  scanAt: (x: number, y: number) => boolean;
};

/** The app's controls that take Enter themselves. */
const APP_CONTROLS =
  'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"], [role="tab"], [role="combobox"], [role="slider"]';

function appControl(target: EventTarget | null): boolean {
  return !!(target as Element | null)?.closest?.(APP_CONTROLS);
}

/**
 * Report the reader's text selection in one displayed section document: its text and where
 * it shows once a pointer or keyboard selection ends with readable text, and null once it is
 * cleared. Shift pointer scans use the same report without changing the selection.
 * Returns a cleanup that removes the listeners.
 */
export function watchTextSelection(
  document: Document,
  readingArea: () => HTMLElement | undefined,
  report: (selection: ReaderSelection | null) => void,
  onPointerScan?: (ranges: Range[]) => number,
  settings: LookupTriggerPreferences = defaultLookupTriggers,
  scanShown?: (scanId: number) => boolean,
): SelectionWatch {
  let selectionOwned = false;
  const stopScanning = watchPointerScan(
    document,
    readingArea,
    (selection) => {
      selectionOwned = false;
      const range = currentRange();
      reported = range ? rangeBounds(range) : null;
      report(selection);
    },
    onPointerScan,
    settings,
    scanShown,
  );
  let reported: RangeBounds | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const currentRange = () => {
    const selection = document.getSelection();
    return selection && selection.rangeCount > 0 && !selection.isCollapsed
      ? selection.getRangeAt(0)
      : null;
  };
  const clear = () => {
    if (!reported) return;
    reported = null;
    if (selectionOwned) report(null);
    selectionOwned = false;
  };
  // A pointer reports its selection again even when it is the same one, such as a word
  // selected again after its popup closed; a key reports only a changed selection, so the
  // release of a page-turn key or Escape does not bring the popup back.
  const read = (origin: "pointer" | "keyboard" | "shortcut") => {
    const range = currentRange();
    const text = range ? selectedText(range) : "";
    if (!range || !text.trim()) {
      clear();
      return;
    }
    const bounds = rangeBounds(range);
    if (origin === "keyboard" && reported && sameBounds(reported, bounds)) return false;
    reported = bounds;
    if (!triggerEnabled(settings, origin) || !lookupTextAllowed(settings, text)) return false;
    selectionOwned = true;
    report(rangeReport(range, text, origin, readingArea(), settings.lookupLanguage));
    return true;
  };
  // Rebinding after a settings change must not turn an unchanged selection into a new
  // keyboard-release lookup. It never changes the browser's actual range.
  const initial = currentRange();
  if (initial) reported = rangeBounds(initial);
  // The browser finishes a pointer's selection, or collapses one clicked inside, only after
  // the pointer's release has been dispatched.
  const onPointerUp = (event: PointerEvent) => {
    clearTimeout(timer);
    if (event.button > 0 || editableTarget(event.target)) return;
    if (
      settings.readerPopupClickLookup &&
      settings.readerPopupMouseTrigger === "double" &&
      event.detail >= 2
    )
      return;
    timer = setTimeout(() => read("pointer"), 0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      !triggerEnabled(settings, "shortcut") ||
      !matchesLookupShortcut(event, settings.readerPopupShortcutPreset) ||
      editableTarget(event.target) ||
      // On the app's page, a focused control keeps its own keys (Shift+Enter presses a button).
      (event.currentTarget !== document && appControl(event.target))
    )
      return;
    if (read("shortcut")) {
      event.preventDefault();
    }
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (!editableTarget(event.target)) read("keyboard");
  };
  // Chromium PointerEvent.detail is zero even for the second release. The following
  // dblclick arrives before our deferred selection read, so cancel that read here.
  const onDoubleClick = (event: MouseEvent) => {
    if (
      triggerEnabled(settings, "click") &&
      settings.readerPopupMouseTrigger === "double" &&
      !editableTarget(event.target)
    )
      clearTimeout(timer);
  };
  const onSelectionChange = () => {
    if (!currentRange()) clear();
  };
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("keyup", onKeyUp);
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("dblclick", onDoubleClick);
  const keyboardDocuments = new Set([document, document.defaultView?.frameElement?.ownerDocument]);
  for (const target of keyboardDocuments) target?.addEventListener("keydown", onKeyDown);
  const cancelPending = () => {
    clearTimeout(timer);
    stopScanning.cancelPending();
  };
  return Object.assign(
    () => {
      stopScanning();
      clearTimeout(timer);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("dblclick", onDoubleClick);
      for (const target of keyboardDocuments) target?.removeEventListener("keydown", onKeyDown);
    },
    {
      cancelPending,
      setSettings: (next: LookupTriggerPreferences) => {
        settings = next;
        clearTimeout(timer);
        stopScanning.setSettings(next);
      },
      scanAt: (x: number, y: number) => {
        clearTimeout(timer);
        return stopScanning.scanAt(x, y);
      },
    },
  );
}

/** A selected range as the Reader's lookup report. */
function rangeReport(
  range: Range,
  text: string,
  origin: LookupTrigger,
  readingArea: HTMLElement | undefined,
  language?: LookupLanguage,
): ReaderSelection {
  return {
    origin,
    text,
    sentence: sentenceAt(range, language),
    rect: readerRangeRect(
      range,
      range.startContainer.ownerDocument?.defaultView?.frameElement,
      readingArea,
    ),
    writingMode: writingModeAt(range.startContainer),
    ...directionAt(range.startContainer),
  };
}

/**
 * A book document's current selection as a lookup report, as the context menu's Look up asks
 * for it, or null when nothing readable is selected.
 */
export function selectionLookup(
  document: Document,
  readingArea: HTMLElement | undefined,
  origin: LookupTrigger,
  language?: LookupLanguage,
): ReaderSelection | null {
  const selection = document.getSelection();
  const range =
    selection && selection.rangeCount > 0 && !selection.isCollapsed
      ? selection.getRangeAt(0)
      : null;
  const text = range ? selectedText(range) : "";
  return range && text.trim() ? rangeReport(range, text, origin, readingArea, language) : null;
}

/**
 * Modifier scans use detached ranges only; they never change the browser selection. A Shift
 * press over the word the popup shows (`scanShown` of its scan) looks nothing up.
 */
function watchPointerScan(
  document: Document,
  readingArea: () => HTMLElement | undefined,
  report: (selection: ReaderSelection | null) => void,
  onPointerScan?: (ranges: Range[]) => number,
  settings: LookupTriggerPreferences = defaultLookupTriggers,
  scanShown?: (scanId: number) => boolean,
): SelectionWatch {
  let pointer: { x: number; y: number } | null = null;
  let scanned: RangeBounds | null = null;
  // The last scan reported, which its popup may still show.
  let lastScan: { bounds: RangeBounds; id: number } | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let clickTimer: ReturnType<typeof setTimeout> | undefined;
  let hovering: RangeBounds | null = null;
  let pressing = false;
  let press: { x: number; y: number; moved: boolean } | null = null;
  const cancelHover = () => {
    clearTimeout(hoverTimer);
    hovering = null;
  };
  const cancelPending = () => {
    cancelHover();
    clearTimeout(clickTimer);
    scanned = null;
    pointer = null;
    press = null;
    pressing = false;
  };
  const scan = (origin: "shift" | "click" | "hover" | "tap", deduplicate = true) => {
    if (!pointer || !triggerEnabled(settings, origin)) return false;
    const { range, part, partRange } = wordAt(
      characterAtPoint(document, pointer.x, pointer.y),
      settings,
    );
    if (!range) {
      scanned = null;
      return false;
    }
    const bounds = { ...rangeBounds(range), part };
    if (deduplicate && scanned && sameBounds(scanned, bounds)) return false;
    if (
      origin === "shift" &&
      lastScan &&
      sameBounds(lastScan.bounds, bounds) &&
      scanShown?.(lastScan.id)
    ) {
      scanned = bounds;
      return false;
    }
    // A scan from a hyphenated word's start reads the part under the pointer for the whole scan
    // length, past what comes before it (great-grandfather).
    const { text, ranges } = textFromCharacter(range, settings.readerPopupScanLength + (part ?? 0));
    if (!text.trim() || !lookupTextAllowed(settings, text)) return false;
    scanned = bounds;
    const scanId = onPointerScan?.(ranges);
    lastScan = scanId === undefined ? null : { bounds, id: scanId };
    report({
      origin,
      ...(scanId === undefined ? {} : { scanId }),
      text,
      ...(part !== undefined && part < [...text].length ? { part } : {}),
      sentence: sentenceAt(range, settings.lookupLanguage),
      // The popup shows by the part under the pointer, which may be on the next line.
      rect: readerRangeRect(partRange ?? range, document.defaultView?.frameElement, readingArea()),
      writingMode: writingModeAt(range.startContainer),
      ...directionAt(range.startContainer),
    });
    return true;
  };
  const move = (event: PointerEvent) => {
    pointer = { x: event.clientX, y: event.clientY };
    if (press && Math.hypot(pointer.x - press.x, pointer.y - press.y) > 4) press.moved = true;
    if (pressing || event.buttons || editableTarget(event.target)) {
      cancelHover();
      return;
    }
    if (event.shiftKey && triggerEnabled(settings, "shift")) {
      cancelHover();
      scan("shift");
      return;
    }
    scanned = null;
    if (!triggerEnabled(settings, "hover")) return;
    const { range, part } = wordAt(characterAtPoint(document, pointer.x, pointer.y), settings);
    if (!range) {
      cancelHover();
      return;
    }
    const bounds = { ...rangeBounds(range), part };
    if (hovering && sameBounds(hovering, bounds)) return;
    cancelHover();
    hovering = bounds;
    hoverTimer = setTimeout(() => scan("hover"), settings.readerPopupHoverDelay);
  };
  const leave = () => {
    pointer = null;
    scanned = null;
    cancelHover();
  };
  const onLeave = (event: PointerEvent) => {
    if (event.target === document || event.target === document.documentElement) leave();
  };
  const down = (event: KeyboardEvent) => {
    cancelHover();
    if (event.key === "Shift" && !event.repeat && !editableTarget(event.target)) scan("shift");
  };
  const up = (event: KeyboardEvent) => {
    if (event.key === "Shift") scanned = null;
  };
  const pointerDown = (event: PointerEvent) => {
    cancelHover();
    pressing = true;
    press = { x: event.clientX, y: event.clientY, moved: false };
  };
  const pointerUp = (event: PointerEvent) => {
    pressing = false;
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      press?.moved ||
      editableTarget(event.target)
    ) {
      press = null;
      return;
    }
    const moved = press?.moved;
    press = null;
    if (moved || !triggerEnabled(settings, "click") || settings.readerPopupMouseTrigger !== "left")
      return;
    if (event.shiftKey && triggerEnabled(settings, "shift")) return;
    // A click on a saved passage opens its menu instead.
    if (noteAtPoint(document, event.clientX, event.clientY)) return;
    pointer = { x: event.clientX, y: event.clientY };
    clearTimeout(clickTimer);
    // Selection release wins over a direct left click, regardless of whether its
    // preference is enabled. Dragging/selecting stays useful with click lookup on.
    clickTimer = setTimeout(() => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed) scan("click", false);
    }, 0);
  };
  const doubleClick = (event: MouseEvent) => {
    cancelHover();
    if (
      event.button !== 0 ||
      !triggerEnabled(settings, "click") ||
      settings.readerPopupMouseTrigger !== "double" ||
      editableTarget(event.target)
    )
      return;
    if (event.shiftKey && triggerEnabled(settings, "shift")) return;
    pointer = { x: event.clientX, y: event.clientY };
    scan("click", false);
  };
  // A middle press on text scans it before the Reader's autoscroll or popup closing see it;
  // on blank space it still autoscrolls.
  let middleScanned = false;
  const middleDown = (event: PointerEvent) => {
    middleScanned = false;
    if (
      event.button !== 1 ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !triggerEnabled(settings, "click") ||
      settings.readerPopupMouseTrigger !== "middle" ||
      editableTarget(event.target)
    )
      return;
    cancelHover();
    pointer = { x: event.clientX, y: event.clientY };
    if (!scan("click", false)) return;
    middleScanned = true;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const middleClick = (event: MouseEvent) => {
    if (event.button !== 1 || !middleScanned) return;
    middleScanned = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const contextMenu = (event: MouseEvent) => {
    cancelHover();
    if (
      event.button !== 2 ||
      !event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      settings.readerPopupMouseTrigger !== "shift-right" ||
      editableTarget(event.target)
    )
      return;
    pointer = { x: event.clientX, y: event.clientY };
    if (scan("click", false)) event.preventDefault();
  };
  // The focused document can be the app while the pointer rests inside the book.
  const keyboardDocuments = new Set([document, document.defaultView?.frameElement?.ownerDocument]);
  for (const target of keyboardDocuments) {
    target?.addEventListener("keydown", down);
    target?.addEventListener("keyup", up);
  }
  const view = document.defaultView;
  // The window's capture phase runs before every listener on the document.
  view?.addEventListener("pointerdown", middleDown, true);
  view?.addEventListener("auxclick", middleClick, true);
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerdown", pointerDown);
  document.addEventListener("pointerup", pointerUp);
  document.addEventListener("dblclick", doubleClick);
  document.addEventListener("contextmenu", contextMenu);
  document.addEventListener("scroll", cancelPending, true);
  document.addEventListener("pointercancel", cancelPending);
  // pointerleave does not bubble; observe the section root leaving, not its inline children.
  document.addEventListener("pointerleave", onLeave, true);
  document.defaultView?.addEventListener("blur", cancelPending);
  return Object.assign(
    () => {
      cancelPending();
      for (const target of keyboardDocuments) {
        target?.removeEventListener("keydown", down);
        target?.removeEventListener("keyup", up);
      }
      view?.removeEventListener("pointerdown", middleDown, true);
      view?.removeEventListener("auxclick", middleClick, true);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerdown", pointerDown);
      document.removeEventListener("pointerup", pointerUp);
      document.removeEventListener("dblclick", doubleClick);
      document.removeEventListener("contextmenu", contextMenu);
      document.removeEventListener("scroll", cancelPending, true);
      document.removeEventListener("pointercancel", cancelPending);
      document.removeEventListener("pointerleave", onLeave, true);
      document.defaultView?.removeEventListener("blur", cancelPending);
    },
    {
      cancelPending,
      setSettings: (next: LookupTriggerPreferences) => {
        cancelPending();
        settings = next;
      },
      scanAt: (x: number, y: number) => {
        cancelHover();
        pointer = { x, y };
        return scan("tap", false);
      },
    },
  );
}

/** The insertion point nearest a point in the document's window. */
export function caretAtPoint(
  document: Document,
  x: number,
  y: number,
): { node: Node; offset: number } | null {
  const pointDocument = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const caret = pointDocument.caretPositionFromPoint?.(x, y);
  const fallback = caret ? null : pointDocument.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? fallback?.startContainer;
  return node ? { node, offset: caret?.offset ?? fallback?.startOffset ?? 0 } : null;
}

/**
 * A caret is the nearest insertion point; either adjacent character may contain the point.
 * Whitespace and punctuation start no lookup, so a scan over 、 or 。 finds nothing.
 */
export function characterAtPoint(document: Document, x: number, y: number): Range | null {
  const { node, offset } = caretAtPoint(document, x, y) ?? { node: null, offset: 0 };
  if (!node || node.nodeType !== TEXT_NODE || inRubyAnnotation(node)) return null;
  const data = (node as Text).data;
  // Normalize an insertion point inside a surrogate pair to the code point's start.
  const start = offset > 0 && isLowSurrogate(data.charCodeAt(offset)) ? offset - 1 : offset;
  const previous = start - (start > 1 && isLowSurrogate(data.charCodeAt(start - 1)) ? 2 : 1);
  for (const index of [start, previous]) {
    if (index < 0 || index >= data.length) continue;
    const character = String.fromCodePoint(data.codePointAt(index)!);
    if (!character.trim() || /\p{P}/u.test(character)) continue;
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + character.length);
    if (
      Array.from(range.getClientRects()).some(
        (box) =>
          box.width > 0 &&
          box.height > 0 &&
          x >= box.left &&
          x < box.right &&
          y >= box.top &&
          y < box.bottom,
      )
    )
      return clusterStart(range, data);
  }
  return null;
}

/**
 * A combining mark (a Thai vowel or tone mark above its consonant, a Devanagari vowel sign, a
 * kana voicing mark) shares its letter's box, so the pointer can land on it; a scan starts at
 * the letter the mark belongs to instead. Thai and Lao AM (ำ, ຳ) are letters, but draw their ring
 * over the letter before them and never begin a word, so they count as marks here.
 */
function clusterStart(range: Range, data: string): Range {
  const mark = /^[\p{M}\u0E33\u0EB3]/u;
  let start = range.startOffset;
  while (start > 0 && mark.test(data.slice(start))) {
    start -= start > 1 && isLowSurrogate(data.charCodeAt(start - 1)) ? 2 : 1;
  }
  if (start === range.startOffset) return range;
  const result = range.startContainer.ownerDocument!.createRange();
  result.setStart(range.startContainer, start);
  result.setEnd(
    range.startContainer,
    start + String.fromCodePoint(data.codePointAt(start)!).length,
  );
  return result;
}

/**
 * In a language that spaces its words, the first character of the word holding a scanned
 * character, so a scan reads the whole word wherever the pointer is on it. A word is letters,
 * digits, marks, and apostrophes, soft hyphens and hyphens between them (don't, cat’s,
 * peut-être), within one text node.
 */
export function wordStart(
  range: Range | null,
  settings: Pick<LookupTriggerPreferences, "lookupLanguage">,
): Range | null {
  return wordAt(range, settings).range;
}

/**
 * The start of the word holding a scanned character (see `wordStart`), and when the character
 * is on a later part of a hyphenated word, `part`: how many characters (code points) of the
 * word come before that part (5 for the être of peut-être), so a lookup can prefer a start
 * that reaches into it and fall back to the part alone, and `partRange`, the part's first
 * character, where a popup for it shows (the word may wrap after its hyphen).
 */
export function wordAt(
  range: Range | null,
  settings: Pick<LookupTriggerPreferences, "lookupLanguage">,
): { range: Range | null; part?: number; partRange?: Range } {
  if (
    !range ||
    !settings.lookupLanguage ||
    !spacesWords(settings.lookupLanguage) ||
    range.startContainer.nodeType !== TEXT_NODE
  )
    return { range };
  const data = (range.startContainer as Text).data;
  const word = /[\p{L}\p{N}\p{M}]/u;
  // The character ending at `index`, and where it starts.
  const before = (index: number) => {
    const at = index - (index > 1 && isLowSurrogate(data.charCodeAt(index - 1)) ? 2 : 1);
    return { at, character: at < 0 ? "" : String.fromCodePoint(data.codePointAt(at)!) };
  };
  let start = range.startOffset;
  // Where the part under the pointer starts: after the last hyphen walked over.
  let partStart = start;
  let hyphenated = false;
  while (start > 0) {
    const previous = before(start);
    const joined = before(previous.at);
    if (word.test(previous.character)) start = previous.at;
    else if (/['\u2019\u00ad]/u.test(previous.character) && word.test(joined.character))
      start = joined.at;
    else if (/[-\u2010\u2011]/u.test(previous.character) && word.test(joined.character)) {
      if (!hyphenated) partStart = start;
      hyphenated = true;
      start = joined.at;
    } else break;
    if (!hyphenated) partStart = start;
  }
  if (start === range.startOffset) return { range };
  const characterAt = (offset: number) => {
    const character = range.startContainer.ownerDocument!.createRange();
    character.setStart(range.startContainer, offset);
    character.setEnd(
      range.startContainer,
      offset + String.fromCodePoint(data.codePointAt(offset)!).length,
    );
    return character;
  };
  return hyphenated
    ? {
        range: characterAt(start),
        part: Array.from(data.slice(start, partStart)).length,
        partRange: characterAt(partStart),
      }
    : { range: characterAt(start) };
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Surrounding sentence in its readable block. Uses detached ranges, never selection. Japanese
 * and Chinese sentences end at 。！？; a language that spaces its words ends them at . ! ? (the
 * Arabic ؟ and ۔, the Hindi । and ॥, and the Greek question mark ;) and any closing quotes or
 * brackets, followed by whitespace. Thai, which marks no sentence end, ends them at a space. Line
 * breaks and the block end every sentence.
 */
export function sentenceAt(range: Range, language?: LookupLanguage): string {
  const spaced = !!language && (spacesWords(language) || language === "th");
  const end =
    language === "th"
      ? /\s/u
      : language === "el"
        ? /[.!?;;]["'”’)\]»]*\s|\n/u
        : language && spacesWords(language)
          ? /[.!?؟۔।॥]["'”’)\]»]*\s|\n/u
          : /[。！？\n]/u;
  const document = range.startContainer.ownerDocument!;
  let block =
    range.startContainer.nodeType === 1
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
  while (
    block?.parentElement &&
    !/^(block|flow-root|flex|grid|list-item|table)/.test(
      document.defaultView?.getComputedStyle(block).display ?? "",
    )
  )
    block = block.parentElement;
  if (!block) return "";
  const walker = document.createTreeWalker(block, SHOW_TEXT, {
    acceptNode: (node) =>
      inRubyAnnotation(node) || node.parentElement?.closest("script,style,[hidden]") ? 2 : 1,
  });
  let left = "";
  let right = "";
  let found = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = (node as Text).data;
    if (!found) {
      found =
        node === range.startContainer ||
        (range.startContainer.nodeType === 1 && range.intersectsNode(node));
      if (!found) {
        left = Array.from(left + data.slice(-1024))
          .slice(-512)
          .join("");
        continue;
      }
      const offset = node === range.startContainer ? range.startOffset : 0;
      left = Array.from(left + data.slice(Math.max(0, offset - 1024), offset))
        .slice(-512)
        .join("");
      left = left.slice(
        spaced
          ? Math.max(0, ...Array.from(left.matchAll(new RegExp(end, "gu")), endOf))
          : Math.max(
              left.lastIndexOf("。"),
              left.lastIndexOf("！"),
              left.lastIndexOf("？"),
              left.lastIndexOf("\n"),
            ) + 1,
      );
      right = data.slice(offset, offset + 2048);
    } else right += data.slice(0, 2048);
    const punctuation = end.exec(right);
    if (punctuation) {
      right = right.slice(0, endOf(punctuation));
      break;
    }
    if (Array.from(left + right).length >= 1024) break;
  }
  // At most 512 preceding characters and 1024 overall; no unbounded block text copy.
  return (
    left +
    Array.from(right)
      .slice(0, 1024 - Array.from(left).length)
      .join("")
  ).trim();
}

const endOf = (match: RegExpExecArray | RegExpMatchArray) => match.index! + match[0].length;

/**
 * Read inline text after the character, stopping at the block, a line break, or the scan length
 * (at most 256 code points). Each white space character reads as U+0020, so a phrase wrapped or
 * indented in the book's source meets its headword, and a run of them counts once toward the
 * scan length; the text keeps the document's length, so a match maps back onto `ranges`.
 */
export function textFromCharacter(range: Range, length = 256): { text: string; ranges: Range[] } {
  const document = range.startContainer.ownerDocument!;
  const view = document.defaultView;
  const isBlock = (element: Element) => {
    const display = view?.getComputedStyle(element).display ?? "";
    return /^(block|flow-root|flex|grid|list-item|table)/.test(display);
  };
  let block = range.startContainer.parentElement!;
  while (block.parentElement && !isBlock(block)) block = block.parentElement;
  const walker = document.createTreeWalker(block, 1 | SHOW_TEXT);
  walker.currentNode = range.startContainer;
  let text = "";
  const ranges: Range[] = [];
  let remaining = Math.max(1, Math.min(256, length));
  for (
    let node: Node | null = range.startContainer;
    node && remaining > 0;
    node = walker.nextNode()
  ) {
    if (node.nodeType === 1) {
      const element = node as Element;
      if (element.tagName.toLowerCase() === "br" || isBlock(element)) break;
      continue;
    }
    if (inRubyAnnotation(node) || node.parentElement?.closest("script, style, [hidden]")) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const content = (node as Text).data.slice(start);
    let end = start;
    for (const character of content) {
      const space = /\s/u.test(character);
      const run = space && text.endsWith(" ");
      text += space ? " " : character;
      end += character.length;
      if (!run && --remaining === 0) break;
    }
    if (end > start) {
      const part = document.createRange();
      part.setStart(node, start);
      part.setEnd(node, end);
      ranges.push(part);
    }
  }
  return { text, ranges };
}

/** The text in a range without ruby annotations (`rt`, `rp`), as the document holds it. */
function selectedText(range: Range): string {
  const document = range.startContainer.ownerDocument ?? (range.startContainer as Document);
  const root = range.commonAncestorContainer;
  const part = (node: Node) => {
    if (node.nodeType !== TEXT_NODE || inRubyAnnotation(node)) return "";
    const data = (node as Text).data;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : data.length;
    return data.slice(start, end);
  };
  if (root.nodeType === TEXT_NODE) return part(root);
  const walker = document.createTreeWalker(root, SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (range.intersectsNode(node)) text += part(node);
  }
  return text;
}

/**
 * Where a range shows in the top window: the union of its boxes clipped to the reading area,
 * or of all of them when none is within it, such as a selection on a page turned away.
 */
export function readerRangeRect(
  range: Range,
  frame: Element | null | undefined,
  readingArea: HTMLElement | undefined,
): ReaderRect {
  const origin = frame?.getBoundingClientRect();
  const offsetLeft = origin?.left ?? 0;
  const offsetTop = origin?.top ?? 0;
  const area = readingArea?.getBoundingClientRect();
  const boxes = Array.from(range.getClientRects?.() ?? [])
    .filter((box) => box.width > 0 || box.height > 0)
    .map((box) => ({
      left: box.left + offsetLeft,
      top: box.top + offsetTop,
      right: box.right + offsetLeft,
      bottom: box.bottom + offsetTop,
    }));
  const shown = area
    ? boxes.flatMap((box) => {
        const clipped = {
          left: Math.max(box.left, area.left),
          top: Math.max(box.top, area.top),
          right: Math.min(box.right, area.right),
          bottom: Math.min(box.bottom, area.bottom),
        };
        return clipped.left < clipped.right && clipped.top < clipped.bottom ? [clipped] : [];
      })
    : boxes;
  const union = (shown.length ? shown : boxes).reduce<ReaderRect | null>(
    (all, box) =>
      all
        ? {
            left: Math.min(all.left, box.left),
            top: Math.min(all.top, box.top),
            right: Math.max(all.right, box.right),
            bottom: Math.max(all.bottom, box.bottom),
          }
        : box,
    null,
  );
  return union ?? { left: offsetLeft, top: offsetTop, right: offsetLeft, bottom: offsetTop };
}

const TEXT_NODE = 3;
const SHOW_TEXT = 4;

interface RangeBounds {
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
  /** The part of a hyphenated word the pointer is on (see `wordAt`). */
  part?: number;
}

function rangeBounds(range: Range): RangeBounds {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  return { startContainer, startOffset, endContainer, endOffset };
}

function sameBounds(a: RangeBounds, b: RangeBounds): boolean {
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset &&
    a.part === b.part
  );
}

function inRubyAnnotation(node: Node): boolean {
  return !!node.parentElement?.closest("rt, rp");
}

/** `{ direction: "rtl" }` where the text at `node` runs right to left, else nothing. */
function directionAt(node: Node): Pick<ReaderSelection, "direction"> {
  const element = node.nodeType === TEXT_NODE ? node.parentElement : (node as Element);
  const view = element?.ownerDocument.defaultView;
  return element && view && view.getComputedStyle(element).direction === "rtl"
    ? { direction: "rtl" }
    : {};
}

function writingModeAt(node: Node): ReaderSelection["writingMode"] {
  const element = node.nodeType === TEXT_NODE ? node.parentElement : (node as Element);
  const view = element?.ownerDocument.defaultView;
  const mode = element && view ? view.getComputedStyle(element).writingMode : "";
  if (mode === "vertical-rl" || mode === "sideways-rl" || mode === "tb-rl" || mode === "tb")
    return "vertical-rl";
  if (mode === "vertical-lr" || mode === "sideways-lr") return "vertical-lr";
  return "horizontal";
}
