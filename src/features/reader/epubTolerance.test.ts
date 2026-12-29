import { describe, expect, it } from "vitest";
import { EpubResourceLimit, InvalidEpubDocument, parseEpubXml } from "./epubTolerance";

const missingDc =
  '<package version="3"><metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Title</dc:title><dc:language>ja</dc:language></metadata><manifest/><spine/></package>';
const malformedNcx =
  '<ncx><navMap><navPoint><navLabel><text>Chapter</text></navLabel><content src="Text/chapter.xhtml"#toc-001 /></navPoint></navMap></ncx>';

describe("diagnosed EPUB XML tolerance", () => {
  it("recovers the known dc namespace and retains metadata", () => {
    const document = parseEpubXml(missingDc, "opf");
    expect(document.querySelector("metadata")?.textContent).toBe("Titleja");
    expect(
      document.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", "language")[0]
        ?.textContent,
    ).toBe("ja");
  });

  it("recovers only an NCX fragment outside its quotes", () => {
    expect(parseEpubXml(malformedNcx, "ncx").querySelector("content")?.getAttribute("src")).toBe(
      "Text/chapter.xhtml#toc-001",
    );
    const working = malformedNcx.replace('"#toc-001', '#toc-001"');
    expect(new XMLSerializer().serializeToString(parseEpubXml(working, "ncx"))).toBe(
      new XMLSerializer().serializeToString(new DOMParser().parseFromString(working, "text/xml")),
    );
    for (const refused of [
      malformedNcx.replace("</ncx>", ""),
      malformedNcx.replace("#toc-001", "#bad<id"),
      missingDc.replace("dc:language", "other:language"),
    ]) {
      expect(() => parseEpubXml(refused, refused.startsWith("<ncx") ? "ncx" : "opf")).toThrow(
        InvalidEpubDocument,
      );
    }
    expect(() => parseEpubXml("a".repeat(2 * 1024 * 1024 + 1), "ncx")).toThrow(EpubResourceLimit);
  });

  it("recovers complete padded XHTML and identical root namespace duplicates only", () => {
    const working =
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title></head><body><p id="chapter">Text<ruby>字<rt>じ</rt></ruby></p><img src="image.jpg"/></body></html>';
    const duplicated = working.replace(
      "<html xmlns=",
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns=',
    );
    const canonical = new XMLSerializer().serializeToString(parseEpubXml(working, "xhtml"));
    for (const recoverable of [
      working + "\x10".repeat(16),
      duplicated,
      duplicated + "\x10".repeat(16),
    ]) {
      expect(new XMLSerializer().serializeToString(parseEpubXml(recoverable, "xhtml"))).toBe(
        canonical,
      );
    }
    for (const refused of [
      duplicated.slice(0, -7),
      working + "\x10".repeat(15),
      working.replace('id="chapter"', 'id="chapter" id="other"'),
      working.replace("</p>", "\x10</p>"),
    ]) {
      expect(() => parseEpubXml(refused, "xhtml")).toThrow(InvalidEpubDocument);
    }
  });
});
