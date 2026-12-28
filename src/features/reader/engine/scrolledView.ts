import type { BookSection, BookSource } from "./bookSource";
import { SectionFrame, type ScrollAxis } from "./sectionFrame";

/** Spine indexes from one to another, both included. */
export type SectionRange = [from: number, to: number];

/** What the reader decides about its scrolled sections, asked for as they change. */
export interface ScrollRules {
  /** The way the book scrolls, and the way its text reads. */
  axis: ScrollAxis;
  direction: "ltr" | "rtl";
  /** The sections that must be laid out where the book is, wherever they lie. */
  needed(): SectionRange[];
  /** The sections to have ready besides those near the reading area. */
  ahead(): SectionRange[];
  /** Whether a section shows nothing now, being outside the shown chapter. */
  hidden(element: HTMLElement): boolean;
  /** How much of a section is clipped before the shown chapter. */
  clipped(element: HTMLElement): number;
  /** Sections changed size: what is clipped is measured again. */
  sized(): void;
  /** The length the book scrolls changed. */
  lengthChanged(): void;
  /** A section in view has loaded after the reader scrolled to it. */
  arrived(): void;
  /** Whether the book shows: nothing out of sight loads before, to open sooner. */
  opened(): boolean;
  /** Sections far from the reading area were let go. */
  released(): void;
}

type Hook = (frame: SectionFrame) => unknown;
type Listener = (...args: never[]) => void;

/** How far around the reading area sections are laid out, in reading areas. */
const NEAR = 1;
const AHEAD = { roomy: 4, small: 2 };
/** How far a section stays laid out, and how many beside those in view always do. */
const KEPT = { roomy: 12, small: 4 };
const KEPT_BESIDE = 2;
/** A section whose text follows its frame's own height is measured no more often than this. */
const MEASURES = 3;
const REST_TIMEOUT_MS = 500;

/** A section's place in the book, which holds its frame only while the reader is near. */
export class ScrolledSection {
  readonly element: HTMLElement;
  frame?: SectionFrame;
  /** Settles once the section is laid out, or cannot be. */
  loading?: Promise<void>;
  /** Its section is laid out in it. */
  displayed = false;
  /** Its length along the reading order, and whether that was measured or is a guess. */
  length = 0;
  measured = false;
  /** It could not be read, and is left out until the reader asks for it. */
  unreadable = false;

  constructor(
    readonly section: BookSection,
    document: Document,
  ) {
    this.element = document.createElement("div");
    this.element.setAttribute("data-komori-section", String(section.index));
    this.element.style.cssText = "position:relative;overflow:hidden;flex:none";
  }

  get iframe(): HTMLIFrameElement | undefined {
    return this.frame?.element;
  }

  get contents(): SectionFrame | undefined {
    return this.displayed ? this.frame : undefined;
  }
}

/**
 * A book that scrolls. Every section has its place from the start, at a length guessed from
 * its text, so the book has its whole length at once; only the sections near the reader hold
 * a frame. Whatever changes length around the text in view, that text stays where it is.
 */
export class ScrolledView {
  readonly settings: { axis: ScrollAxis; direction: string };
  /** The reader's page settings, which a scrolled book has none of. */
  readonly layout = { height: 0, settings: {} as { direction?: string } };
  readonly container: HTMLElement;
  private places: ScrolledSection[] = [];
  private area = { width: 0, height: 0 };
  /** Lengths measured for the layout shown now, by section. */
  private lengths = new Map<number, number>();
  private text?: { characters: number[]; images: Set<number> };
  /** The characters in the measured sections the guesses were last made from. */
  private guessedFrom = 0;
  /** The section last asked for, kept with those near the reading area. */
  private kept?: number;
  private linear: BookSection[];
  private tasks: Promise<unknown> = Promise.resolve();
  private listeners = new Map<string, Set<Listener>>();
  private contentHooks: Hook[] = [];
  private holding = false;
  /** A section asked for is loading, and nothing else is to slow it down. */
  private displaying = false;
  private scrollFrame?: number;
  private cancelRest?: () => void;
  private resting = 0;
  private destroyed = false;

