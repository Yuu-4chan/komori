import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitUntil } from "../../../test/wait";
import type { BookSection } from "./bookSource";
import { PagedView, type PageLocation, type PageRules } from "./pagedView";
import { SectionFrame } from "./sectionFrame";

// jsdom lays nothing out: every section is one page long, and what is tested is which
// sections show, in what order they load, and what the reader is told.
interface Options {
  count?: number;
  rules?: Partial<PageRules>;
  readiesLast?: boolean;
  markup?: (index: number) => Promise<string>;
  /** The file of a section, where the spine repeats one. */
  href?: (index: number) => string;
}

let host: HTMLElement;
let views: PagedView[] = [];

beforeEach(() => {
  const load = SectionFrame.prototype.load;
  vi.spyOn(SectionFrame.prototype, "load").mockImplementation(async function (
    this: SectionFrame,
    container,
    markup,
  ) {
    // jsdom loads no srcdoc, measures no ranges and scrolls no document.
    this.element.addEventListener(
      "load",
      () => {
        const view = this.document.defaultView as unknown as typeof globalThis;
        view.Range.prototype.getBoundingClientRect ??= () => new DOMRect();
        view.Element.prototype.scrollTo ??= () => {};
        this.document.open();
        this.document.write(markup);
        this.document.close();
      },
      { once: true },
    );
    await load.call(this, container, markup);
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

function open({
  count = 5,
  rules,
  readiesLast = true,
  markup,
  href = (index) => `${index}.xhtml`,
}: Options = {}) {
  const sections: BookSection[] = Array.from({ length: count }, (_, index) => ({
    index,
    href: href(index),
    properties: [],
    linear: true,
    prev: () => sections[index - 1],
    next: () => sections[index + 1],
  }));
  const loaded: number[] = [];
  const view = new PagedView(
    host,
    {
      sections: () => sections,
      section: (target) =>
        target === undefined
          ? sections[0]
          : typeof target === "number"
            ? sections[target]
            : sections.find((section) => section.href === String(target).split("#")[0]),
      markup: async ({ index }) => {
        loaded.push(index);
        return markup
          ? markup(index)
          : `<html><head></head><body><p>Section ${index}</p></body></html>`;
      },
    },
    {
      fixed: false,
      spread: false,
      axis: "horizontal",
      direction: "ltr",
      gap: () => undefined,
      chosen: () => false,
      partner: () => undefined,
      textPartner: () => false,
      follow: () => {},
      follows: () => true,
      axisChanged: () => {},
      ...rules,
    },
    readiesLast,
  );
  views.push(view);
  const reported: PageLocation[] = [];
  view.on("relocated", (location: PageLocation) => reported.push(location));
  return { view, loaded, reported };
}

const shown = (view: PagedView) => view.getContents().map((frame) => frame.sectionIndex);
const waiting = (view: PagedView) =>
  [...view.container.querySelectorAll("iframe")].filter(
    (frame) => frame.style.visibility === "hidden",
  ).length;

describe("Komori's own pages", () => {
  it("shows a section and reports where it is", async () => {
    const { view, reported } = open();
    await view.display("2.xhtml");
    expect(shown(view)).toEqual([2]);
    expect(reported.at(-1)).toMatchObject({
      start: { index: 2, displayed: { page: 1, total: 1 } },
      atStart: false,
      atEnd: false,
    });
    await expect(view.display("missing.xhtml")).rejects.toThrow();
    expect(shown(view)).toEqual([2]);
  });

  it("shows the copy asked for by number of a document the spine repeats", async () => {
    const { view } = open({ href: (index) => `${index % 2}.xhtml` });
    await view.display(2);
    expect(shown(view)).toEqual([2]);
    await view.display("0.xhtml");
    expect(shown(view)).toEqual([0]);
  });

  it("lays out the sections on each side ahead, and shows them without loading again", async () => {
    const { view, loaded } = open();
    await view.display("2.xhtml");
    await waitUntil(() => expect(loaded).toEqual([2, 3, 1]));
    await waitUntil(() => expect(waiting(view)).toBe(2));
    await view.next();
    expect(shown(view)).toEqual([3]);
    await view.prev();
    expect(shown(view)).toEqual([2]);
    expect(loaded.filter((index) => index === 2 || index === 3)).toEqual([2, 3]);
  });

  it("turns back to the last page of the section before", async () => {
    vi.spyOn(SectionFrame.prototype, "measure").mockImplementation(() => 3);
    const { view } = open({ count: 2 });
    Object.defineProperties(view.container, {
      clientWidth: { value: 600 },
      clientHeight: { value: 800 },
    });
    view.sizePages();
    await view.display("1.xhtml");
    const page = () => {
      const { index, displayed } = view.currentLocation()!.start;
      return [index, displayed.page, displayed.total];
    };
    expect(page()).toEqual([1, 1, 3]);
    await view.prev();
    expect(page()).toEqual([0, 3, 3]);
    await view.prev();
    expect(page()).toEqual([0, 2, 3]);
    await view.next();
    await view.next();
    expect(page()).toEqual([1, 1, 3]);
  });

  it("readies only the next section where memory is short", async () => {
    const { view, loaded } = open({ readiesLast: false });
    await view.display("2.xhtml");
    await waitUntil(() => expect(loaded).toEqual([2, 3]));
    await view.next();
    await waitUntil(() => expect(loaded).toEqual([2, 3, 4]));
    await waitUntil(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(2));
  });

  it("lays a section out again once the book's style changed", async () => {
    const { view, loaded } = open({ count: 2 });
    await view.display("0.xhtml");
    await waitUntil(() => expect(waiting(view)).toBe(1));
    view.discardKept();
    expect(waiting(view)).toBe(0);
    await view.next();
    expect(loaded).toEqual([0, 1, 1]);
  });

  it("counts the pages again when they are laid out for another size", async () => {
    let pages = 2;
    vi.spyOn(SectionFrame.prototype, "measure").mockImplementation(() => pages);
    const { view } = open({ count: 1 });
    await view.display("0.xhtml");
    expect(view.currentLocation()?.end.displayed.total).toBe(2);
    pages = 9;
    view.updateLayout();
    expect(view.currentLocation()?.end.displayed.total).toBe(9);
  });

  it("does not play the sound of a section out of sight", async () => {
    const { view, loaded } = open({
      count: 2,
      markup: async (index) =>
        `<html><body>${index ? "<audio autoplay></audio>" : "<p>a</p>"}</body></html>`,
    });
    await view.display("0.xhtml");
    await waitUntil(() => expect(loaded).toEqual([0, 1]));
    await waitUntil(() => expect(waiting(view)).toBe(0));
    await view.next();
    expect(shown(view)).toEqual([1]);
  });

  it("keeps the page in sight until the next one shows", async () => {
    let release = () => {};
    const { view } = open({
      count: 2,
      markup: (index) =>
        index
          ? new Promise((resolve) => (release = () => resolve("<html><body>b</body></html>")))
          : Promise.resolve("<html><body>a</body></html>"),
    });
    await view.display("0.xhtml");
    const [first] = view.getContents() as SectionFrame[];
    view.clear();
    expect(view.getContents()).toEqual([]);
    const turned = view.display("1.xhtml");
    await waitUntil(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(1));
    expect(first.shown).toBe(true);
    await waitUntil(() => {
      release();
      return turned;
    });
    await turned;
    expect(first.shown).toBe(false);
    expect(shown(view)).toEqual([1]);
  });

  it("stays on the page, and says so, where a turn cannot lead anywhere", async () => {
    const { view, reported } = open({
      count: 2,
      markup: async (index) => {
        if (index) throw new Error("unreadable");
        return "<html><body>a</body></html>";
      },
    });
    await view.display("0.xhtml");
    const before = reported.length;
    await view.prev();
    await view.next();
    expect(shown(view)).toEqual([0]);
    expect(reported.length).toBe(before + 2);
  });

  it("shows an image page and its partner together", async () => {
    const pairs: Record<number, number> = { 1: 2, 2: 1 };
    const { view } = open({ rules: { partner: (index) => pairs[index] } });
    await view.display("0.xhtml");
    await view.next();
    expect(shown(view)).toEqual([1, 2]);
    await view.next();
    expect(shown(view)).toEqual([3]);
    await view.prev();
    expect(shown(view)).toEqual([1, 2]);
  });

  it("shows the readable page of a pair, and turns past it", async () => {
    const pairs: Record<number, number> = { 1: 2, 2: 1 };
    const { view } = open({
      rules: { partner: (index) => pairs[index] },
      markup: async (index) => {
        if (index === 1) throw new Error("unreadable");
        return "<html><body>a</body></html>";
      },
    });
    await view.display("0.xhtml");
    await view.next();
    expect(shown(view)).toEqual([2]);
    await view.next();
    expect(shown(view)).toEqual([3]);
    await view.prev();
    expect(shown(view)).toEqual([2]);
    await view.prev();
    expect(shown(view)).toEqual([0]);
    await view.display("3.xhtml");
    await expect(view.display("1.xhtml")).rejects.toThrow("unreadable");
    expect(shown(view)).toEqual([3]);
  });

  it("keeps only the sections beside the last page of a quick run of turns", async () => {
    const { view } = open({ count: 12 });
    await view.display("0.xhtml");
    for (let turn = 0; turn < 6; turn++) {
      await view.next();
      await new Promise((resolve) => setTimeout(resolve, 5 * turn));
    }
    expect(shown(view)).toEqual([6]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(view.container.querySelectorAll("iframe")).toHaveLength(3);
  });

  it("shows the section asked for when its writing turns out to leave no pairs", async () => {
    // The pair is known before the section's vertical writing is.
    const pairs: Record<number, number> = { 1: 2, 2: 1 };
    let vertical = false;
    const { view } = open({
      rules: {
        partner: (index) => (vertical ? undefined : pairs[index]),
        axisChanged: () => (vertical = true),
      },
      markup: async () => `<html style="writing-mode: vertical-rl"><body>a</body></html>`,
    });
    await view.display("1.xhtml");
    expect(vertical).toBe(true);
    expect(shown(view)).toEqual([1]);
  });

  it("follows an in-book link through the reader", async () => {
    const { view } = open({
      markup: async () =>
        `<html><head><base href="http://book/text/"></head><body><a href="../b.xhtml#n">x</a>` +
        `<a id="out" href="https://example.com/">y</a></body></html>`,
    });
    await view.display("0.xhtml");
    const [frame] = view.getContents();
    const followed = (frame.followLink = vi.fn());
    frame.document.querySelector<HTMLElement>("a")!.click();
    expect(followed).toHaveBeenCalledWith("/b.xhtml#n");
    expect(frame.document.getElementById("out")!.getAttribute("target")).toBe("_blank");
  });
});
