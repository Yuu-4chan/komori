import type { BookSection, BookSource } from "./bookSource";
import { SpreadPlan, type FixedSpread } from "./fixedSpreads";
import {
  newPageLayout,
  sectionPages,
  sizePages,
  type PageAxis,
  type PageLayout,
  type SpreadRole,
} from "./pageLayout";
import { boxSpan, pageEnd, pageStart, placeToken } from "./place";
import { SectionFrame } from "./sectionFrame";

/** What the reader decides about its pages, asked for as each is laid out. */
export interface PageRules {
  /** A fixed-layout book, whose pages keep their own size and sides. */
  fixed: boolean;
  /** Whether two pages are shown where they fit, until the reader chooses. */
  spread: boolean;
  /** The way the first section is taken to be written, until it has loaded. */
  axis: PageAxis;
  /** The page progression the book opens in. */
  direction: "ltr" | "rtl";
  /** The space between two pages; undefined for the automatic one. */
  gap(): number | undefined;
  /** Whether the reader chose how many pages to show. */
  chosen(): boolean;
  /** The section that shares a spread with one, and whether that one is the text of the two. */
  partner(index: number): number | undefined;
  textPartner(index: number): boolean;
  /** Take a section's own direction before it is laid out for display. */
  follow(document: Document): void;
  /** Whether a section reads in the direction now shown, so it can be made ready ahead. */
  follows(document: Document): boolean;
  /** The shown pages' axis changed. */
  axisChanged(axis: PageAxis): void;
}

export interface PageLocation {
  atStart: boolean;
  atEnd: boolean;
  start: PagePlace;
  end: PagePlace;
}

interface PagePlace {
  index: number;
  href?: string;
  /** The place in the section's text, which `SectionFrame.range` finds. */
  cfi: string;
  displayed: { page: number; total: number };
}

type Hook = (frame: SectionFrame) => unknown;
type Listener = (...args: never[]) => void;

/** Images of a section made ready ahead that are decoded with it. */
const DECODED_AHEAD = 2;
const PREPARE_TIMEOUT_MS = 1000;

/**
 * A book in pages. The sections shown lie end to end on a strip that a turn moves by a
 * spread; each has a frame the size of the reading area, scrolled inside to the part of the
 * strip in view. Moving a section's box by its frame's place gives its place on screen, as
 * if the frame held the whole section.
 *
 * The sections before and after them are laid out while the reader reads, or kept from when
 * they were shown, so turning to either only changes which frames show.
 */
export class PagedView {
  readonly settings: { axis: PageAxis; direction: string } = {
    axis: "horizontal",
    direction: "ltr",
  };
  readonly layout: PageLayout;
  readonly container: HTMLElement;
  _stageSize = { width: 0, height: 0 };
  /** The sections shown, in reading order. */
  private frames: SectionFrame[] = [];
  /** Laid out and out of sight, by section. */
  private kept = new Map<number, SectionFrame>();
  private leaving: SectionFrame[] = [];
  private position = 0;
  private total = 0;
  private revision = 0;
  private tasks: Promise<unknown> = Promise.resolve();
  private listeners = new Map<string, Set<Listener>>();
  private contentHooks: Hook[] = [];
  private found?: PageLocation;
  private cancelPreparing?: () => void;
  private preparing = 0;
  /** Sections left out of the spread they share, as they could not be read. */
  private unreadable = new Set<number>();
  private plans = new Map<string, SpreadPlan<BookSection>>();
  private linear: BookSection[];
  private destroyed = false;

  readonly started = Promise.resolve();
  readonly hooks = { content: { register: (hook: Hook) => void this.contentHooks.push(hook) } };
  readonly views = { all: () => [...this.frames] };

  constructor(
    host: HTMLElement,
    private source: BookSource,
    private rules: PageRules,
    /** Have the sections before ready as well as those to come. */
    private readiesLast: boolean,
  ) {
    this.settings.axis = rules.fixed ? "horizontal" : rules.axis;
    this.settings.direction = rules.direction;
    this.layout = newPageLayout(rules.spread);
    this.layout.settings.direction = rules.direction;
    this.linear = source.sections().filter((section) => section.linear);
    this.container = host.ownerDocument.createElement("div");
    this.container.setAttribute("data-komori-pages", "");
    // Clipped rather than hidden: nothing may scroll the pages sideways.
    this.container.style.cssText = "position:relative;width:100%;height:100%;overflow:clip";
    host.append(this.container);
  }

