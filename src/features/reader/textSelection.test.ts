import { afterEach, describe, expect, it, vi } from "vitest";
import { sentenceAt, watchTextSelection } from "./textSelection";
import { defaultLookupTriggers, type LookupTriggerPreferences } from "./lookupTriggers";
import { FuriganaSession } from "./furigana";

// These gesture regressions deliberately enable selection, left clicks and delayed hover.
const selectionTriggers = {
  ...defaultLookupTriggers,
  readerPopupMouseSelection: true,
  readerPopupMouseTrigger: "left" as const,
  readerPopupHoverDelay: 420,
};

function book(patch: Partial<LookupTriggerPreferences> = {}) {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = "<p><ruby>読<rt>よ</rt></ruby><span>書する</span></p><input />";
  const ruby = doc.querySelector("ruby")!.firstChild!;
  const span = doc.querySelector("span")!.firstChild!;
  const createRange = doc.createRange.bind(doc);
  let hitNode: Node = ruby;
  vi.spyOn(doc, "createRange").mockImplementation(() => {
    const range = createRange();
    range.getClientRects = () =>
      [
        { left: 10, top: 10, right: 30, bottom: 30, width: 20, height: 20 },
      ] as unknown as DOMRectList;
    return range;
  });
  Object.defineProperty(doc, "caretRangeFromPoint", {
    value: () => {
      const range = createRange();
      range.setStart(hitNode, 0);
      return range;
    },
  });
  const report = vi.fn();
  // The scan whose popup shows, as the renderer keeps it until the popup closes.
  const popup = { shown: null as number | null };
  let scanIds = 0;
  const scans = vi.fn(() => (popup.shown = ++scanIds));
  const cleanup = watchTextSelection(
    doc,
    () => undefined,
    report,
    scans,
    { ...selectionTriggers, ...patch },
    (scanId) => popup.shown === scanId,
  );
  const pointer = (type: string, init: MouseEventInit = {}) =>
    doc.dispatchEvent(
      new MouseEvent(type, { clientX: 20, clientY: 20, bubbles: true, cancelable: true, ...init }),
    );
  const key = (init: KeyboardEventInit, target: EventTarget = doc) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const select = () => {
    const range = doc.createRange();
    range.setStart(ruby, 0);
    range.setEnd(span, 1);
    doc.getSelection()!.removeAllRanges();
    doc.getSelection()!.addRange(range);
    return range;
  };
  return {
    doc,
    iframe,
    popup,
    report,
    scans,
    cleanup,
    pointer,
    key,
    select,
    hit: (node: Node = span) => {
      hitNode = node;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("Reader lookup gesture precedence and cancellation", () => {
  it.each(["partial", "toggle", "full"] as const)(
    "%s ruby activation owns direct click lookup while selections and Shift scans remain available",
    (style) => {
      vi.useFakeTimers();
      const view = book({ readerPopupClickLookup: true });
      const session = new FuriganaSession(
        () => session.apply(view.doc, 0, true, style),
        () => true,
      );
      session.apply(view.doc, 0, true, style);
      session.watchDocuments([view.doc]);
      const ruby = view.doc.querySelector("ruby")!;
      const pointer = (type: string) =>
        ruby.dispatchEvent(
          new MouseEvent(type, { clientX: 20, clientY: 20, bubbles: true, cancelable: true }),
        );
      pointer("mousedown");
      pointer("pointerdown");
      expect(pointer("pointerup")).toBe(false);
      pointer("click");
      vi.runAllTimers();
      expect(ruby.hasAttribute("data-komori-furigana-revealed")).toBe(true);
      expect(view.report).not.toHaveBeenCalled();
      expect(view.scans).not.toHaveBeenCalled();
      view.pointer("pointermove", { shiftKey: true });
      expect(view.report).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ origin: "shift", text: "読書する" }),
      );
      view.report.mockClear();
      pointer("pointerdown");
      view.select();
      expect(pointer("pointerup")).toBe(true);
      vi.runAllTimers();
      expect(view.report).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ origin: "pointer", text: "読書" }),
      );
      session.dispose();
      view.cleanup();
    },
  );

  it.each([false, true])(
    "gates every automatic English gesture before reporting or allocating scans (CJK only %s)",
    (enabled) => {
      vi.useFakeTimers();
      const view = book({
        readerPopupCjkOnly: enabled,
        readerPopupClickLookup: true,
        readerPopupHoverLookup: true,
      });
      view.doc.querySelector("ruby")!.firstChild!.textContent = "English";
      view.doc.querySelector("span")!.firstChild!.textContent = " text";
      const range = view.select();
      view.pointer("pointerup");
      vi.runAllTimers();
      view.doc.getSelection()!.removeAllRanges();
      view.doc.getSelection()!.addRange(range);
      view.key({ key: "Enter", shiftKey: true });
      view.doc.getSelection()!.removeAllRanges();
      view.pointer("pointermove", { shiftKey: true });
      view.pointer("pointermove");
      vi.runAllTimers();
      view.pointer("pointerdown");
      view.pointer("pointerup");
      vi.runAllTimers();
      if (enabled) {
        expect(view.report.mock.calls.filter(([selection]) => selection !== null)).toHaveLength(0);
        expect(view.scans).not.toHaveBeenCalled();
      } else {
        expect(view.report.mock.calls.map(([selection]) => selection?.origin)).toEqual(
          expect.arrayContaining(["pointer", "shortcut", "shift", "hover", "click"]),
        );
        expect(view.scans).toHaveBeenCalled();
      }
      view.cleanup();
    },
  );

  it.each([
    ["shift-enter", { key: "Enter", shiftKey: true }],
    ["alt-x", { key: "X", altKey: true }],
    ["ctrl-space", { key: " ", ctrlKey: true }],
  ] as const)(
    "handles %s only with selected text, preserves its range, and ignores editable input",
    (preset, input) => {
      const view = book({ readerPopupShortcutPreset: preset });
      expect(view.key(input).defaultPrevented).toBe(false);
      const range = view.select();
      expect(view.key(input, view.doc.querySelector("input")!).defaultPrevented).toBe(false);
      expect(view.key({ ...input, repeat: true }).defaultPrevented).toBe(false);
      expect(view.key({ ...input, isComposing: true }).defaultPrevented).toBe(false);
      expect(view.key(input, document).defaultPrevented).toBe(true);
      expect(view.report).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ origin: "shortcut", text: "読書" }),
      );
      view.doc.dispatchEvent(new KeyboardEvent("keyup", input));
      expect(view.report).toHaveBeenCalledTimes(1);
      expect(view.doc.getSelection()!.getRangeAt(0)).toBe(range);
      view.cleanup();
      expect(view.key(input).defaultPrevented).toBe(false);
    },
  );

  it("gates shortcuts and Shift before allocating scans, retaining keyboard release", () => {
    const view = book({ readerPopupKeyboardShortcut: false, readerPopupShiftLookup: false });
    view.pointer("pointermove", { shiftKey: true });
    view.key({ key: "Shift" });
    view.select();
    expect(view.key({ key: "Enter", shiftKey: true }).defaultPrevented).toBe(false);
    expect(view.report).not.toHaveBeenCalled();
    expect(view.scans).not.toHaveBeenCalled();
    view.doc.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", shiftKey: true }));
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "keyboard" }),
    );
    view.cleanup();
  });

  it("reports the direction of right-to-left text", () => {
    const view = book();
    view.select();
    view.key({ key: "Enter", shiftKey: true });
    expect(view.report.mock.lastCall![0]).not.toHaveProperty("direction");
    view.doc.querySelector("ruby")!.setAttribute("style", "direction: rtl");
    view.select();
    view.key({ key: "Enter", shiftKey: true });
    expect(view.report.mock.lastCall![0]).toHaveProperty("direction", "rtl");
    view.cleanup();
  });

  it("leaves Shift+Enter to a focused app control or text field", () => {
    const view = book();
    view.select();
    const controls = [
      document.createElement("button"),
      document.createElement("textarea"),
      Object.assign(document.createElement("div"), { role: "switch" }),
    ];
    for (const control of controls) {
      document.body.append(control);
      expect(view.key({ key: "Enter", shiftKey: true }, control).defaultPrevented).toBe(false);
      control.remove();
    }
    expect(view.report).not.toHaveBeenCalled();
    // The app's own page, as the Reader's focused viewport, still looks the selection up.
    expect(view.key({ key: "Enter", shiftKey: true }, document.body).defaultPrevented).toBe(true);
    expect(view.report).toHaveBeenCalledOnce();
    view.cleanup();
  });

  it("an app-focused shortcut does not consume a later changed book keyboard selection", () => {
    const view = book();
    view.select();
    view.key({ key: "Enter", shiftKey: true }, document);
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", shiftKey: true }));
    const range = view.doc.getSelection()!.getRangeAt(0);
    range.setEnd(view.doc.querySelector("span")!.firstChild!, 2);
    view.doc.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", shiftKey: true }));
    expect(view.report).toHaveBeenCalledTimes(2);
    expect(view.report).toHaveBeenLastCalledWith(
      expect.objectContaining({ origin: "keyboard", text: "読書す" }),
    );
    view.cleanup();
  });

  it("a direct left click scans ruby base text, but a selection or drag wins", () => {
    vi.useFakeTimers();
    const view = book({ readerPopupClickLookup: true, readerPopupHoverLookup: true });
    view.pointer("pointerdown");
    view.pointer("pointerup");
    vi.runAllTimers();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "click", text: "読書する", scanId: 1 }),
    );
    view.report.mockClear();
    view.pointer("pointerdown");
    view.select();
    view.pointer("pointermove", { buttons: 1, clientX: 28 });
    view.pointer("pointerup");
    vi.runAllTimers();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "pointer", text: "読書" }),
    );
    view.report.mockClear();
    view.pointer("pointerdown");
    view.doc.getSelection()!.removeAllRanges();
    view.pointer("pointermove", { buttons: 1, clientX: 29 });
    view.pointer("pointerup");
    vi.runAllTimers();
    expect(view.report.mock.calls.filter(([value]) => value?.origin === "click")).toHaveLength(0);
    view.cleanup();
  });

  it("double click wins over its automatic selection report and leaves selection usable", () => {
    vi.useFakeTimers();
    const view = book({ readerPopupClickLookup: true, readerPopupMouseTrigger: "double" });
    view.pointer("pointerdown");
    const range = view.select();
    // Real WebView2 PointerEvent.detail is zero on a double-click release.
    view.pointer("pointerup", { detail: 0 });
    view.pointer("dblclick", { detail: 2 });
    vi.runAllTimers();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "click", text: "読書する" }),
    );
    expect(view.doc.getSelection()!.getRangeAt(0)).toBe(range);
    view.cleanup();
  });

  it("keeps the context menu unless a configured Shift right click hits readable text", () => {
    const view = book({ readerPopupClickLookup: true, readerPopupMouseTrigger: "shift-right" });
    expect(view.pointer("contextmenu", { button: 2 })).toBe(true);
    expect(view.pointer("contextmenu", { button: 0, shiftKey: true })).toBe(true);
    expect(view.pointer("contextmenu", { button: 2, shiftKey: true, clientX: 40 })).toBe(true);
    expect(view.pointer("contextmenu", { button: 2, shiftKey: true })).toBe(false);
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "click" }),
    );
    view.cleanup();
    const disabled = book({
      readerPopupClickLookup: false,
      readerPopupMouseTrigger: "shift-right",
    });
    expect(disabled.pointer("contextmenu", { button: 2, shiftKey: true })).toBe(true);
    expect(disabled.report).not.toHaveBeenCalled();
    disabled.cleanup();
  });

  it("a configured middle press scans readable text ahead of autoscroll, and blank space keeps it", () => {
    const view = book({ readerPopupClickLookup: true, readerPopupMouseTrigger: "middle" });
    const later = vi.fn();
    view.doc.addEventListener("pointerdown", later, true);
    expect(view.pointer("pointerdown", { button: 1, clientX: 40 })).toBe(true);
    expect(later).toHaveBeenCalledOnce();
    expect(view.report).not.toHaveBeenCalled();
    expect(view.pointer("pointerdown", { button: 1 })).toBe(false);
    expect(later).toHaveBeenCalledOnce();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "click", text: "読書する" }),
    );
    expect(view.pointer("auxclick", { button: 1 })).toBe(false);
    view.cleanup();
    for (const settings of [
      { readerPopupClickLookup: false, readerPopupMouseTrigger: "middle" as const },
      { readerPopupClickLookup: true, readerPopupMouseTrigger: "left" as const },
    ]) {
      const other = book(settings);
      expect(other.pointer("pointerdown", { button: 1 })).toBe(true);
      expect(other.report).not.toHaveBeenCalled();
      other.cleanup();
    }
  });

  it.each([150, 420, 1200])(
    "hovers once after %i ms on the same character, resetting on a new character",
    (delay) => {
      vi.useFakeTimers();
      const view = book({ readerPopupHoverLookup: true, readerPopupHoverDelay: delay });
      view.pointer("pointermove");
      vi.advanceTimersByTime(delay - 1);
      expect(view.report).not.toHaveBeenCalled();
      view.pointer("pointermove", { clientX: 21 });
      vi.advanceTimersByTime(1);
      expect(view.report).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ origin: "hover", text: "読書する" }),
      );
      view.pointer("pointermove");
      vi.advanceTimersByTime(delay);
      expect(view.report).toHaveBeenCalledTimes(1);
      view.hit();
      view.pointer("pointermove");
      vi.advanceTimersByTime(delay);
      expect(view.report).toHaveBeenLastCalledWith(expect.objectContaining({ text: "書する" }));
      expect(view.report).toHaveBeenCalledTimes(2);
      view.cleanup();
    },
  );

  it.each([
    "leave",
    "blur",
    "scroll",
    "pointercancel",
    "pointerdown",
    "key",
    "off-text",
    "invalidate",
    "dispose",
  ])("cancels delayed hover on %s", (action) => {
    vi.useFakeTimers();
    const view = book({ readerPopupHoverLookup: true });
    view.pointer("pointermove");
    vi.advanceTimersByTime(200);
    if (action === "leave") view.doc.documentElement.dispatchEvent(new Event("pointerleave"));
    else if (action === "blur") view.doc.defaultView!.dispatchEvent(new Event("blur"));
    else if (action === "key") view.key({ key: "a" });
    else if (action === "off-text") view.pointer("pointermove", { clientX: 100 });
    else if (action === "invalidate") view.cleanup.cancelPending();
    else if (action === "dispose") view.cleanup();
    else view.pointer(action);
    vi.runAllTimers();
    expect(view.report).not.toHaveBeenCalled();
    view.cleanup();
  });

  it("never starts a scan on punctuation, as on whitespace", () => {
    const view = book();
    const mark = view.doc.createTextNode("。");
    view.doc.querySelector("p")!.append(mark);
    view.hit(mark);
    view.pointer("pointermove", { shiftKey: true });
    expect(view.report).not.toHaveBeenCalled();
    view.hit();
    view.pointer("pointermove", { shiftKey: true });
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "shift", text: "書する。" }),
    );
    view.cleanup();
  });

  it("Shift takes priority over hover and left click on the same gesture", () => {
    vi.useFakeTimers();
    const view = book({ readerPopupClickLookup: true, readerPopupHoverLookup: true });
    view.pointer("pointermove", { shiftKey: true });
    view.pointer("pointerdown", { shiftKey: true });
    view.pointer("pointerup", { shiftKey: true });
    vi.runAllTimers();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "shift" }),
    );
    view.cleanup();
  });

  it("looks a word up once for repeated Shift presses while its popup shows it", () => {
    const view = book();
    view.hit();
    view.pointer("pointermove");
    const shift = () => {
      view.key({ key: "Shift" });
      view.doc.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
    };
    shift();
    shift();
    // Moving within the word without Shift, then pressing it again, still does nothing.
    view.pointer("pointermove", { clientX: 21 });
    shift();
    expect(view.report).toHaveBeenCalledOnce();

    // Once the popup has closed, Shift looks the word up again.
    view.popup.shown = null;
    shift();
    expect(view.report).toHaveBeenCalledTimes(2);

    // So does a press over another word while the popup shows the first.
    view.hit(view.doc.querySelector("ruby")!.firstChild!);
    view.pointer("pointermove", { clientX: 12 });
    shift();
    expect(view.report).toHaveBeenCalledTimes(3);
    view.cleanup();
  });

  it("master disable suppresses every gesture before a scan allocation", () => {
    vi.useFakeTimers();
    const view = book({
      readerPopupEnabled: false,
      readerPopupClickLookup: true,
      readerPopupHoverLookup: true,
    });
    view.select();
    view.key({ key: "Enter", shiftKey: true });
    view.pointer("pointermove", { shiftKey: true });
    view.pointer("pointermove");
    view.pointer("pointerup");
    vi.runAllTimers();
    expect(view.report).not.toHaveBeenCalled();
    expect(view.scans).not.toHaveBeenCalled();
    view.cleanup();
  });

  it("settings changes cancel timers and wait for fresh input, while retaining selection-clear ownership", () => {
    vi.useFakeTimers();
    const view = book({ readerPopupHoverLookup: true });
    view.pointer("pointermove");
    vi.advanceTimersByTime(200);
    view.cleanup.setSettings({ ...selectionTriggers, readerPopupHoverLookup: false });
    view.cleanup.setSettings({ ...selectionTriggers, readerPopupHoverLookup: true });
    vi.runAllTimers();
    expect(view.report).not.toHaveBeenCalled();
    view.key({ key: "Shift" });
    expect(view.report).not.toHaveBeenCalled();
    const range = view.select();
    view.pointer("pointerup");
    vi.runAllTimers();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: "pointer" }),
    );
    view.cleanup.setSettings({ ...selectionTriggers, readerPopupClickLookup: true });
    expect(view.doc.getSelection()!.getRangeAt(0)).toBe(range);
    view.doc.dispatchEvent(new KeyboardEvent("keyup", { key: "a" }));
    expect(view.report).toHaveBeenCalledTimes(1);
    view.doc.getSelection()!.removeAllRanges();
    view.doc.dispatchEvent(new Event("selectionchange"));
    expect(view.report).toHaveBeenLastCalledWith(null);
    view.cleanup();
  });
});

