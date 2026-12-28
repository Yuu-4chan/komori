/** Bounded repairs for format defects reproduced in the read-only real corpus. */

/** The longest document read as markup. */
export const XML_BYTES = 2 * 1024 * 1024;
const DC = "http://purl.org/dc/elements/1.1/";
const SVG = "http://www.w3.org/2000/svg";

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
  if (validDocument(document)) return document;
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
