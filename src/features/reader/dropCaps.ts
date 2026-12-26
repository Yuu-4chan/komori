/** Marks a dropped capital: its own element, or the paragraph whose first letter is one. */
const DROP_CAP = "data-komori-drop-cap";
const STYLE = "data-komori-drop-cap-style";
const SIZE = "--komori-drop-cap-size";
const LINE = "--komori-drop-cap-line";
const SHIFT = "--komori-drop-cap-shift";
const GAP = "--komori-drop-cap-gap";

const declarations =
  `font-size: var(${SIZE}) !important; line-height: var(${LINE}) !important; ` +
  `margin-top: var(${SHIFT}) !important; margin-bottom: calc(-0.5px - var(${SHIFT})) !important; ` +
  `margin-inline-end: var(${GAP}) !important;`;
const RULES =
  `@layer komori-drop-cap { :root body [${DROP_CAP}="element"] { ${declarations} } ` +
  `:root body [${DROP_CAP}="letter"]::first-letter { ${declarations} } }`;

/** A capital, with the quotation mark or bracket it may open with. */
const CAPITAL = /^\s*[^\p{L}\p{N}\s]{0,2}[\p{Lu}\p{Ll}]\s*$/u;
/** Letters under this many times the text's size are a larger first letter, not a dropped one. */
const LEAST_SCALE = 1.8;

/** A font's measures for each pixel of its size. */
export interface FontMeasures {
  ascent: number;
  descent: number;
  capHeight: number;
}

export interface DropCapInput {
  /** The text's font size and line height, and the letter's font size in the book, in pixels. */
  textSize: number;
  lineHeight: number;
  capSize: number;
  text: FontMeasures;
  cap: FontMeasures;
  /** The letter's own padding above and below, in pixels. */
  paddingTop?: number;
  paddingBottom?: number;
}

/**
 * The letter's size, line height and upper margin that set it over whole lines: as many as its
 * own size comes closest to, at least two, with its top on the first line's capitals and its foot
 * on the last one's baseline.
 */
export function dropCapFit(input: DropCapInput) {
  const { textSize, lineHeight, capSize, text, cap, paddingTop = 0, paddingBottom = 0 } = input;
  const textCap = text.capHeight * textSize;
  const lines = Math.max(2, Math.round((cap.capHeight * capSize - textCap) / lineHeight) + 1);
  const size = ((lines - 1) * lineHeight + textCap) / cap.capHeight;
  const height = lines * lineHeight - paddingTop - paddingBottom;
  /** From the top of a line to its capitals' top. */
  const above = (font: FontMeasures, fontSize: number, line: number) =>
    (line - (font.ascent + font.descent) * fontSize) / 2 +
    (font.ascent - font.capHeight) * fontSize;
  const shift = above(text, textSize, lineHeight) - paddingTop - above(cap, size, height);
  return { lines, size, lineHeight: height, shift };
}

function fontMeasures(document: Document) {
  const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  const context = (canvas as HTMLCanvasElement).getContext?.("2d");
  if (!context) return undefined;
  const known = new Map<string, FontMeasures | undefined>();
  return (style: CSSStyleDeclaration): FontMeasures | undefined => {
    const font = `${style.fontStyle} ${style.fontWeight} 100px ${style.fontFamily}`;
    if (!known.has(font)) {
      context.font = font;
      const box = context.measureText("H");
      const measures = {
        ascent: box.fontBoundingBoxAscent / 100,
        descent: box.fontBoundingBoxDescent / 100,
        capHeight: box.actualBoundingBoxAscent / 100,
      };
      known.set(font, measures.capHeight > 0 ? measures : undefined);
    }
    return known.get(font);
  };
}

/** Selectors of the book's own `::first-letter` rules, without the pseudo-element. */
function firstLetterSelectors(document: Document): string[] {
  const selectors = new Set<string>();
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if ("selectorText" in rule) {
        for (const selector of (rule as CSSStyleRule).selectorText.split(","))
          if (/::?first-letter\s*$/iu.test(selector))
            selectors.add(selector.replace(/::?first-letter\s*$/iu, "").trim() || "*");
      } else if ("styleSheet" in rule) {
        const imported = (rule as CSSImportRule).styleSheet;
        if (imported) visit(imported.cssRules);
      } else if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    if ((sheet.ownerNode as Element | null)?.hasAttribute?.(STYLE)) continue;
    try {
      visit(sheet.cssRules);
    } catch {
      /* A sheet that cannot be read has no letters to fit. */
    }
  }
  return [...selectors];
}