describe("English scanning and sentences", () => {
  function englishBook(html: string, patch: Partial<LookupTriggerPreferences> = {}) {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = html;
    const createRange = doc.createRange.bind(doc);
    let hit: [Node, number] = [doc.querySelector("p")!.firstChild!, 0];
    vi.spyOn(doc, "createRange").mockImplementation(() => {
      const range = createRange();
      range.getClientRects = () =>
        [
          { left: 10, top: 10, right: 30, bottom: 30, width: 20, height: 20 },
        ] as unknown as DOMRectList;
      return range;
    });
    Object.defineProperty(doc, "caretRangeFromPoint", {
      value: () => {
        const range = createRange();
        range.setStart(...hit);
        return range;
      },
    });
    const report = vi.fn();
    const scans = vi.fn((_ranges: Range[]) => 1);
    const cleanup = watchTextSelection(doc, () => undefined, report, scans, {
      ...selectionTriggers,
      readerPopupScanLength: 24,
      lookupLanguage: "en",
      ...patch,
    });
    const at = (word: string, offset = 0, node = doc.querySelector("p")!.firstChild!) => {
      hit = [node, (node as Text).data.indexOf(word) + offset];
    };
    const shift = () =>
      doc.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 20, clientY: 20, bubbles: true, shiftKey: true }),
      );
    return { doc, report, scans, cleanup, at, shift };
  }

  it("starts a scan at the start of the word under the pointer and reads on across spaces", () => {
    const view = englishBook("<p>He looked it up. Then the cat’s tail moved.</p>");
    view.at("looked", 3);
    view.shift();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        origin: "shift",
        text: "looked it up. Then the c",
        sentence: "He looked it up.",
      }),
    );
    expect(view.scans.mock.calls[0][0][0].toString()).toBe("looked it up. Then the c");
    // Another letter of the same word is the same scan.
    view.at("looked", 5);
    view.shift();
    expect(view.report).toHaveBeenCalledTimes(1);
    // An apostrophe between letters belongs to the word.
    view.at("cat’s", 4);
    view.shift();
    expect(view.report).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: "cat’s tail moved.",
        sentence: "Then the cat’s tail moved.",
      }),
    );
    view.cleanup();
  });

  it("starts a scan on a later part of a hyphenated word at the word's start, naming the part", () => {
    const view = englishBook("<p>C’est peut-être là-bas, dis\u2011moi. Un livre - un seul.</p>", {
      lookupLanguage: "fr",
    });
    // The ê of être: the scan reads peut-être whole, and its part starts after peut-; the part
    // keeps the whole scan length (24) after the 5 characters before it.
    view.at("être", 0);
    view.shift();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: "peut-être là-bas, dis\u2011moi. Un", part: 5 }),
    );
    // The first part needs no part: the scan starts where it always did.
    view.at("peut", 2);
    view.shift();
    expect(view.report).toHaveBeenCalledTimes(2);
    expect(view.report.mock.calls[1][0]).not.toHaveProperty("part");
    // A non-breaking hyphen joins too, and each part is its own scan.
    view.at("moi", 1);
    view.shift();
    expect(view.report).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/^dis\u2011moi\./), part: 4 }),
    );
    view.at("dis", 1);
    view.shift();
    expect(view.report).toHaveBeenCalledTimes(4);
    expect(view.report.mock.calls[3][0]).not.toHaveProperty("part");
    // A hyphen between spaces is a dash, not part of a word.
    view.at("un seul", 1);
    view.shift();
    expect(view.report).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/^un seul/) }),
    );
    expect(view.report.mock.calls[4][0]).not.toHaveProperty("part");
    view.cleanup();
  });

  it("reads a hyphenated word's later part for the whole scan length and shows the popup by it", () => {
    const view = englishBook(
      "<p>My great-grandfather, the commander-in-chief, spoke with self-consciousness.</p>",
      { readerPopupScanLength: 16 },
    );
    // Each range's box still holds the pointer, and its left edge tells its start offset, so the
    // popup's anchor tells which character it is.
    const createRange = Object.getPrototypeOf(view.doc).createRange as () => Range;
    vi.mocked(view.doc.createRange).mockImplementation(() => {
      const range = createRange.call(view.doc);
      range.getClientRects = () =>
        [
          {
            left: 10 - range.startOffset / 10,
            top: 10,
            right: 30,
            bottom: 30,
            width: 20 + range.startOffset / 10,
            height: 20,
          },
        ] as unknown as DOMRectList;
      return range;
    });
    const data = view.doc.querySelector("p")!.textContent!;
    for (const [word, from, text, part] of [
      ["grandfather", "great", "great-grandfather, the", 6],
      ["chief", "commander", "commander-in-chief, spoke wit", 13],
      ["consciousness", "self", "self-consciousness.", 5],
    ] as const) {
      view.at(word, 2);
      view.shift();
      expect(view.report).toHaveBeenLastCalledWith(expect.objectContaining({ text, part }));
      expect(view.report.mock.lastCall![0].rect.left).toBe(10 - data.indexOf(word) / 10);
      expect(data.indexOf(from)).toBeLessThan(data.indexOf(word));
    }
    view.cleanup();
  });

  it("reads a source's line break and indentation as spaces, a run counting once toward the length", () => {
    const view = englishBook("<p>she looked\n      up at him, then hy\u00adphen\tsigns.</p>", {
      readerPopupScanLength: 12,
    });
    view.at("looked", 2);
    view.shift();
    const { text } = view.report.mock.calls[0][0];
    // Twelve characters with the indentation as one, and the document's length kept.
    expect(text).toBe("looked       up at");
    expect(view.scans.mock.calls[0][0][0].toString()).toBe("looked\n      up at");
    // A soft hyphen between letters stays in the word.
    view.at("phen", 1);
    view.shift();
    expect(view.report).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "hy\u00adphen sign" }),
    );
    view.cleanup();
  });

  it("starts a scan on the letter a combining mark belongs to, never on the mark", () => {
    const view = englishBook("<p>นับเป็นเรื่องดี คำชี้แจง</p>", { lookupLanguage: "th" });
    // ั sits above น and shares its box, so the pointer on น can find the mark.
    view.at("นับ", 1);
    view.shift();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: expect.stringMatching(/^นับเป็นเรื่องดี/) }),
    );
    view.report.mockClear();
    // ำ draws its ring over ค, so the pointer on ค can find it too.
    view.at("คำ", 1);
    view.shift();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: expect.stringMatching(/^คำชี้แจง/) }),
    );
    view.cleanup();
  });

  it("starts no scan on spaces or punctuation, and only on a word starting with a letter", () => {
    const view = englishBook("<p>Wait … 1984 “Go”</p>", { readerPopupCjkOnly: true });
    view.at("…");
    view.shift();
    view.at(" 1984");
    view.shift();
    view.at("1984", 2);
    view.shift();
    expect(view.report).not.toHaveBeenCalled();
    // CJK only applies to Japanese: English letters still look up.
    view.at("Go", 1);
    view.shift();
    expect(view.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "Go”" }));
    view.cleanup();
  });

  it("ends English sentences at . ! ? before whitespace, closing quotes, line breaks and the block", () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    doc.body.innerHTML =
      "<p>“Stop!” she said. Mr.Smith waved... and left? Yes\nNo more</p><p>Next block.</p>";
    const text = doc.querySelector("p")!.firstChild as Text;
    const sentence = (word: string, language?: "en" | "ja") => {
      const range = doc.createRange();
      range.setStart(text, text.data.indexOf(word));
      return sentenceAt(range, language);
    };
    expect(sentence("Stop", "en")).toBe("“Stop!”");
    expect(sentence("she", "en")).toBe("she said.");
    expect(sentence("Smith", "en")).toBe("Mr.Smith waved...");
    expect(sentence("left", "en")).toBe("and left?");
    expect(sentence("Yes", "en")).toBe("Yes");
    expect(sentence("more", "en")).toBe("No more");
    // Japanese ends sentences only at 。！？ and line breaks, as before.
    expect(sentence("left")).toBe("“Stop!” she said. Mr.Smith waved... and left? Yes");
    expect(sentence("left", "ja")).toBe(sentence("left"));
  });

  it("ends Arabic, Hindi and Greek sentences at their own marks, and Thai ones at spaces", () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    const sentence = (html: string, word: string, language: "ar" | "hi" | "el" | "th") => {
      doc.body.innerHTML = `<p>${html}</p>`;
      const text = doc.querySelector("p")!.firstChild as Text;
      const range = doc.createRange();
      range.setStart(text, text.data.indexOf(word));
      return sentenceAt(range, language);
    };
    expect(sentence("هل قرأت الكتاب؟ نعم قرأته.", "نعم", "ar")).toBe("نعم قرأته.");
    expect(sentence("हम घर गए। वह सो गया।", "वह", "hi")).toBe("वह सो गया।");
    expect(sentence("Τι κάνεις; Καλά.", "κάνεις", "el")).toBe("Τι κάνεις;");
    expect(sentence("ฉันกินข้าว แล้วไปนอน", "แล้ว", "th")).toBe("แล้วไปนอน");
  });
});
