/** Bounded repairs for format defects reproduced in the read-only real corpus. */

/** The longest document read as markup. */
export const XML_BYTES = 2 * 1024 * 1024;
const DC = "http://purl.org/dc/elements/1.1/";
const SVG = "http://www.w3.org/2000/svg";
const XHTML = "http://www.w3.org/1999/xhtml";

export class InvalidEpubDocument extends Error {}
export class EpubResourceLimit extends Error {}

export function validDocument(document: Document) {
  return !document.getElementsByTagName("parsererror").length;
}

/** Marks the page shown in place of a spine document that cannot be read. */
const UNREADABLE = "data-komori-unreadable";

export function isUnreadable(document: Document) {
  return document.documentElement.hasAttribute(UNREADABLE);
}

/** A one-line page saying a spine document could not be shown. */
export function unreadablePage(message: string) {
  const document = new DOMParser().parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml" ${UNREADABLE}=""><head><title></title></head><body><p></p></body></html>`,
    "application/xhtml+xml",
  );
  document.querySelector("p")!.textContent = message;
  return document;
}

function recoverXhtml(text: string) {
  if (text.endsWith("\u0010".repeat(16))) text = text.slice(0, -16);
  return text.replace(/<html\s[^>]*>/, (root) =>
    root.replace(/(xmlns="http:\/\/www\.w3\.org\/1999\/xhtml")\s+\1/, "$1"),
  );
}

/**
 * A page whose root names no namespace is well-formed XML but no web page: its elements have
 * no style, and nothing can lay it out. It reads as the XHTML it is written as.
 */
function inNamespace(document: Document, text: string) {
  const root = document.documentElement;
  if (root.localName !== "html" || root.namespaceURI) return document;
  const named = new DOMParser().parseFromString(
    text.replace(/<html(?=[\s>])/, `<html xmlns="${XHTML}"`),
    "application/xhtml+xml",
  );
  return validDocument(named) && named.documentElement.namespaceURI === XHTML ? named : document;
}

/** Elements whose content HTML reads as text up to their end tag. */
const RAW_TEXT = new Set("script style title textarea iframe xmp noembed noframes".split(" "));
const VOID = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);

/** Writes out the end tag of the elements closed as XML closes them (`<script/>`), which HTML
 * takes for start tags. */
function writeEndTags(text: string, closes: (name: string) => boolean) {
  return text.replace(
    /<([a-z][\w:-]*)((?:\s+(?:[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?))*)\s*\/>/gi,
    (tag, name: string, attributes: string) =>
      closes(name.toLowerCase()) ? `<${name}${attributes}></${name}>` : tag,
  );
}

/**
 * A chapter named `.html`, as HTML. Books write these in XHTML too, where a script closed
 * in its own tag (as Kobo adds to every chapter) would take in the whole page as its text.
 */
export function parseEpubHtml(text: string): Document {
  return new DOMParser().parseFromString(
    writeEndTags(text, (name) => RAW_TEXT.has(name)),
    "text/html",
  );
}

/** What an HTML parser reads of a chapter that is not valid XML: all its text up to where a
 * file cut short ends. One that holds no page, or nothing to show, is refused. */
export function salvageXhtml(text: string): Document {
  if (!/<(?:html|body)[\s>]/i.test(text)) throw new InvalidEpubDocument();
  const document = new DOMParser().parseFromString(
    writeEndTags(text, (name) => !VOID.has(name)),
    "text/html",
  );
  if (!document.body?.textContent?.trim() && !document.body?.querySelector("img, svg"))
    throw new InvalidEpubDocument();
  return document;
}

export function parseEpubXml(text: string, type: "opf" | "ncx" | "xhtml" | "svg"): Document {
  if (new TextEncoder().encode(text).length > XML_BYTES) throw new EpubResourceLimit();
  const parser = new DOMParser();
  if (type === "svg") {
    // No SVG defect has been reproduced, so none is repaired.
    const document = parser.parseFromString(text, "image/svg+xml");
    const root = document.documentElement;
    if (!validDocument(document) || root.namespaceURI !== SVG || root.localName !== "svg")
      throw new InvalidEpubDocument();
    return document;
  }
  const mime = type === "xhtml" ? "application/xhtml+xml" : "text/xml";
  let document = parser.parseFromString(text, mime);
  if (validDocument(document)) return type === "xhtml" ? inNamespace(document, text) : document;
  const repaired =
    type === "opf"
      ? text.replace(/<package(?=[\s>])/, `<package xmlns:dc="${DC}"`)
      : type === "ncx"
        ? text.replace(/(<content\s+src="[^"<>#]+)"#([\w.:-]+)(\s*\/\s*>)/g, '$1#$2"$3')
        : recoverXhtml(text);
  document = parser.parseFromString(repaired, mime);
  if (
    !validDocument(document) ||
    document.documentElement.localName !==
      (type === "opf" ? "package" : type === "ncx" ? "ncx" : "html")
  ) {
    throw new InvalidEpubDocument();
  }
  return document;
}
