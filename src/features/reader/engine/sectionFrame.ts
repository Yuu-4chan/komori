import type { BookSection } from "./bookSource";
import type { PageLayout } from "./pageLayout";
import { boxSpan, placeRange, placeToken, type PageFlow } from "./place";

const XHTML = "http://www.w3.org/1999/xhtml";
/** The way a view scrolls: down, or sideways for vertical text. */
export type ScrollAxis = "vertical" | "horizontal";

/** An address with a host or a protocol of its own, which leads out of the book. */
const OUTSIDE = /:\/\/|^\s*mailto:/i;
/** Set on the root of a section in columns, which run past the frame's own edges. */
export const PAGES = "data-komori-pages";
/** A rounding error in a measured edge, which reaches no page of its own. */
const EDGE = 1;

/**
 * One section in a frame of its own. The frame is the size of the reading area and never
 * runs scripts; the section's columns run past it, and it is scrolled to a page.
 */
export class SectionFrame {
  readonly element: HTMLIFrameElement;
  /** Settles once the section is laid out in pages, or fails when it cannot be shown. */
  ready!: Promise<void>;
  /** What the section was laid out for: one laid out for something else is made again. */
  key = "";
  /** The pages its content reaches, and those it takes on the strip of shown sections. */
  reached = 1;
  pages = 1;
  /** Where it starts on the strip, and how long it is there. */
  start = 0;
  extent = 0;
  released = false;
  flow: PageFlow = { axis: "horizontal", rtl: false, width: 0 };
  /** The section's content was measured again and may take other pages. */
  onMeasured?: () => void;
  private abandon?: () => void;
  private scrolled = 0;
  private resize = () => this.resizeCheck();

  constructor(
    readonly section: BookSection,
    container: HTMLElement,
    private onLink: (frame: SectionFrame, path: string) => void,
  ) {
    const element = container.ownerDocument.createElement("iframe");
    element.setAttribute("sandbox", "allow-same-origin");
    element.setAttribute("scrolling", "no");
    element.style.cssText =
      "position:absolute;left:0;top:0;border:0;margin:0;visibility:hidden;pointer-events:none";
    this.element = element;
  }

  get iframe(): HTMLIFrameElement {
    return this.element;
  }

  /** The adapter's handle on the section's document, as EPUB.js calls it. */
  get contents(): this {
    return this;
  }

  get document(): Document {
    return this.element.contentDocument!;
  }

  get sectionIndex(): number {
    return this.section.index;
  }

  get shown(): boolean {
    return this.element.style.visibility === "visible";
  }

  /** Load the section's markup, its stylesheets, fonts and images included. */
  async load(container: HTMLElement, markup: string): Promise<void> {
    if (this.released) throw new Error("Section released");
    await new Promise<void>((resolve, reject) => {
      this.abandon = () => reject(new Error("Section released"));
      this.element.onload = () => resolve();
      this.element.srcdoc = markup;
      container.append(this.element);
    });
    this.abandon = undefined;
    // A section can load before the page around it is laid out, and its viewport is then still
    // empty: a margin limited to a share of its width reads as none until its frame has one.
    void this.element.offsetWidth;
    this.followLinks();
    const view = this.document.defaultView!;
    // Nothing the browser does to bring something into view, such as a selection dragged
    // past the page's edge, moves the section off its page.
    view.addEventListener("scroll", () => this.scrollTo(this.scrolled), { passive: true });
    // A font that arrives late reflows the text without resizing anything around it.
    this.document.fonts?.addEventListener?.("loadingdone", this.resize);
    // So does a part of the text the reader folds or unfolds.
    this.document.addEventListener("toggle", this.resize, true);
  }

  /** The size of the frame. A fixed-layout page has one page's, another section the area's. */
  setSize(width: number, height: number): void {
    this.element.style.width = `${width}px`;
    this.element.style.height = `${height}px`;
  }

  writingMode(): string {
    const { document } = this;
    return document.defaultView?.getComputedStyle(document.documentElement).writingMode ?? "";
  }