  readonly started = Promise.resolve();
  readonly hooks = { content: { register: (hook: Hook) => void this.contentHooks.push(hook) } };
  readonly views = {
    all: () => this.places,
    displayed: () => this.places.filter((place) => place.displayed),
  };

  constructor(
    host: HTMLElement,
    private source: BookSource,
    private rules: ScrollRules,
    /** Whether there is memory for more sections out of sight. */
    private roomy: boolean,
  ) {
    this.settings = { axis: rules.axis, direction: rules.direction };
    this.linear = source.sections().filter((section) => section.linear);
    this.container = host.ownerDocument.createElement("div");
    this.container.setAttribute("data-komori-scroll", "");
    this.container.style.cssText = "width:100%;height:100%;overflow-anchor:none";
    this.arrangeContainer();
    host.append(this.container);
    this.container.addEventListener("scroll", this.onScroll, { passive: true });
  }

  /** The adapter reaches the sections through EPUB.js's names for them. */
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
    return this.places.flatMap((place) => place.contents ?? []);
  }

  private get vertical(): boolean {
    return this.settings.axis === "vertical";
  }

  private get rtl(): boolean {
    return !this.vertical && this.settings.direction === "rtl";
  }

  private arrangeContainer(): void {
    const { style } = this.container;
    style.overflowX = this.vertical ? "hidden" : "scroll";
    style.overflowY = this.vertical ? "scroll" : "hidden";
    style.display = this.vertical ? "block" : "flex";
    style.direction = this.settings.direction;
  }

  direction(direction: string): void {
    this.settings.direction = direction;
    this.arrangeContainer();
    for (const place of this.places) place.frame?.placeFrom(this.rtl);
  }

  updateAxis(axis: ScrollAxis): void {
    if (axis === this.settings.axis) return;
    this.clear();
    this.settings.axis = axis;
    this.arrangeContainer();
  }

  /** Let go of every section, as each is made again for another writing mode. */
  clear(): void {
    this.resting++;
    for (const place of this.places) {
      this.release(place);
      place.element.remove();
    }
    this.places = [];
    this.lengths.clear();
  }

  // Lengths and positions

  /** A box's start and end along the reading order. */
  private span(rect: DOMRect): [number, number] {
    if (this.vertical) return [rect.top, rect.bottom];
    return this.rtl ? [-rect.right, -rect.left] : [rect.left, rect.right];
  }

  private spanOf(place: ScrolledSection): [number, number] {
    return this.span(place.element.getBoundingClientRect());
  }

  private get view(): [number, number] {
    return this.span(this.container.getBoundingClientRect());
  }

  private get reach(): number {
    return (this.vertical ? this.area.height : this.area.width) || 1000;
  }

  private scrollReading(distance: number): void {
    if (this.vertical) this.container.scrollTop += distance;
    else this.container.scrollLeft += this.rtl ? -distance : distance;
  }

  private setLength(place: ScrolledSection, length: number): void {
    place.length = length;
    const { style } = place.element;
    style.width = `${this.vertical ? this.area.width : length}px`;
    style.height = `${this.vertical ? length : this.area.height}px`;
  }

  /** The places in view, or the first one after the reading area's start. */
  private inView(reach = 0): ScrolledSection[] {
    const [start, end] = this.view;
    const found: ScrolledSection[] = [];
    // A section that ends within a pixel of the area's start is before it.
    const first = firstIndex(this.places, (place) => this.spanOf(place)[1] > start - reach + 1);
    for (const place of this.places.slice(first)) {
      const [from, to] = this.spanOf(place);
      if (from >= end + reach) break;
      if (to > from && !this.rules.hidden(place.element)) found.push(place);
    }
    return found;
  }

  /**
   * Change the lengths of sections and keep the text in view where it is: the first section
   * in view that shows text, or without one the first place there. One that is `arriving`
   * there, laid out for the first time, keeps how far through it the reader is.
   */
  private hold(change: () => void, arriving?: ScrolledSection): void {
    if (this.holding) return change();
    this.holding = true;
    try {
      const shown = this.inView();
      const anchor = shown.find((place) => place.displayed && place !== arriving) ?? shown[0];
      const start = () => this.spanOf(anchor)[0] + this.rules.clipped(anchor.element);
      const before = anchor && start();
      const { length } = anchor ?? { length: 0 };
      const read = anchor === arriving && length ? (this.view[0] - before) / length : 0;
      change();
      this.rules.sized();
      if (anchor) {
        const moved = start() - before;
        const further = read > 0 ? read * (anchor.length - length) : 0;
        if (moved + further) this.scrollReading(moved + further);
      }
    } finally {
      this.holding = false;
    }
    this.rules.lengthChanged();
  }

  /** A guess at a section's length: its share of the text, or that of the sections measured. */
  private guesses(): (place: ScrolledSection) => number {
    const page = this.reach;
    const sizes = [...this.lengths].filter(([, length]) => length > 0);
    const { text } = this;
    if (text) {
      let length = 0;
      let counted = 0;
      for (const [index, size] of sizes) {
        const count = text.characters[index];
        if (!count || text.images.has(index)) continue;
        length += size;
        counted += count;
      }
      this.guessedFrom = counted;
      if (counted)
        return ({ section: { index } }) => {
          const count = text.characters[index];
          if (!count || text.images.has(index)) return page;
          // A few words still take a heading's room.
          return Math.round(Math.max(page / 4, (count * length) / counted));
        };
    }
    // Never less than the reading area: a short title page says nothing of the chapters, and
    // short guesses would bring them all into view, to be loaded at once.
    const total = sizes.reduce((sum, [, length]) => sum + length, 0);
    const average = Math.max(page, Math.round(total / (sizes.length || 1)));
    return () => average;
  }

  /** Guess again once far more text is measured than the guesses were made from. */
  private guessBetter(): void {
    const { text } = this;
    if (!text) return;
    let measured = 0;
    for (const [index, length] of this.lengths)
      if (length && !text.images.has(index)) measured += text.characters[index] ?? 0;
    if (measured > this.guessedFrom * 2) this.guessLengths();
  }

  private guessLengths(): void {
    const guess = this.guesses();
    this.hold(() => {
      for (const place of this.places) if (!place.measured) this.setLength(place, guess(place));
    });
  }

  /** Take the text counted in each section, which its length is guessed from. */
  estimate(characters: number[], images: Set<number>): void {
    this.text = { characters, images };
    if (!this.destroyed) this.guessLengths();
  }

  /** Lay a loaded section out for the reading area. */
  private format(frame: SectionFrame): void {
    const { width, height } = this.area;
    frame.layOutScrolled(this.settings.axis, this.vertical ? width : height, this.rtl);
  }

  /** A loaded section's length. Its frame takes it, which can change it again. */
  private measure(frame: SectionFrame): number {
    const { axis } = this.settings;
    let length = frame.scrolledLength(axis);
    for (let pass = 1; pass < MEASURES; pass++) {
      frame.setLength(axis, length);
      const settled = frame.scrolledLength(axis);
      if (settled === length) return length;
      length = settled;
    }
    frame.setLength(axis, length);
    return length;
  }

  private take(place: ScrolledSection, length: number): void {
    place.measured = true;
    this.lengths.set(place.section.index, length);
    this.setLength(place, length);
  }

  private remeasure(place: ScrolledSection): void {
    if (!place.frame || !place.displayed) return;
    const length = this.measure(place.frame);
    if (length !== place.length) this.hold(() => this.take(place, length));
  }

  /** Measure every section laid out again, after a change to how their text shows. */
  measureAgain(): void {
    const shown = this.places.filter((place) => place.displayed);
    const lengths = shown.map((place) => this.measure(place.frame!));
    this.hold(() => shown.forEach((place, index) => this.take(place, lengths[index])));
    this.guessLengths();
  }

  /** Lay the sections out for the reading area as it is now. */
  updateLayout(): void {
    this.readArea();
    this.discard();
    for (const place of this.places) if (place.displayed) this.format(place.frame!);
    this.measureAgain();
  }

  private readArea(): void {
    const { clientWidth, clientHeight } = this.container;
    this.area = { width: clientWidth, height: clientHeight };
  }

  /**
   * Let go of the sections out of sight, and of every length measured, before the text
   * changes size. Those in view follow the change at once.
   */
  discard(): void {
    const needed = new Set([...this.inView(), ...this.within(this.rules.needed())]);
    for (const place of this.places) {
      if (needed.has(place) && place.displayed) continue;
      if (place.displayed && !this.mayRelease(place)) continue;
      this.release(place);
      place.measured = place.unreadable;
    }
    this.lengths.clear();
    this.rules.released();
    this.rest();
  }

  // Loading

  private within(ranges: SectionRange[]): ScrolledSection[] {
    return ranges.flatMap(([from, to]) =>
      this.places.slice(
        firstIndex(this.places, (place) => place.section.index >= from),
        firstIndex(this.places, (place) => place.section.index > to),
      ),
    );
  }

  private load(place: ScrolledSection): Promise<void> {
    if (place.displayed || place.unreadable) return Promise.resolve();
    if (place.loading) return place.loading;
    const frame = new SectionFrame(place.section, place.element, (from, path) =>
      from.emit("linkClicked", path),
    );
    place.frame = frame;
    const loading = this.layOut(place, frame).finally(() => {
      if (place.loading === loading) place.loading = undefined;
    });
    place.loading = loading;
    return loading;
  }

  private async layOut(place: ScrolledSection, frame: SectionFrame): Promise<void> {
    try {
      const markup = await this.source.markup(place.section);
      // Its size reaches the section's own styles and media queries as it loads.
      frame.setSize(this.area.width, this.area.height);
      await frame.load(place.element, markup);
      this.format(frame);
      await Promise.all(this.contentHooks.map((hook) => hook(frame)));
      if (frame.released) return;
      // The reading area can have changed while it loaded.
      this.format(frame);
      place.displayed = true;
      // The reader styles and watches what shows before it is seen.
      this.emit("rendered", place.section, place);
      const length = this.measure(frame);
      this.hold(() => this.take(place, length), place);
      frame.show();
      frame.onMeasured = () => this.remeasure(place);
    } catch {
      if (frame.released) return;
      // A section that cannot be read takes no room.
      this.release(place);
      place.unreadable = true;
      this.hold(() => this.take(place, 0));
    }
  }

  private release(place: ScrolledSection): void {
    place.frame?.release();
    place.frame = undefined;
    place.loading = undefined;
    place.displayed = false;
  }

  /** Whether a section can go: not one with sound or video, or with text selected in it. */
  private mayRelease({ frame }: ScrolledSection): boolean {
    return !!frame?.keepable && (frame.document.getSelection()?.isCollapsed ?? true);
  }

  /** Lay out the sections in view and those the shown chapter needs, until all are. */
  async settle(): Promise<void> {
    while (!this.destroyed) {
      const waiting = [...this.inView(), ...this.within(this.rules.needed())].filter(
        (place) => !place.displayed && !place.unreadable,
      );
      if (!waiting.length) break;
      await Promise.all(waiting.map((place) => this.load(place)));
    }
    this.rest();
  }

  /** Lay out sections wherever they lie, as those of a chapter about to show. */
  async prepare(ranges: SectionRange[]): Promise<void> {
    const waiting = this.within(ranges).filter((place) => !place.displayed && !place.unreadable);
    if (waiting.length) await Promise.all(waiting.map((place) => this.load(place)));
  }

  private onScroll = () => {
    if (this.scrollFrame !== undefined) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = undefined;
      if (this.destroyed || this.displaying) return;
      const shown = this.inView().filter((place) => !place.displayed && !place.unreadable);
      for (const place of this.inView(NEAR * this.reach)) void this.load(place);
      // The reading point waits for the text in view.
      if (shown.length)
        void Promise.all(shown.map((place) => this.load(place))).then(() => {
          if (!this.destroyed) this.rules.arrived();
        });
      this.rest();
    });
  };

  /** Once the reader rests, lay out what is a little further and let go of what is far. */
  rest(): void {
    this.cancelRest?.();
    this.cancelRest = undefined;
    if (!this.rules.opened()) return;
    const resting = ++this.resting;
    this.cancelRest = whenIdle(() => {
      this.cancelRest = undefined;
      if (this.destroyed) return;
      const room = this.roomy ? "roomy" : "small";
      const needed = this.within(this.rules.needed());
      const ahead = this.within(this.rules.ahead());
      const asked = this.kept === undefined ? [] : this.within([[this.kept, this.kept]]);
      const shown = this.inView();
      const beside = (count: number) => {
        if (!shown.length) return [];
        const from = this.places.indexOf(shown[0]) - count;
        const to = this.places.indexOf(shown[shown.length - 1]) + count;
        return this.places.slice(Math.max(0, from), to + 1);
      };
      const kept = new Set([
        ...needed,
        ...ahead,
        ...asked,
        ...beside(KEPT_BESIDE),
        ...this.inView(KEPT[room] * this.reach),
      ]);
      let released = false;
      for (const place of this.places) {
        if (!place.frame || kept.has(place)) continue;
        if (place.displayed && !this.mayRelease(place)) continue;
        this.release(place);
        released = true;
      }
      if (released) this.rules.released();
      const wanted = new Set([
        ...needed,
        ...this.inView(NEAR * this.reach),
        ...beside(1),
        ...ahead,
        ...this.inView(AHEAD[room] * this.reach),
      ]);
      void (async () => {
        // One at a time, as the reader goes on reading meanwhile.
        for (const place of wanted) {
          if (this.destroyed || resting !== this.resting) return;
          if (!place.displayed) await this.load(place);
          this.guessBetter();
        }
      })();
    });
  }

  // Navigation

  /** One navigation at a time, in the order asked for. */
  private queue<T>(task: () => Promise<T>): Promise<T | undefined> {
    const run = () => (this.destroyed ? Promise.resolve(undefined) : task());
    const result = this.tasks.then(run, run);
    this.tasks = result.catch(() => undefined);
    return result;
  }

  /** Give every section its place. One outside the reading order shows alone. */
  private placeSections(section: BookSection): void {
    if (this.places.some((place) => place.section === section)) return;
    for (const place of this.places) {
      this.release(place);
      place.element.remove();
    }
    const sections = this.linear.includes(section) ? this.linear : [section];
    const { ownerDocument } = this.container;
    this.places = sections.map((item) => new ScrolledSection(item, ownerDocument));
    for (const place of this.places) {
      const length = this.lengths.get(place.section.index);
      if (length === undefined) continue;
      place.measured = true;
      place.length = length;
    }
    const guess = this.guesses();
    for (const place of this.places)
      this.setLength(place, place.measured ? place.length : guess(place));
    this.container.append(...this.places.map((place) => place.element));
    this.rules.sized();
  }

  /** Scroll to a section's start, once it is laid out. */
  display(target?: string): Promise<unknown> {
    return this.queue(async () => {
      if (!this.area.width) this.readArea();
      const section = this.source.section(target);
      if (!section) throw new Error("No such section");
      this.placeSections(section);
      this.kept = section.index;
      const place = this.places.find((item) => item.section === section)!;
      const align = () => this.scrollReading(this.spanOf(place)[0] - this.view[0]);
      align();
      place.unreadable = false;
      // What comes before is not waited for: it moves nothing once it is laid out.
      this.displaying = true;
      try {
        while (!place.displayed) {
          await this.load(place);
          if (this.destroyed) return;
          if (place.unreadable) throw new Error("Section cannot be read");
        }
      } finally {
        this.displaying = false;
      }
      if (this.places.some((item) => !item.measured)) this.guessLengths();
      align();
      this.report();
      this.rest();
    });
  }

  currentLocation(): { start: { index: number }; end: { index: number } } | undefined {
    const shown = this.inView();
    const first = shown[0];
    if (!first) return undefined;
    return {
      start: { index: first.section.index },
      end: { index: shown[shown.length - 1].section.index },
    };
  }

  reportLocation(): void {
    this.report();
  }

  private report(): void {
    this.emit("relocated", this.currentLocation());
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelRest?.();
    if (this.scrollFrame !== undefined) cancelAnimationFrame(this.scrollFrame);
    this.container.removeEventListener("scroll", this.onScroll);
    for (const place of this.places) this.release(place);
    this.places = [];
    this.listeners.clear();
    this.contentHooks = [];
    this.container.remove();
  }
}

/** The first of some items, in order, that a condition true from it on holds for. */
function firstIndex<T>(items: T[], from: (item: T) => boolean): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (from(items[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

function whenIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(task, { timeout: REST_TIMEOUT_MS });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(task, 50);
  return () => clearTimeout(id);
}