/** Whether only blank text stands before an element in its parent, and text after it. */
function opensText(element: Element): boolean {
  for (let node = element.previousSibling; node; node = node.previousSibling)
    if (node.textContent?.trim() || (node as Element).querySelector?.("img, svg")) return false;
  return !!element.nextSibling && !!element.parentElement?.textContent?.trim();
}

/**
 * Fit the dropped capitals of a displayed section to its lines. A chosen line height reaches
 * every element of the book, so a floated letter's box would grow with its own size: it would
 * hang below its first line and push lines under it aside. Without a chosen line height the
 * book's own layout stays, as it does in vertical text.
 */
export function fitDropCaps(document: Document, chosenLineHeight: boolean): void {
  const root = document.documentElement;
  const view = document.defaultView;
  if (!root || !view) return;
  for (const element of document.querySelectorAll<HTMLElement>(`[${DROP_CAP}]`)) {
    element.removeAttribute(DROP_CAP);
    for (const name of [SIZE, LINE, SHIFT, GAP]) element.style.removeProperty(name);
  }
  const existing = document.querySelector(`style[${STYLE}]`);
  const measure =
    chosenLineHeight && document.body && !view.getComputedStyle(root).writingMode?.startsWith("v")
      ? fontMeasures(document)
      : undefined;
  if (!measure) {
    existing?.remove();
    return;
  }
  const found: { element: HTMLElement; kind: string; text: Element; style: CSSStyleDeclaration }[] =
    [];
  for (const element of document.body.querySelectorAll<HTMLElement>("p *, div *")) {
    if (
      (element.textContent?.length ?? 9) > 8 ||
      !element.style ||
      !CAPITAL.test(element.textContent ?? "") ||
      !element.parentElement ||
      !opensText(element)
    )
      continue;
    found.push({
      element,
      kind: "element",
      text: element.parentElement,
      style: view.getComputedStyle(element),
    });
  }
  for (const selector of firstLetterSelectors(document)) {
    let elements: Iterable<HTMLElement> = [];
    try {
      elements = document.body.querySelectorAll<HTMLElement>(selector);
    } catch {
      /* A selector this document cannot match has no letters to fit. */
    }
    for (const element of elements)
      if (
        element.style &&
        /^\s*[^\p{L}\p{N}\s]{0,2}[\p{Lu}\p{Ll}]/u.test(element.textContent ?? "")
      )
        found.push({
          element,
          kind: "letter",
          text: element,
          style: view.getComputedStyle(element, "::first-letter"),
        });
  }
  // Read every letter before writing any, so the section is laid out again once.
  const fits: (() => void)[] = [];
  for (const { element, kind, text, style } of found) {
    if (style.float !== "left" && style.float !== "right") continue;
    const textStyle = view.getComputedStyle(text);
    const textSize = parseFloat(textStyle.fontSize);
    const lineHeight = parseFloat(textStyle.lineHeight);
    const capSize = parseFloat(style.fontSize);
    const textFont = measure(textStyle);
    const capFont = measure(style);
    if (!(lineHeight > 0) || !(capSize >= textSize * LEAST_SCALE) || !textFont || !capFont)
      continue;
    const fit = dropCapFit({
      textSize,
      lineHeight,
      capSize,
      text: textFont,
      cap: capFont,
      paddingTop: parseFloat(style.paddingTop) || 0,
      paddingBottom: parseFloat(style.paddingBottom) || 0,
    });
    const own =
      (parseFloat(style.marginInlineEnd) || 0) + (parseFloat(style.paddingInlineEnd) || 0);
    // The book's own space beside the letter, or a little where it leaves none.
    const gap = Math.max(parseFloat(style.marginInlineEnd) || 0, own > 0 ? 0 : textSize * 0.12);
    fits.push(() => {
      element.setAttribute(DROP_CAP, kind);
      element.style.setProperty(SIZE, `${fit.size.toFixed(2)}px`);
      element.style.setProperty(LINE, `${fit.lineHeight.toFixed(2)}px`);
      element.style.setProperty(SHIFT, `${fit.shift.toFixed(2)}px`);
      element.style.setProperty(GAP, `${gap.toFixed(2)}px`);
    });
  }
  if (!fits.length) {
    existing?.remove();
    return;
  }
  if (!existing) {
    const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
    style.setAttribute(STYLE, "");
    style.textContent = RULES;
    // The first important layers outrank the line height every element takes, and the book's rules.
    (document.head ?? root).prepend(style);
  }
  for (const fit of fits) fit();
}
