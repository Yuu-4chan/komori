import { afterEach, describe, expect, it, vi } from "vitest";
import { dropCapFit, fitDropCaps } from "./dropCaps";

const georgia = { ascent: 0.92, descent: 0.22, capHeight: 0.69 };

describe("dropped capitals", () => {
  it.each([1.2, 1.65, 2.4])("stand on whole lines at a line height of %s", (multiple) => {
    const textSize = 20;
    const lineHeight = textSize * multiple;
    const fit = dropCapFit({ textSize, lineHeight, capSize: 50, text: georgia, cap: georgia });
    const baseline = (size: number, line: number) =>
      (line - (georgia.ascent + georgia.descent) * size) / 2 + georgia.ascent * size;
    const foot = fit.shift + baseline(fit.size, fit.lineHeight);
    const firstLine = baseline(textSize, lineHeight);
    expect(fit.lines).toBeGreaterThanOrEqual(2);
    expect(foot).toBeCloseTo(firstLine + (fit.lines - 1) * lineHeight);
    expect(foot - georgia.capHeight * fit.size).toBeCloseTo(
      firstLine - georgia.capHeight * textSize,
    );
  });

  it("keeps the number of lines nearest the book's own size", () => {
    const at = (capSize: number) =>
      dropCapFit({ textSize: 20, lineHeight: 30, capSize, text: georgia, cap: georgia }).lines;
    expect([at(40), at(65), at(110)]).toEqual([2, 2, 3]);
  });

  describe("in a section", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      document.head.replaceChildren();
      document.body.replaceChildren();
    });

    const section = (markup: string) => {
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        measureText: () => ({
          fontBoundingBoxAscent: 92,
          fontBoundingBoxDescent: 22,
          actualBoundingBoxAscent: 69,
        }),
      } as unknown as never);
      document.head.innerHTML =
        "<style>p { font-size: 20px; line-height: 33px } " +
        ".cap { float: left; font-size: 50px } .big { font-size: 50px }</style>";
      document.body.innerHTML = markup;
      return document.querySelector<HTMLElement>("#cap")!;
    };

    it("fits a floated capital, and gives the book's own layout back", () => {
      const cap = section('<p><span id="cap" class="cap">I</span>T is a truth</p>');
      const before = document.body.innerHTML;
      fitDropCaps(document, true);
      expect(cap.getAttribute("data-komori-drop-cap")).toBe("element");
      expect(cap.style.getPropertyValue("--komori-drop-cap-line")).toBe("66.00px");
      fitDropCaps(document, true);
      expect(document.querySelectorAll("style[data-komori-drop-cap-style]")).toHaveLength(1);
      fitDropCaps(document, false);
      expect(cap.hasAttribute("data-komori-drop-cap")).toBe(false);
      expect(cap.style).toHaveLength(0);
      expect(document.querySelector("style[data-komori-drop-cap-style]")).toBeNull();
      expect(document.body.innerHTML.replace(' style=""', "")).toBe(before);
    });

    it.each([
      ["a large letter that is not floated", '<p><span id="cap" class="big">I</span>T is</p>'],
      ["a floated letter after text", '<p>It <span id="cap" class="cap">I</span> is</p>'],
      ["a floated word", '<p><span id="cap" class="cap">Note</span> text</p>'],
      ["a floated number", '<p><span id="cap" class="cap">1</span> text</p>'],
    ])("leaves %s alone", (_, markup) => {
      const cap = section(markup);
      fitDropCaps(document, true);
      expect(cap.hasAttribute("data-komori-drop-cap")).toBe(false);
    });
  });
});
