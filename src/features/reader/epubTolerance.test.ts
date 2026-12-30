import { describe, expect, it } from "vitest";
import {
  EpubResourceLimit,
  InvalidEpubDocument,
  parseEpubHtml,
  parseEpubXml,
  salvageXhtml,
} from "./epubTolerance";

const missingDc =
  '<package version="3"><metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Title</dc:title><dc:language>ja</dc:language></metadata><manifest/><spine/></package>';
const malformedNcx =
  '<ncx><navMap><navPoint><navLabel><text>Chapter</text></navLabel><content src="Text/chapter.xhtml"#toc-001 /></navPoint></navMap></ncx>';

describe("chapters that are not the XHTML they should be", () => {
  const xhtml = "http://www.w3.org/1999/xhtml";

  it("gives a page without a namespace the one it is written in", () => {
    const bare = '<html lang="en"><head/><body><!-- <html> --><p>Text</p></body></html>';
    const document = parseEpubXml(bare, "xhtml");
    expect(document.querySelector("p")?.namespaceURI).toBe(xhtml);
    expect(document.documentElement.style).toBeDefined();
    expect(document.documentElement.lang).toBe("en");
    // An NCX read by its looks alone is no page, and stays as it is.
    expect(parseEpubXml(malformedNcx.replace('"#toc-001', '"'), "xhtml").documentElement).toEqual(
      expect.objectContaining({ localName: "ncx", namespaceURI: null }),
    );
  });

  it("reads an .html page past a script closed in its own tag", () => {
    const page = (head: string) =>
      `<html xmlns="${xhtml}"><head>${head}</head><body><p>Text<br/>more</p></body></html>`;
    for (const head of [
      `<script xmlns="${xhtml}" type="text/javascript" src="../js/kobo.js"/>`,
      "<title/>",
      "<style type='text/css' />",
      '<script async src="a.js"\n/><title>One</title>',
    ]) {
      const document = parseEpubHtml(page(head));
      expect(document.body.textContent).toBe("Textmore");
    }
    // Pages HTML already reads whole are read as before, so places saved in them stay.
    const same = page('<script src="a.js"></script><link href="a/>b.css" rel="x"/>').replace(
      "<p>",
      '<a id="here"/><p>',
    );
    expect(parseEpubHtml(same).documentElement.outerHTML).toBe(
      new DOMParser().parseFromString(same, "text/html").documentElement.outerHTML,
    );
  });

  it("shows the text of a chapter that is not valid XML, and refuses what holds none", () => {
    const entity = "<html><head><title/></head><body><p>One&nbsp;two</p></body></html>";
    expect(salvageXhtml(entity).body.textContent).toBe("One\u00a0two");
    // Cut short, with places marked as XHTML marks them.
    const cut = `<html xmlns="${xhtml}"><body><a href="#n" id="a"/><p>First</p><div/><p>Seco`;
    const document = salvageXhtml(cut);
    expect(document.body.textContent).toBe("FirstSeco");
    expect(document.querySelector("a, div")?.textContent).toBe("");
    expect(salvageXhtml("<html><body><img src='a.png'/><p></body>").images).toHaveLength(1);
    for (const nothing of ["", "\u0001\u0002garbage", "<html><body></p></body>", "<p>Text"])
      expect(() => salvageXhtml(nothing)).toThrow(InvalidEpubDocument);
  });
});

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
