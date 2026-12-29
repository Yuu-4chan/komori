import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitUntil } from "../../../test/wait";
import type { BookSection } from "./bookSource";
import { ScrolledView, type ScrollRules } from "./scrolledView";
import { SectionFrame } from "./sectionFrame";

// jsdom lays nothing out, so the reading area, the places and each section's length are
// given here: what is tested is which sections load, and that the text in view stays put.
const AREA = 500;

interface Options {
  count?: number;
  rules?: Partial<ScrollRules>;
  roomy?: boolean;
  markup?: (index: number) => Promise<string>;
  length?: (index: number) => number;
}

let host: HTMLElement;
let views: ScrolledView[] = [];
let lengthOf: (index: number) => number;

beforeEach(() => {
  const load = SectionFrame.prototype.load;
  vi.spyOn(SectionFrame.prototype, "load").mockImplementation(async function (
    this: SectionFrame,
    container,
    markup,
  ) {
    this.element.addEventListener(
      "load",
      () => {
        this.document.open();
        this.document.write(markup);
        this.document.close();
      },
      { once: true },
    );
    await load.call(this, container, markup);
  });
  vi.spyOn(SectionFrame.prototype, "scrolledLength").mockImplementation(function (
    this: SectionFrame,
  ) {
    return lengthOf(this.sectionIndex);
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(AREA);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(AREA);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (!this.hasAttribute("data-komori-section")) return new DOMRect(0, 0, AREA, AREA);
    const container = this.parentElement!;
    let top = -container.scrollTop;
    for (
      let before = this.previousElementSibling as HTMLElement | null;
      before;
      before = before.previousElementSibling as HTMLElement | null
    )
      top += parseFloat(before.style.height) || 0;
    return new DOMRect(0, top, AREA, parseFloat(this.style.height) || 0);
  });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  for (const view of views) view.destroy();
  views = [];
  host.remove();
  vi.restoreAllMocks();
});

function open({ count = 5, rules, roomy = true, markup, length = () => 1000 }: Options = {}) {
  lengthOf = length;
  const linear = (index: number) => index < 100;
  const sections: BookSection[] = Array.from({ length: count }, (_, index) => ({
    index,
    href: `${index}.xhtml`,
    linear: linear(index),
    prev: () => sections[index - 1],
    next: () => sections[index + 1],
  }));
  const loaded: number[] = [];
  const view = new ScrolledView(
    host,
    {
      sections: () => sections,
      section: (target) =>
        sections.find((section) => section.href === String(target ?? "0.xhtml").split("#")[0]),
      markup: async ({ index }) => {
        loaded.push(index);
        return markup
          ? markup(index)
          : `<html><head></head><body><p>Section ${index}</p></body></html>`;
      },
    },
    {
      axis: "vertical",
      direction: "ltr",
      needed: () => [],
      ahead: () => [],
      hidden: () => false,
      clipped: () => 0,
      sized: () => undefined,
      lengthChanged: () => undefined,
      arrived: () => undefined,
      opened: () => true,
      released: () => undefined,
      ...rules,
    },
    roomy,
  );
  views.push(view);
  /** Where a section's start lies in the reading area. */
  const startOf = (index: number) =>
    view.views
      .all()
      .find((place) => place.section.index === index)!
      .element.getBoundingClientRect().top;
  const shown = () => view.getContents().map((frame) => frame.sectionIndex);
  return { view, sections, loaded, startOf, shown };
}

