import { describe, expect, it } from "vitest";
import { SpreadPlan } from "./fixedSpreads";
import { newPageLayout, sectionPages, sizePages } from "./pageLayout";
import { boxSpan, placeRange, placeToken } from "./place";

const page = (index: number, ...properties: string[]) => ({ index, properties });

describe("page sizes", () => {
  const size = (width: number, options: Partial<Parameters<typeof sizePages>[2]> = {}) => {
    const layout = newPageLayout(true);
    sizePages(
      layout,
      { width, height: 600 },
      { axis: "horizontal", fixed: false, chosen: false, ...options },
    );
    return layout;
  };

  it("shows two pages from 800 px, with the automatic gap between them", () => {
    expect(size(1000)).toMatchObject({
      divisor: 2,
      gap: 82,
      pageWidth: 500,
      columnWidth: 418,
      delta: 1000,
    });
    expect(size(799)).toMatchObject({ divisor: 1, pageWidth: 799, columnWidth: 799 });
  });

  it("turns vertical pages by the height, one at a time", () => {
    expect(size(1000, { axis: "vertical" })).toMatchObject({ divisor: 1, delta: 600, gap: 82 });
    expect(size(1000, { axis: "vertical", chosen: true, gap: 10 }).gap).toBe(40);
  });

  it("puts fixed-layout pages against each other", () => {
    expect(size(1000, { fixed: true, gap: 30 })).toMatchObject({ gap: 0, columnWidth: 500 });
  });

  it("ends a section on a whole spread", () => {
    expect(sectionPages(3, 2, undefined, false)).toBe(4);
    expect(sectionPages(3, 1, undefined, false)).toBe(3);
    // Beside an image page, the text takes the spread's other half.
    expect(sectionPages(2, 2, "text", false)).toBe(3);
    expect(sectionPages(3, 2, "text", false)).toBe(3);
    expect(sectionPages(1, 2, "image", true)).toBe(1);
    expect(sectionPages(1, 2, undefined, true)).toBe(2);
  });
});

describe("fixed-layout spreads", () => {
  it("finds the spread a page is on and those beside it", () => {
    const pages = [
      page(0, "page-spread-center"),
      page(1, "page-spread-left"),
      page(2, "page-spread-right"),
      page(3, "page-spread-left"),
    ];
    const plan = new SpreadPlan(pages, false);
    expect(plan.holding(pages[0]).alone).toBe("center");
    expect(plan.holding(pages[2]).pages).toEqual([pages[1], pages[2]]);
    expect(plan.beside(pages[1], 1)?.pages).toEqual([pages[3]]);
    expect(plan.beside(pages[2], -1)?.pages).toEqual([pages[0]]);
    expect(plan.beside(pages[3], 1)).toBeUndefined();
  });

  it("keeps a first page that declares the center between the two sides", () => {
    const pages = [page(0, "rendition:page-spread-center"), page(1), page(2)];
    const plan = new SpreadPlan(pages, false);
    expect(plan.holding(pages[0])).toEqual({ pages: [pages[0]], alone: "center" });
    expect(plan.beside(pages[0], 1)).toEqual({ pages: [pages[1], pages[2]] });
  });

  it("shows a page outside the reading order alone", () => {
    const plan = new SpreadPlan([page(0), page(1)], false);
    const aside = page(7);
    expect(plan.holding(aside)).toEqual({ pages: [aside], alone: "center" });
    expect(plan.beside(aside, 1)).toBeUndefined();
    expect(plan.has(aside)).toBe(false);
  });
});

describe("places in a section", () => {
  const section = (html: string) => {
    const parsed = document.implementation.createHTMLDocument("");
    parsed.body.innerHTML = html;
    return parsed;
  };
  const token = (parsed: Document, node: Node, offset: number) =>
    placeToken(parsed.body, { node, offset });

  it("measures along the pages in each direction", () => {
    const box = { left: 100, right: 150, top: 20, bottom: 40 };
    expect(boxSpan(box, { axis: "horizontal", rtl: false, width: 800 })).toEqual([100, 150]);
    expect(boxSpan(box, { axis: "horizontal", rtl: true, width: 800 })).toEqual([650, 700]);
    expect(boxSpan(box, { axis: "vertical", rtl: false, width: 800 })).toEqual([20, 40]);
  });

  it("finds a text place again, however the text is split into nodes", () => {
    const html = "<p>One</p><div>before <i>in</i> after the element</div>";
    const first = section(html);
    const text = first.querySelector("div")!.lastChild as Text;
    const split = text.splitText(6);
    const place = token(first, split, 4);
    const range = placeRange(section(html).body, place);
    expect(range.startContainer.textContent).toBe(" after the element");
    expect(range.startOffset).toBe(10);
    expect(range.collapsed).toBe(true);
  });

  it("finds a place between elements", () => {
    const parsed = section("<p>a</p><img><p>b</p>");
    const range = placeRange(parsed.body, token(parsed, parsed.body, 1));
    expect(range.startContainer).toBe(parsed.body);
    expect(range.startOffset).toBe(1);
    const empty = section("");
    expect(placeRange(empty.body, token(empty, empty.body, 0)).startContainer).toBe(empty.body);
  });

  it("refuses a place the section does not have", () => {
    const parsed = section("<div><p>a</p></div>");
    const place = token(parsed, parsed.querySelector("p")!.firstChild!, 1);
    expect(() => placeRange(section("").body, place)).toThrow();
  });
});
