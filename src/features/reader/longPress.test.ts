import { afterEach, describe, expect, it, vi } from "vitest";
import { longPressShift } from "./longPress";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
});

/** One text node laid out in 20 px cells from the origin, along a line or down a column. */
function page(text: string, direction: "ltr" | "rtl" | "down" = "ltr") {
  document.body.textContent = text;
  const node = document.body.firstChild as Text;
  const cell = (index: number) => (direction === "rtl" ? text.length - 1 - index : index) * 20;
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value(this: Range) {
      const at = cell(this.startOffset);
      return direction === "down"
        ? [{ left: 0, right: 20, top: at, bottom: at + 20, width: 20, height: 20 }]
        : [{ left: at, right: at + 20, top: 0, bottom: 20, width: 20, height: 20 }];
    },
  });
  Object.defineProperty(document, "caretPositionFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      const gap = Math.round((direction === "down" ? y : x) / 20);
      return { offsetNode: node, offset: direction === "rtl" ? text.length - gap : gap };
    },
  });
}

describe("longPressShift", () => {
  it("moves a press off the far half of a word's last character", () => {
    page("one two");
    // The e of "one": its near half gives the word.
    expect(longPressShift(document, 55, 10)).toEqual({ x: -10, y: 0 });
    page("one two", "down");
    expect(longPressShift(document, 10, 55)).toEqual({ x: 0, y: -10 });
    page("אבג דהו", "rtl");
    expect(longPressShift(document, 85, 10)).toEqual({ x: 10, y: 0 });
  });

  it("leaves a press that already selects the word it is on", () => {
    page("one two");
    // The near half of the last character, and inside the word.
    expect(longPressShift(document, 45, 10)).toBeNull();
    expect(longPressShift(document, 35, 10)).toBeNull();
    // Between the words, and on no text.
    expect(longPressShift(document, 75, 10)).toBeNull();
    expect(longPressShift(document, 55, 90)).toBeNull();
  });

  it("leaves a press on furigana", () => {
    page("one two");
    const text = document.body.firstChild!;
    document.body.innerHTML = "<ruby><rt></rt></ruby>";
    document.querySelector("rt")!.append(text);
    expect(longPressShift(document, 55, 10)).toBeNull();
  });
});
