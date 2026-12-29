/** The styles a book gives a drawing, read as the values the drawing's own attributes take. */

/** Properties that change how a drawing looks and are also SVG attributes. */
export const DRAWING_PROPERTIES = [
  "fill",
  "fill-rule",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "clip-path",
  "mask",
  "stop-color",
  "stop-opacity",
  "font-size",
  "font-family",
  "font-style",
  "font-weight",
  "text-anchor",
  "display",
  "visibility",
] as const;

/** Rules read for one drawing at most, so a huge stylesheet cannot hold up the list. */
const MAX_RULES = 5000;

type Styles = Map<string, string>;

/**
 * A value as an SVG attribute takes it: a reference only to a part of the same drawing, and
 * nothing that stands for a value kept elsewhere.
 */
function attributeValue(value: string): string | undefined {
  const text = value.trim();
  if (!text || text.length > 1000 || /\bvar\s*\(/i.test(text)) return undefined;
  if (!/url\s*\(/i.test(text)) return text;
  const part = /^url\(\s*(["']?)#([\w.-]+)\1\s*\)/i.exec(text)?.[2];
  return part && `url(#${part})`;
}

/** The parts of a selector list, which a comma inside brackets or quotes does not split. */
function selectorsOf(list: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let quote = "";
  let from = 0;
  for (let at = 0; at < list.length; at++) {
    const char = list[at];
    if (char === "\\") at++;
    else if (quote) quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === "," && !depth) {
      selectors.push(list.slice(from, at));
      from = at + 1;
    }
  }
  return [...selectors, list.slice(from)].map((selector) => selector.trim()).filter(Boolean);
}

/** How strongly a selector counts against others: its IDs, its classes, then its names. */
function specificity(selector: string): number {
  let ids = 0;
  let classes = 0;
  let names = 0;
  const rest = selector
    .replace(/\\./g, "x")
    .replace(/\[[^\]]*\]/g, () => (classes++, " "))
    .replace(/:where\([^)]*\)/gi, " ")
    .replace(/:(?:not|is|has)\(/gi, " ")
    .replace(/#[\w\u0080-\uffff-]+/g, () => (ids++, " "))
    .replace(/::[\w-]+/g, () => (names++, " "))
    .replace(/[.:][\w\u0080-\uffff-]+(?:\([^)]*\))?/g, () => (classes++, " "));
  names += rest.match(/[a-z\u0080-\uffff][\w\u0080-\uffff-]*/gi)?.length ?? 0;
  return ids * 1_000_000 + Math.min(classes, 999) * 1000 + Math.min(names, 999);
}

/**
 * What the book's stylesheets and `style` attributes say of a drawing's parts. The CSS is
 * parsed without being applied and nothing it names is loaded, imports included.
 */
export function drawingStyles(root: Element, sheets: readonly string[]): Map<Element, Styles> {
  const found = new Map<Element, Map<string, { value: string; weight: number }>>();
  const declare = (
    element: Element,
    style: CSSStyleDeclaration,
    weight: number,
    importance: number,
  ) => {
    for (const property of DRAWING_PROPERTIES) {
      const value = attributeValue(style.getPropertyValue(property));
      if (!value) continue;
      const own = weight + (style.getPropertyPriority(property) === "important" ? importance : 0);
      let values = found.get(element);
      if (!values) found.set(element, (values = new Map()));
      // Of two that count the same, the later one wins.
      if (own >= (values.get(property)?.weight ?? 0)) values.set(property, { value, weight: own });
    }
  };
  // An important rule outranks a `style` attribute, whose own important values outrank it.
  const inline = 1e12;
  const important = 1e13;
  let rules = 0;
  const visit = (list: CSSRuleList) => {
    for (const rule of Array.from(list)) {
      if (rules >= MAX_RULES) return;
      if ("selectorText" in rule && "style" in rule) {
        const { style, selectorText } = rule as CSSStyleRule;
        if (!DRAWING_PROPERTIES.some((property) => style.getPropertyValue(property))) continue;
        rules++;
        for (const selector of selectorsOf(selectorText)) {
          try {
            // The whole page is asked, since a rule may name what stands around the drawing.
            const parts = Array.from(root.ownerDocument.querySelectorAll(selector)).filter((part) =>
              root.contains(part),
            );
            if (!parts.length) continue;
            const weight = specificity(selector);
            for (const part of parts) declare(part, style, weight, important);
          } catch {
            /* A selector the webview does not know matches nothing, as on the page. */
          }
        }
      } else if ("media" in rule && "cssRules" in rule) {
        const { media, cssRules } = rule as CSSMediaRule;
        if (window.matchMedia(media.mediaText).matches) visit(cssRules);
      } else if ("conditionText" in rule && "cssRules" in rule) {
        const { conditionText, cssRules } = rule as CSSSupportsRule;
        if (CSS.supports(conditionText)) visit(cssRules);
      }
    }
  };
  for (const text of sheets) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      visit(sheet.cssRules);
    } catch {
      /* A stylesheet that cannot be read styles nothing. */
    }
  }
  for (const element of [root, ...Array.from(root.querySelectorAll("[style]"))]) {
    const style = (element as SVGElement).style;
    if (style?.length) declare(element, style, inline, important);
  }
  // The page may hide or fold the whole drawing; its picture is still that drawing.
  for (const property of ["display", "visibility"]) found.get(root)?.delete(property);
  return new Map(
    Array.from(found, ([element, values]) => [
      element,
      new Map(Array.from(values, ([property, { value }]) => [property, value])),
    ]),
  );
}

type DrawingSheet = { text: string } | { href: string };

/** The stylesheets of a drawing's document in the order they apply: CSS text, or a link's path. */
export function drawingSheets(document: Document): DrawingSheet[] {
  return Array.from(document.querySelectorAll("style, link")).flatMap((element): DrawingSheet[] => {
    const type = element.getAttribute("type")?.trim().toLowerCase();
    if (type && type !== "text/css") return [];
    const media = element.getAttribute("media")?.trim();
    if (media && !window.matchMedia(media).matches) return [];
    if (element.localName === "style") return [{ text: element.textContent ?? "" }];
    const kinds = (element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    const href = element.getAttribute("href");
    return href && kinds.includes("stylesheet") && !kinds.includes("alternate") ? [{ href }] : [];
  });
}