  /** Lay a reflowable section out in columns, a page's or a spread's to each frame's width. */
  layOutColumns(layout: PageLayout, vertical: boolean, direction: string | undefined): void {
    const { width, height, gap } = layout;
    const { document } = this;
    const root = document.documentElement;
    const body = document.body;
    this.setSize(width, height);
    // The root scrolls, whatever the book asks, and the columns run out of the body.
    root.style.setProperty("overflow", "hidden", "important");
    root.setAttribute(PAGES, "");
    const style = body.style;
    if (!vertical && direction === "rtl") root.style.setProperty("direction", "rtl");
    const outer = `${gap / 2}px`;
    for (const [property, value, important] of [
      ["overflow", "visible", true],
      ["width", `${width}px`, false],
      ["height", `${height}px`, false],
      ["margin", "0", true],
      ["padding-top", vertical ? outer : "20px", vertical],
      ["padding-bottom", vertical ? outer : "20px", vertical],
      ["padding-left", vertical ? "20px" : outer, !vertical],
      ["padding-right", vertical ? "20px" : outer, !vertical],
      ["box-sizing", "border-box", false],
      ["max-width", "inherit", false],
      ["column-fill", "auto", false],
      ["column-gap", `${gap}px`, false],
      ["column-width", `${vertical ? height - gap : layout.columnWidth}px`, false],
    ] as const)
      style.setProperty(property, value, important ? "important" : "");
    const shown = document.defaultView!.getComputedStyle(body);
    const rtl = !vertical && shown.direction === "rtl";
    // The columns run as the body does, and only the root's own direction reaches them.
    if (!vertical && !rtl && direction === "rtl")
      root.style.setProperty("direction", "ltr", "important");
    this.flow = { axis: vertical ? "vertical" : "horizontal", rtl, width };
    this.limitImages(layout, shown);
  }

  /** Keep images on one page: no wider than its column and a little shorter than the page. */
  private limitImages(layout: PageLayout, body: CSSStyleDeclaration): void {
    const across = (parseFloat(body.paddingLeft) || 0) + (parseFloat(body.paddingRight) || 0);
    const along = (parseFloat(body.paddingTop) || 0) + (parseFloat(body.paddingBottom) || 0);
    const limits =
      `max-width:${layout.columnWidth - across}px !important;` +
      `max-height:${(layout.height - along) * 0.95}px !important;break-inside:avoid;`;
    const rule = `img{${limits}object-fit:contain;box-sizing:border-box}svg{${limits}}`;
    const { document } = this;
    let style = document.querySelector("style[data-komori-page-limits]");
    if (!style) {
      style = document.createElementNS(XHTML, "style");
      style.setAttribute("data-komori-page-limits", "");
      (document.head ?? document.documentElement).append(style);
    }
    if (style.textContent !== rule) style.textContent = rule;
  }

  /** The size a fixed-layout page declares for itself. */
  private declaredSize(): { width: number; height: number } | undefined {
    const content =
      this.document.querySelector("meta[name='viewport']")?.getAttribute("content") ?? "";
    const read = (name: string) =>
      Number.parseInt(new RegExp(`${name}\\s*=\\s*([^,]*)`).exec(content)?.[1] ?? "", 10);
    const width = read("width");
    const height = read("height");
    return width > 0 && height > 0 ? { width, height } : undefined;
  }

  /**
   * Fit a fixed-layout page whole in a width and height, `side` of its spare width (from 0
   * to 1) on its left and centered from top to bottom. One without a size is left as it is.
   */
  layOutFixed(width: number, height: number, side: number): void {
    this.setSize(width, height);
    this.flow = { axis: "horizontal", rtl: false, width };
    const { document } = this;
    const { style } = document.body;
    document.documentElement.style.setProperty("overflow", "hidden");
    const page = this.declaredSize();
    if (!page) return;
    const scale = Math.min(width / page.width, height / page.height);
    // A hundredth of a pixel is finer than any screen, and keeps the scale's rounding error
    // out of the margins.
    const pixels = (value: number) => `${Math.round(value * 100) / 100}px`;
    style.width = `${page.width}px`;
    style.height = `${page.height}px`;
    style.transformOrigin = "top left";
    style.transform = `scale(${scale})`;
    // A background is not scaled with the page.
    style.backgroundSize = `${page.width * scale}px ${page.height * scale}px`;
    style.backgroundColor = "transparent";
    style.marginLeft = pixels((width - page.width * scale) * side);
    style.marginTop = pixels((height - page.height * scale) / 2);
  }

  /** The pages of `length` the section's content reaches. */
  measure(length: number): number {
    const { document } = this;
    const range = document.createRange();
    range.selectNodeContents(document.body);
    const content = range.getBoundingClientRect();
    if (!content.width && !content.height) return 1;
    const [body] = boxSpan(document.body.getBoundingClientRect(), this.flow);
    const [, end] = boxSpan(content, this.flow);
    return Math.max(1, Math.floor((end - body - EDGE) / length) + 1);
  }