  /** The adapter reaches the pages through EPUB.js's names for them. */
  get manager(): this {
    return this;
  }

  on(event: string, listener: Listener): void {
    const all = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, all.add(listener));
  }

  off(event: string, listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? [])
      (listener as (...args: unknown[]) => void)(...args);
  }

  getContents(): SectionFrame[] {
    return [...this.frames];
  }

  /** Size the pages for the reading area as it is now. */
  sizePages(): void {
    const { container } = this;
    this._stageSize = { width: container.clientWidth, height: container.clientHeight };
    sizePages(this.layout, this._stageSize, {
      axis: this.settings.axis,
      fixed: this.rules.fixed,
      gap: this.rules.gap(),
      chosen: this.rules.chosen(),
    });
  }

  /** Lay the shown sections out again, keeping the spread shown by its number. */
  updateLayout(): void {
    const spread = this.layout.delta ? Math.round(this.position / this.layout.delta) : 0;
    this.sizePages();
    this.discardKept();
    if (!this.frames.length) return;
    for (const frame of this.frames) {
      this.format(frame);
      // A place past the old last page can be shown at once, before the text reports its size.
      this.count(frame);
    }
    this.arrange();
    this.moveTo(spread * this.layout.delta);
  }

  direction(direction: string): void {
    this.settings.direction = direction;
    this.layout.settings.direction = direction;
    this.updateLayout();
  }

  /** Forget the shown sections. They stay in sight until the next ones show. */
  clear(): void {
    this.leaving.push(...this.frames);
    this.frames = [];
    this.position = 0;
    this.found = undefined;
    this.discardKept();
  }

  /** Let go of the sections out of sight, whose style or layout is no longer the book's. */
  discardKept(): void {
    const current = this.frames.filter((frame) => frame.key === this.keyOf(frame.sectionIndex));
    this.revision++;
    for (const frame of current) frame.key = this.keyOf(frame.sectionIndex);
    this.cancelPreparing?.();
    this.cancelPreparing = undefined;
    for (const frame of this.kept.values()) frame.release();
    this.kept.clear();
  }

  /** What a section is laid out for now. */
  private keyOf(index: number): string {
    const partner = this.rules.fixed ? undefined : this.rules.partner(index);
    return [this.revision, this.settings.axis, this.settings.direction, partner].join();
  }

  private role(index: number): SpreadRole {
    if (this.rules.fixed || this.rules.partner(index) === undefined) return undefined;
    return this.rules.textPartner(index) ? "text" : "image";
  }

  private get paired(): boolean {
    return this.rules.fixed && this.layout.divisor === 2;
  }

  private plan(): SpreadPlan<BookSection> {
    const { direction } = this.settings;
    let plan = this.plans.get(direction);
    if (!plan) this.plans.set(direction, (plan = new SpreadPlan(this.linear, direction === "rtl")));
    return plan;
  }

  /** The sections shown together with one, and the side of the spread one alone is on. */
  private spreadOf(section: BookSection): FixedSpread<BookSection> {
    if (this.paired) return this.plan().holding(section);
    const partner = this.rules.fixed ? undefined : this.rules.partner(section.index);
    const other = partner === undefined ? undefined : this.source.section(partner);
    if (!other) return { pages: [section] };
    return { pages: other.index < section.index ? [other, section] : [section, other] };
  }

  private neighbor(step: 1 | -1): FixedSpread<BookSection> | undefined {
    const edge = step > 0 ? this.frames.at(-1)?.section : this.frames[0]?.section;
    if (!edge) return undefined;
    if (this.paired && this.plan().has(edge)) return this.plan().beside(edge, step);
    const beside = (section: BookSection) =>
      (step > 0 ? section.next() : section.prev()) as BookSection | undefined;
    let next = beside(edge);
    // A page whose partner alone could be read is passed over, not tried at every turn.
    if (next && this.unreadable.has(next.index)) next = beside(next);
    return next ? this.spreadOf(next) : undefined;
  }

  /** Lay a loaded section out for the pages as they are. */
  private format(frame: SectionFrame): void {
    const { layout, settings } = this;
    frame.key = this.keyOf(frame.section.index);
    if (!this.rules.fixed) {
      frame.layOutColumns(layout, settings.axis === "vertical", settings.direction);
      return;
    }
    const spread = this.paired ? this.plan().holding(frame.section) : undefined;
    const place =
      spread && !spread.alone
        ? spread.pages[0].index === frame.section.index
          ? "first"
          : "second"
        : (spread?.alone ?? "center");
    const rtl = settings.direction === "rtl";
    // Each page of a spread lies against its spine, and a page alone in the center.
    const side = place === "center" ? 0.5 : (place === "first") !== rtl ? 1 : 0;
    frame.layOutFixed(layout.columnWidth, layout.height, side);
  }

  /** Begin a section's frame: loaded, laid out and measured, out of sight. */
  private begin(section: BookSection, ahead: boolean): SectionFrame {
    const frame = new SectionFrame(section, this.container, (from, path) =>
      from.emit("linkClicked", path),
    );
    frame.key = this.keyOf(section.index);
    frame.ready = (async () => {
      const markup = await this.source.markup(section);
      // Its size reaches the section's own styles and media queries as it loads.
      frame.setSize(
        this.rules.fixed ? this.layout.columnWidth : this.layout.width,
        this.layout.height,
      );
      await frame.load(this.container, markup);
      if (!this.rules.fixed) {
        const axis = frame.writingMode().startsWith("vertical") ? "vertical" : "horizontal";
        if (ahead) {
          // The pages are laid out one way at a time, the way of those shown.
          if (axis !== this.settings.axis || !this.rules.follows(frame.document))
            throw new Error("Not laid out ahead");
        } else {
          this.follow(axis);
          this.rules.follow(frame.document);
        }
      }
      if (ahead && !frame.keepable) throw new Error("Not laid out ahead");
      this.format(frame);
      await Promise.all(this.contentHooks.map((hook) => hook(frame)));
      if (frame.released) throw new Error("Section released");
      this.count(frame);
      if (ahead)
        await Promise.all(
          [...frame.document.images]
            .slice(0, DECODED_AHEAD)
            .map((image) => image.decode?.().catch(() => undefined)),
        );
      frame.onMeasured = () => this.remeasure(frame);
    })();
    frame.ready.catch(() => frame.release());
    return frame;
  }

  private follow(axis: PageAxis): void {
    if (axis === this.settings.axis) return;
    this.settings.axis = axis;
    this.rules.axisChanged(axis);
    this.sizePages();
  }

  /** The length of one page along the strip. */
  private get pageLength(): number {
    return this.settings.axis === "vertical" ? this.layout.height : this.layout.pageWidth;
  }

  private count(frame: SectionFrame): void {
    if (this.rules.fixed) {
      frame.reached = frame.pages = 1;
      frame.extent = this.layout.columnWidth;
      return;
    }
    frame.reached = frame.measure(this.pageLength);
    frame.pages = sectionPages(
      frame.reached,
      this.layout.divisor,
      this.role(frame.section.index),
      this.settings.axis === "horizontal" &&
        !!frame.document.querySelector("[data-komori-page-image]"),
    );
    frame.extend(frame.pages * this.pageLength);
  }

  private remeasure(frame: SectionFrame): void {
    this.found = undefined;
    const { pages } = frame;
    this.count(frame);
    if (frame.pages === pages || !this.frames.includes(frame)) return;
    this.arrange();
    this.moveTo(this.position);
  }

  /** The frame of a section, taken from those kept when it is laid out as it should be. */
  private frameOf(section: BookSection): SectionFrame {
    const kept = this.kept.get(section.index);
    if (kept) {
      this.kept.delete(section.index);
      if (!kept.released && kept.key === this.keyOf(section.index)) return kept;
      kept.release();
    }
    return this.begin(section, false);
  }

  /**
   * Load a spread's sections, one at a time: each may change how pages are laid out. One that
   * cannot be read leaves the other to show alone, unless it is the section asked for.
   */
  private async load(sections: BookSection[], needed?: BookSection): Promise<SectionFrame[]> {
    const loaded: SectionFrame[] = [];
    let failed: { error: unknown; needed: boolean } | undefined;
    for (const section of sections) {
      try {
        const shown = this.frames.find((frame) => frame.section.index === section.index);
        if (shown) {
          loaded.push(shown);
          continue;
        }
        let frame = this.frameOf(section);
        loaded.push(frame);
        try {
          await frame.ready;
        } catch (error) {
          if (this.destroyed || !frame.released) throw error;
          // Made ready ahead, it turned out not to be laid out as the pages shown are.
          loaded.pop();
          frame = this.begin(section, false);
          loaded.push(frame);
          await frame.ready;
        }
      } catch (error) {
        loaded.pop()?.release();
        failed = { error, needed: section === needed };
        if (failed.needed) break;
      }
    }
    if (failed && !failed.needed && loaded.length)
      for (const { index } of sections)
        if (!loaded.some((frame) => frame.sectionIndex === index)) this.unreadable.add(index);
    if (failed && (failed.needed || !loaded.length)) {
      for (const frame of loaded) if (!this.frames.includes(frame)) frame.release();
      throw failed.error;
    }
    return loaded;
  }

  /** Show the spread that holds a section, at a place found once its sections are in. */
  private async show(
    section: BookSection,
    place: (frames: SectionFrame[]) => number,
    needed?: BookSection,
  ): Promise<void> {
    const same = (frames: SectionFrame[]) =>
      frames.length === this.frames.length &&
      frames.every((frame, at) => frame === this.frames[at]);
    let spread = this.spreadOf(section);
    let frames = await this.load(spread.pages, needed);
    if (this.destroyed) return;
    // A section can turn the pages another way, which changes what its spread holds.
    const settled = this.spreadOf(section);
    if (settled.pages.length !== spread.pages.length) {
      const stray = frames.filter(
        (frame) =>
          !this.frames.includes(frame) && !settled.pages.some((page) => page === frame.section),
      );
      for (const frame of stray) frame.release();
      for (const frame of frames)
        if (!stray.includes(frame) && !this.frames.includes(frame))
          this.kept.set(frame.sectionIndex, frame);
      frames = await this.load(settled.pages, needed);
      if (this.destroyed) return;
      spread = settled;
    }
    // One laid out before the last of them changed the pages is laid out again.
    for (const frame of frames)
      if (frame.key !== this.keyOf(frame.sectionIndex)) {
        this.format(frame);
        this.count(frame);
      }
    if (!same(frames)) {
      const left = [...this.leaving, ...this.frames.filter((frame) => !frames.includes(frame))];
      const arrived = frames.filter((frame) => !this.frames.includes(frame));
      this.leaving = [];
      this.frames = frames;
      this.found = undefined;
      // The reader styles and watches what shows before it is seen.
      for (const frame of arrived) this.emit("rendered", frame.section, frame);
      // That can change the length of one laid out ahead, as furigana does.
      for (const frame of arrived) this.count(frame);
      this.arrange(spread);
      this.moveTo(place(frames));
      for (const frame of left) {
        frame.hide();
        const index = frame.section.index;
        if (this.readiesLast && frame.key === this.keyOf(index) && frame.keepable)
          this.kept.set(index, frame);
        // Taking an old section down would delay the new page's frame.
        else afterPaint(() => frame.release());
      }
    } else {
      this.arrange(spread);
      this.moveTo(place(frames));
    }
    this.report();
    this.prepare();
  }

  /** Place the shown sections end to end. */
  private arrange(spread = this.frames.length ? this.spreadOf(this.frames[0].section) : undefined) {
    // A page alone on its spread's second side, or in its center, moves along by as much.
    let start = 0;
    if (this.paired && spread?.alone)
      start = { first: 0, second: this.layout.pageWidth, center: this.layout.pageWidth / 2 }[
        spread.alone
      ];
    for (const frame of this.frames) {
      frame.start = start;
      start += frame.extent;
    }
    const { delta } = this.layout;
    this.total = Math.max(1, Math.ceil(Math.round(start) / delta)) * delta;
  }

  /** Bring the spread that holds a place on the strip into view. */
  private moveTo(place: number): void {
    const { delta, width, height } = this.layout;
    const vertical = this.settings.axis === "vertical";
    const last = Math.max(0, this.total - delta);
    this.position = Math.min(last, Math.max(0, Math.floor((place + 1) / delta) * delta));
    this.found = undefined;
    for (const frame of this.frames) {
      const length = vertical ? height : this.rules.fixed ? frame.extent : width;
      const inside = Math.min(
        Math.max(0, frame.extent - length),
        Math.max(0, this.position - frame.start),
      );
      const offset = frame.start - this.position + inside;
      frame.scrollTo(inside);
      const { style } = frame.element;
      const rtl = this.settings.direction === "rtl";
      const left = vertical ? 0 : rtl ? width - length - offset : offset;
      style.left = `${left}px`;
      style.top = `${vertical ? offset : 0}px`;
      // A section shorter than its frame leaves the rest of the spread to the next one.
      const spare = Math.max(0, length - (frame.extent - inside));
      style.clipPath = spare
        ? vertical
          ? `inset(0px 0px ${spare}px 0px)`
          : rtl
            ? `inset(0px 0px 0px ${spare}px)`
            : `inset(0px ${spare}px 0px 0px)`
        : "";
      style.visibility = "visible";
      style.pointerEvents = "";
    }
  }

  /** How far the pages have moved along the strip. */
  get scroll(): [number, number] {
    return this.settings.axis === "vertical" ? [0, this.position] : [this.position, 0];
  }

  /** The place on the strip of a box measured in a shown section's document. */
  private placeOf(frame: SectionFrame, box: Parameters<typeof boxSpan>[0]): number {
    return frame.start + frame.scroll + boxSpan(box, frame.flow)[0];
  }

  /** One navigation at a time, in the order asked for. */
  private queue<T>(task: () => Promise<T>): Promise<T | undefined> {
    const run = () => (this.destroyed ? Promise.resolve(undefined) : task());
    const result = this.tasks.then(run, run);
    this.tasks = result.catch(() => undefined);
    return result;
  }

  /** Show a section, or the element in it that a target's fragment names. */
  display(target?: string): Promise<unknown> {
    return this.queue(async () => {
      if (!this._stageSize.width) this.sizePages();
      const section = this.source.section(target);
      if (!section) throw new Error("No such section");
      const place = (frames: SectionFrame[]) => {
        const frame = frames.find((shown) => shown.section.index === section.index) ?? frames[0];
        const id = fragment(target);
        const boxes = id ? frame.document.getElementById(id)?.getClientRects() : undefined;
        if (!boxes?.length || this.rules.fixed) return frame.start;
        return Math.min(...Array.from(boxes, (box) => this.placeOf(frame, box)));
      };
      await this.show(section, place, section);
    });
  }

  /** Bring a box measured in a shown section's document into view. */
  showBox(frame: SectionFrame, box: Parameters<typeof boxSpan>[0]): void {
    if (this.destroyed || !this.frames.includes(frame)) return;
    if (!this.rules.fixed) this.moveTo(this.placeOf(frame, box));
    this.report();
  }

  next(): Promise<unknown> {
    return this.queue(() => this.turn(1));
  }

  prev(): Promise<unknown> {
    return this.queue(() => this.turn(-1));
  }

  private async turn(step: 1 | -1): Promise<void> {
    const place = this.position + step * this.layout.delta;
    if (this.frames.length && place > -1 && place < this.total - 1) {
      this.moveTo(place);
      this.report();
      return;
    }
    const section = this.neighbor(step)?.pages.at(step > 0 ? 0 : -1);
    try {
      if (section) return await this.show(section, () => (step > 0 ? 0 : Infinity));
    } catch {
      // A section that cannot be read leaves the page shown as it is.
    }
    this.report();
  }

  currentLocation(): PageLocation | undefined {
    if (!this.frames.length || this.destroyed) return undefined;
    if (this.found) return this.found;
    const { delta } = this.layout;
    const inView = this.frames.filter(
      ({ start, extent }) =>
        start < this.position + delta - 1 && start + extent > this.position + 1,
    );
    const first = inView[0] ?? this.frames[0];
    const last = inView.at(-1) ?? first;
    const length = this.rules.fixed ? delta : this.pageLength;
    const page = (frame: SectionFrame, place: number) =>
      Math.min(frame.pages, Math.max(1, Math.floor((place - frame.start + 1) / length) + 1));
    const body = first.document.body;
    // An edge of the area in view, as the section's frame measures its boxes.
    const edge = (frame: SectionFrame, place: number) => place - frame.start - frame.scroll;
    const start: PagePlace = {
      index: first.section.index,
      href: first.section.href,
      cfi: placeToken(
        body,
        pageStart(body, first.flow, Math.max(edge(first, this.position), -first.scroll)),
      ),
      displayed: { page: page(first, Math.max(first.start, this.position)), total: first.pages },
    };
    const to = Math.min(last.start + last.extent, this.position + delta);
    const end: PagePlace = {
      index: last.section.index,
      href: last.section.href,
      cfi: placeToken(last.document.body, pageEnd(last.document.body, last.flow, edge(last, to))),
      displayed: { page: page(last, to - length / 2), total: last.pages },
    };
    this.found = {
      start,
      end,
      atStart: start.index === this.linear[0]?.index && start.displayed.page === 1,
      atEnd: end.index === this.linear.at(-1)?.index && end.displayed.page >= end.displayed.total,
    };
    // Something that moves the text without a word to the pages, such as shown furigana,
    // is noticed by the next task.
    setTimeout(() => (this.found = undefined));
    return this.found;
  }

  reportLocation(): void {
    this.report();
  }

  private report(): void {
    const location = this.currentLocation();
    if (location) this.emit("relocated", location);
  }

  /** Lay out the sections on each side of this spread once the reader rests on it. */
  private prepare(): void {
    this.cancelPreparing?.();
    const { revision } = this;
    this.cancelPreparing = whenIdle(() => {
      this.cancelPreparing = undefined;
      if (this.destroyed || revision !== this.revision) return;
      const next = this.neighbor(1)?.pages ?? [];
      const last = this.readiesLast ? (this.neighbor(-1)?.pages ?? []) : [];
      const wanted = new Set([...next, ...last].map((section) => section.index));
      for (const [index, frame] of this.kept)
        if (!wanted.has(index)) {
          this.kept.delete(index);
          frame.release();
        }
      const preparing = ++this.preparing;
      void (async () => {
        for (const section of [...next, ...last]) {
          const { index } = section;
          // Another spread shows by now, with sections of its own to make ready.
          if (this.destroyed || revision !== this.revision || preparing !== this.preparing) return;
          if (this.kept.has(index)) continue;
          if (this.frames.some((frame) => frame.section.index === index)) continue;
          const frame = this.begin(section, true);
          this.kept.set(index, frame);
          await frame.ready.catch(() => {
            if (this.kept.get(index) === frame) this.kept.delete(index);
          });
        }
      })();
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.discardKept();
    this.destroyed = true;
    for (const frame of [...this.frames, ...this.leaving]) frame.release();
    this.frames = [];
    this.leaving = [];
    this.found = undefined;
    this.listeners.clear();
    this.contentHooks = [];
    this.container.remove();
  }
}

function fragment(target: string | undefined): string | undefined {
  const id = target?.split("#")[1];
  if (!id) return undefined;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

function afterPaint(task: () => void): void {
  requestAnimationFrame(() => setTimeout(task));
}

function whenIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(task, { timeout: PREPARE_TIMEOUT_MS });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(task, 50);
  return () => clearTimeout(id);
}