describe("ScrolledView", () => {
  it("gives every section a place and opens at the one asked for", async () => {
    const { view, startOf, loaded } = open({ count: 40 });
    await view.display("20.xhtml");
    expect(view.views.all()).toHaveLength(40);
    expect(loaded[0]).toBe(20);
    expect(startOf(20)).toBe(0);
  });

  it("keeps the text in view still while the sections around it load", async () => {
    const { view, startOf, shown } = open({ count: 40, length: (index) => 300 + index * 40 });
    await view.display("20.xhtml");
    view.container.scrollTop += 100;
    await waitUntil(() => expect(shown()).toEqual(expect.arrayContaining([18, 19, 20, 21, 22])));
    expect(startOf(20)).toBe(-100);
  });

  it("keeps the text in view still when a section before it changes size", async () => {
    let grown = 1000;
    const { view, startOf, shown } = open({ length: (index) => (index === 1 ? grown : 1000) });
    await view.display("2.xhtml");
    await waitUntil(() => expect(shown()).toContain(1));
    grown = 1700;
    view
      .getContents()
      .find((frame) => frame.sectionIndex === 1)!
      .resizeCheck();
    expect(startOf(2)).toBe(0);
    expect(startOf(1)).toBe(-1700);
  });

  it("shows a section scrolled back into from its end", async () => {
    const { view, startOf, shown } = open({ length: (index) => (index === 1 ? 3000 : 600) });
    await view.display("2.xhtml");
    view.container.scrollTop -= 50;
    const next = startOf(2);
    await waitUntil(() => expect(shown()).toContain(1));
    expect(startOf(2)).toBe(next);
  });

  it("gives a section its width before the reader styles it", async () => {
    // A frame has no width of its own until the page around it is laid out, as asking for it does.
    const laidOut = new Set<unknown>();
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      laidOut.add(this);
      return AREA;
    });
    const { view } = open({ count: 1 });
    const styled: boolean[] = [];
    view.hooks.content.register((contents) => {
      styled.push(laidOut.has((contents as SectionFrame).element));
    });
    await view.display("0.xhtml");
    expect(styled).toEqual([true]);
  });

  it("keeps how far through a section the reader dragged when it loads", async () => {
    const { view, startOf, shown } = open({
      count: 30,
      length: (index) => (index === 20 ? 4000 : 1000),
    });
    await view.display("0.xhtml");
    // A quarter of the way through a section guessed at 1,000.
    view.container.scrollTop = 20_250;
    view.container.dispatchEvent(new Event("scroll"));
    await waitUntil(() => expect(shown()).toContain(20));
    expect(startOf(20)).toBe(-1000);
  });

  it("guesses lengths from the text counted, and a picture page as one reading area", async () => {
    const { view } = open({ count: 60, length: () => 1000 });
    await view.display("0.xhtml");
    view.estimate(
      Array.from({ length: 60 }, (_, index) => (index === 50 ? 3000 : index === 52 ? 5 : 1000)),
      new Set([51]),
    );
    const places = view.views.all();
    expect(places[50].length).toBe(3000);
    expect(places[51].length).toBe(AREA);
    // Short sections stay short, however long those measured are.
    expect(places[52].length).toBe(AREA / 4);
  });

  it("lets go of sections the reader leaves far behind, and keeps their length", async () => {
    const released = vi.fn();
    const { view, shown } = open({
      count: 90,
      length: (index) => (index === 1 ? 1300 : 1000),
      rules: { released },
    });
    await view.display("0.xhtml");
    await waitUntil(() => expect(shown()).toContain(1));
    await view.display("80.xhtml");
    await waitUntil(() => expect(shown()).not.toContain(1));
    expect(view.views.all()[1].length).toBe(1300);
    expect(released).toHaveBeenCalled();
  });

  it("keeps a section with sound, or with text selected in it", async () => {
    const { view, shown } = open({
      count: 90,
      markup: async (index) =>
        `<html><head></head><body><p>Text</p>${index === 0 ? "<audio></audio>" : ""}</body></html>`,
    });
    await view.display("0.xhtml");
    await waitUntil(() => expect(shown()).toEqual(expect.arrayContaining([1, 2])));
    const frame = view.getContents().find((shown) => shown.sectionIndex === 1)!;
    frame.document.getSelection()!.selectAllChildren(frame.document.body);
    await view.display("80.xhtml");
    await waitUntil(() => expect(shown()).not.toContain(2));
    expect(shown()).toEqual(expect.arrayContaining([0, 1]));
  });

  it("lays out the sections a chapter needs wherever they lie", async () => {
    const { view, shown } = open({ count: 60, rules: { needed: () => [[30, 33]] } });
    await view.display("0.xhtml");
    await view.settle();
    expect(shown()).toEqual(expect.arrayContaining([0, 30, 31, 32, 33]));
  });

  it("loads nothing around the text until the book shows", async () => {
    let opened = false;
    const { view, loaded, shown } = open({ rules: { opened: () => opened } });
    await view.display("2.xhtml");
    await view.settle();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(loaded).toEqual([2]);
    opened = true;
    view.rest();
    await waitUntil(() => expect(shown()).toEqual(expect.arrayContaining([1, 2, 3])));
  });

  it("leaves out a section that cannot be read, unless it is the one asked for", async () => {
    const { view, shown } = open({
      markup: async (index) => {
        if (index === 1) throw new Error("damaged");
        return "<html><head></head><body><p>Text</p></body></html>";
      },
      length: () => 200,
    });
    await view.display("0.xhtml");
    await view.settle();
    expect(shown()).toEqual(expect.arrayContaining([0, 2]));
    expect(view.views.all()[1].length).toBe(0);
    await expect(view.display("1.xhtml")).rejects.toThrow();
  });

  it("shows a section outside the reading order alone, and the book again after it", async () => {
    const { view } = open({ count: 101 });
    await view.display("3.xhtml");
    await view.display("100.xhtml");
    expect(view.views.all().map((place) => place.section.index)).toEqual([100]);
    await view.display("3.xhtml");
    expect(view.views.all()).toHaveLength(100);
  });

  it("measures the text again when its style changes, and lets go of the rest", async () => {
    let size = 1000;
    const { view, startOf, shown } = open({ count: 40, length: () => size });
    await view.display("20.xhtml");
    await waitUntil(() => expect(shown()).toContain(19));
    size = 1500;
    view.discard();
    expect(shown()).toEqual([20]);
    view.measureAgain();
    expect(view.views.all()[20].length).toBe(1500);
    expect(view.views.all()[5].length).toBe(1500);
    expect(startOf(20)).toBe(0);
  });

  it("stops at once when it is destroyed while a section loads", async () => {
    const { view } = open();
    const shown = view.display("2.xhtml");
    view.destroy();
    await expect(shown).resolves.toBeUndefined();
    expect(host.childElementCount).toBe(0);
  });
});