  /** Give the section's root the length of its pages, so its last one can be scrolled to. */
  extend(extent: number): void {
    this.extent = extent;
    const { style } = this.document.documentElement;
    const vertical = this.flow.axis === "vertical";
    style.setProperty(vertical ? "height" : "width", `${extent}px`, "important");
    style.setProperty(vertical ? "max-height" : "max-width", "none", "important");
  }

  /**
   * Lay a section out whole, for a view that scrolls through it: as wide as the reading area,
   * or as high for vertical text, and as long as its text.
   */
  layOutScrolled(axis: ScrollAxis, across: number, rtl: boolean): void {
    this.flow = { axis: "vertical", rtl: false, width: 0 };
    this.placeFrom(rtl);
    const frame = this.element.style;
    const { style } = this.document.body;
    const size = `${across}px`;
    if (axis === "vertical") {
      frame.width = size;
      style.width = size;
    } else {
      frame.height = size;
      style.height = size;
    }
    style.setProperty("padding", axis === "vertical" ? `0 ${across / 12}px` : "0");
    style.setProperty("margin", "0");
    style.setProperty("box-sizing", "border-box");
  }

  /** Text read right to left starts at the right, which is what shows when it is clipped. */
  placeFrom(rtl: boolean): void {
    const { style } = this.element;
    style.left = rtl ? "auto" : "0";
    style.right = rtl ? "0" : "auto";
  }

  /** The length of a section laid out whole, along the way it scrolls. */
  scrolledLength(axis: ScrollAxis): number {
    const { document } = this;
    const range = document.createRange();
    range.selectNodeContents(document.body);
    const content = range.getBoundingClientRect();
    if (axis === "vertical") return Math.max(0, Math.round(content.bottom));
    const style = document.defaultView!.getComputedStyle(document.body);
    const sides = [
      style.paddingLeft,
      style.paddingRight,
      style.marginLeft,
      style.marginRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].reduce((sum, side) => sum + (parseFloat(side) || 0), 0);
    // The fraction rounded away would clip the last line at the frame's edge.
    return Math.ceil(Math.round(content.width + sides) + 0.5);
  }

  /** Give the frame the length of its section, so that nothing in it scrolls. */
  setLength(axis: ScrollAxis, length: number): void {
    this.element.style[axis === "vertical" ? "height" : "width"] = `${length}px`;
  }

  show(): void {
    const { style } = this.element;
    style.visibility = "visible";
    style.pointerEvents = "";
  }

  /** Scroll the section by a distance along its pages. */
  scrollTo(distance: number): void {
    this.scrolled = distance;
    const root = this.document?.documentElement;
    if (!root) return;
    const left = this.flow.axis === "vertical" ? 0 : this.flow.rtl ? -distance : distance;
    const top = this.flow.axis === "vertical" ? distance : 0;
    // A page is not always on whole device pixels, where the browser puts it.
    if (Math.abs(root.scrollLeft - left) < 1 && Math.abs(root.scrollTop - top) < 1) return;
    root.scrollTo({ left, top, behavior: "instant" });
  }

  get scroll(): number {
    return this.scrolled;
  }

  /** Measure the content again, after something changed its layout. */
  resizeCheck(): void {
    if (!this.released) this.onMeasured?.();
  }

  cfiFromRange(range: Range): string {
    return placeToken(this.document.body, {
      node: range.startContainer,
      offset: range.startOffset,
    });
  }

  range(token: string): Range {
    return placeRange(this.document.body, token);
  }

  /** The adapter takes the section's links by wrapping this. */
  emit(_type: string, ..._rest: unknown[]): void {}

  /** A link to another place in the book is followed by the reader, never by the frame. */
  private followLinks(): void {
    for (const link of this.document.querySelectorAll<HTMLElement>("a[href]")) {
      const href = link.getAttribute("href")!;
      if (OUTSIDE.test(href)) {
        if (!/^\s*mailto:/i.test(href)) link.setAttribute("target", "_blank");
        continue;
      }
      link.onclick = () => {
        let path = href;
        try {
          const url = new URL(href, this.document.baseURI);
          path = url.pathname + url.hash;
        } catch {
          // An address that cannot be read is looked for as written.
        }
        this.onLink(this, path);
        return false;
      };
    }
  }

  /** Whether the section can wait out of sight: one with sound or video would play there. */
  get keepable(): boolean {
    return !this.document?.querySelector("audio, video");
  }

  hide(): void {
    const { element } = this;
    element.style.visibility = "hidden";
    element.style.pointerEvents = "none";
    this.document?.getSelection()?.removeAllRanges();
    if (element.ownerDocument.activeElement === element) element.blur();
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.onMeasured = undefined;
    this.element.onload = null;
    this.abandon?.();
    this.element.remove();
  }
}
