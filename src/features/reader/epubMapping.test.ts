import { describe, expect, it } from "vitest";
// @ts-expect-error EPUB.js declares no module for its mapping source.
import Mapping from "epubjs/src/mapping";
import { halvedTextRange } from "./epubRenderer";

type Find = (this: unknown, node: Node, start: number, end: number) => Range;

// EPUB.js's page mapping finds a page's first and last words in the text node crossing its
// edge; the adapter finds the same words in a long node by halving.
describe("the page edges of a long paragraph", () => {
  const prototype = (Mapping as { prototype: Record<string, Find> }).prototype;
  // EPUB.js's own walk, before a Reader changes it.
  const walkStart = prototype.findTextStartRange;
  const walkEnd = prototype.findTextEndRange;

  type Layout = "ltr" | "rtl" | "vertical";
  // 100 words a page: 10 lines of 10 words; pages run along the axis 500 px apart.
  function paragraph(layout: Layout, words: number) {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const frameDocument = iframe.contentDocument!;
    // Some words are separated by two spaces, as in source text broken over lines.
    const text = Array.from({ length: words }, (_, index) =>
      index % 37 === 36 ? "word " : "word",
    ).join(" ");
    frameDocument.body.textContent = text;
    const node = frameDocument.body.firstChild!;
    const starts: number[] = [];
    for (let at = 0; at < text.length; at++) if (at === 0 || text[at - 1] === " ") starts.push(at);
    const probes = { count: 0 };
    const view = frameDocument.defaultView as unknown as { Range: typeof Range };
    Object.defineProperty(view.Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Range) {
        probes.count++;
        let word = 0;
        while (word + 1 < starts.length && starts[word + 1] <= this.startOffset) word++;
        const page = Math.floor(word / 100);
        const line = Math.floor((word % 100) / 10);
        const along = (word % 10) * 45;
        // An empty range, between two spaces, is a caret after its word.
        const size = this.collapsed ? 0 : 40;
        if (layout === "vertical") {
          const top = page * 500 + along + 40 - size;
          return { left: line * 20, right: line * 20 + 16, top, bottom: top + size };
        }
        const left = layout === "ltr" ? page * 500 + along + 40 - size : -page * 500 + 460 - along;
        return { left, right: left + size, top: line * 20, bottom: line * 20 + 16 };
      },
    });
    return { node, probes, remove: () => iframe.remove() };
  }

  const offsets = (range: Range | undefined) => range && [range.startOffset, range.endOffset];

  it.each(["ltr", "rtl", "vertical"] as const)(
    "finds the words EPUB.js's walk finds, in a few measurements (%s)",
    (layout) => {
      const words = 3_000;
      const frame = paragraph(layout, words);
      const MappingClass = Mapping as new (
        layout: object,
        direction: string,
        axis: string,
      ) => { horizontal: boolean; direction: string };
      const mapping = new MappingClass(
        {},
        layout === "rtl" ? "rtl" : "ltr",
        layout === "vertical" ? "vertical" : "horizontal",
      );
      for (const page of [0, 1, 7, 15, 29, 40]) {
        const [start, end] =
          layout === "rtl" ? [-page * 500, -page * 500 + 500] : [page * 500, page * 500 + 500];
        for (const edge of ["start", "end"] as const) {
          frame.probes.count = 0;
          const halved = halvedTextRange(mapping, frame.node, start, end, edge);
          expect(frame.probes.count).toBeLessThan(40);
          const walked = (edge === "start" ? walkStart : walkEnd).call(
            mapping,
            frame.node,
            start,
            end,
          );
          expect([page, edge, offsets(halved)]).toEqual([page, edge, offsets(walked)]);
        }
      }
      frame.remove();
    },
  );

  it("leaves a paragraph of fewer words to EPUB.js's walk", () => {
    const frame = paragraph("ltr", 300);
    const mapping = { horizontal: true, direction: "ltr" };
    expect(halvedTextRange(mapping, frame.node, 500, 1000, "start")).toBeUndefined();
    frame.remove();
  });
});
