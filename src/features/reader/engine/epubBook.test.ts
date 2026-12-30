import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EpubResourceLimit, InvalidEpubDocument, isUnreadable } from "../epubTolerance";
import { openNativeArchive } from "../nativeArchive";
import { EpubBook } from "./epubBook";

const limits = { entryBytes: 64 * 1024, totalBytes: 256 * 1024 };
const chapter =
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>Text</p></body></html>';
const broken = '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>';
const notice = "This chapter could not be shown.";

type Files = Record<string, string>;

/** A synthetic book with one chapter, any `more` chapters after it, and the given assets;
 * `missing` assets are declared in the manifest but absent from the archive. */
function epub(
  assets: Files = {},
  {
    body = chapter,
    missing = [] as string[],
    href = "chapter.xhtml",
    type = "application/xhtml+xml",
    more = {} as Files,
    spine = "",
    items = "",
    metadata = "",
    direction = "",
  } = {},
): Files {
  const assetItems = [...missing, ...Object.keys(assets)].map(
    (name, index) =>
      `<item id="a${index}" href="${name}" media-type="${name.endsWith(".css") ? "text/css" : "application/octet-stream"}"/>`,
  );
  const chapters = Object.keys(more).map(
    (name, index) => `<item id="m${index}" href="${name}" media-type="application/xhtml+xml"/>`,
  );
  const refs = Object.keys(more).map((_, index) => `<itemref idref="m${index}"/>`);
  const inFolder = (files: Files) =>
    Object.fromEntries(Object.entries(files).map(([name, text]) => [`OPS/${name}`, text]));
  return {
    "META-INF/container.xml":
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    "OPS/book.opf": `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">synthetic</dc:identifier><dc:title>Synthetic</dc:title><dc:language>en</dc:language>${metadata}</metadata><manifest><item id="c" href="${href}" media-type="${type}"/>${chapters.join("")}${assetItems.join("")}${items}</manifest><spine${direction}>${spine || `<itemref idref="c"/>${refs.join("")}`}</spine></package>`,
    [`OPS/${href}`]: body,
    ...inFolder(more),
    ...inFolder(assets),
  };
}

const without = (files: Files, name: string) =>
  Object.fromEntries(Object.entries(files).filter(([file]) => file !== name));

const base = "http://komori-book.localhost/11111111-1111-4111-8111-111111111111/0123456789abcdef";
/** The native requests of the last opened book: "list", "bundle <names>" or an entry name. */
let requests: string[] = [];

/** Serves an archive as the native side does: its entry list, single entries and bundles.
 * A `refused` entry answers with its status: 413 when it is longer than it declares or over
 * the entry limit, 422 when its data is damaged. */
function serve(archive: Files, refused: Record<string, 413 | 422>) {
  const encoder = new TextEncoder();
  const files = Object.entries(archive).map(([name, text]) => ({
    name,
    data: encoder.encode(text),
  }));
  const read = (number: number): Uint8Array | 413 | 422 =>
    refused[files[number]!.name] ?? files[number]!.data;
  const reply = (body: Uint8Array | string, status = 200) => ({
    ok: status === 200,
    status,
    json: async () => JSON.parse(body as string) as unknown,
    arrayBuffer: async () =>
      (typeof body === "string" ? encoder.encode(body) : body).slice().buffer,
  });
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === base && init?.method === "POST") {
        const numbers = new DataView(init.body as ArrayBuffer);
        const frames: Uint8Array[] = [];
        const names: string[] = [];
        for (let at = 0; at < numbers.byteLength; at += 4) {
          const number = numbers.getUint32(at, true);
          names.push(files[number]!.name);
          const data = read(number);
          const length = data === 413 ? 0xffff_ffff : data === 422 ? 0xffff_fffe : data.length;
          frames.push(new Uint8Array(new Uint32Array([length]).buffer));
          if (typeof data !== "number") frames.push(data);
        }
        requests.push(`bundle ${names.join(" ")}`);
        const bundle = new Uint8Array(frames.reduce((total, frame) => total + frame.length, 0));
        frames.reduce((at, frame) => (bundle.set(frame, at), at + frame.length), 0);
        return reply(bundle);
      }
      if (url === base) {
        requests.push("list");
        return reply(JSON.stringify(files.map((file) => [file.name, file.data.length])));
      }
      const number = Number(url.slice(base.length + 1));
      requests.push(files[number]!.name);
      const data = read(number);
      return typeof data === "number" ? reply("", data) : reply(data);
    }),
  );
}

/** Opens and checks a book as the reader does. */
async function open(
  archive: Files,
  refused: Record<string, 413 | 422> = {},
  read?: ReadonlySet<string>,
) {
  serve(archive, refused);
  const signal = new AbortController().signal;
  const book = await EpubBook.open(await openNativeArchive(base, signal), notice, limits);
  await book.check(signal, read);
  return book;
}

/** The serialized chapter as a page shows it, with its asset URLs. */
const shown = (book: EpubBook, index = 0) => book.markup(book.section(index)!);
const page = (markup: string) => new DOMParser().parseFromString(markup, "application/xhtml+xml");
/** What the page of an unreadable chapter says; undefined for a readable one. */
const said = (markup: string) => {
  const document = page(markup);
  return isUnreadable(document) ? document.body?.textContent : undefined;
};

const blobs: Blob[] = [];
/** A blob's text. jsdom's Blob has no text(). */
const read = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });
/** The text of the blob behind a `blob:synthetic-N` URL. */
const blobText = (url: string) => read(blobs[Number(url.split("-").at(-1)) - 1]!);

beforeEach(() => {
  blobs.length = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return `blob:synthetic-${blobs.length}`;
  });
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

describe("a book's package", () => {
  it("lists its sections in order, passing the ones outside the reading order", async () => {
    const book = await open(
      epub(
        {},
        {
          more: { "two.xhtml": chapter, "three%20b.xhtml": chapter },
          spine:
            '<itemref idref="c" properties="page-spread-left"/><itemref idref="m0" linear="no"/><itemref idref="gone"/><itemref idref="m1"/><itemref idref="c"/>',
        },
      ),
    );
    expect(book.sections().map(({ href, url, linear }) => [href, url, linear])).toEqual([
      ["chapter.xhtml", "/OPS/chapter.xhtml", true],
      ["two.xhtml", "/OPS/two.xhtml", false],
      // One the manifest lacks keeps its place, as a page that says so.
      ["gone", "/OPS/gone", true],
      ["three%20b.xhtml", "/OPS/three%20b.xhtml", true],
      ["chapter.xhtml", "/OPS/chapter.xhtml", true],
    ]);
    expect(book.section(0)!.properties).toEqual(["page-spread-left"]);
    expect(book.section(0)!.next()).toBe(book.section(2));
    expect(book.section(2)!.prev()).toBe(book.section(0));
    expect(book.section(0)!.prev()).toBeUndefined();
    expect(book.section(4)!.next()).toBeUndefined();
    expect(book.section(1)!.next()).toBeUndefined();
    expect(said(await shown(book, 2))).toBe(notice);

    expect(book.section()).toBe(book.section(0));
    expect(book.section("three b.xhtml#part")).toBe(book.section(3));
    // A link to a document the spine repeats leads to the first of its places.
    expect(book.section("chapter.xhtml")).toBe(book.section(0));
    for (const target of ["", "#part", "other.xhtml"]) expect(book.section(target)).toBeUndefined();
    expect(book.section(9)).toBeUndefined();
  });

  it("finds a file whose name holds a percent sign, or is not valid when decoded", async () => {
    const files = epub({}, { more: { "50%25.xhtml": chapter, "50%.xhtml": chapter } });
    const book = await open({ ...without(files, "OPS/50%25.xhtml"), "OPS/50%.xhtml": chapter });
    expect(said(await shown(book, 1))).toBeUndefined();
    expect(said(await shown(book, 2))).toBeUndefined();
    expect(book.entry("/OPS/chapter.xhtml")).toMatchObject({ name: "OPS/chapter.xhtml" });
    expect(book.entry("/OPS/none.xhtml")).toBeUndefined();
  });

  it("reads its language, direction and fixed pages, from Apple's options too", async () => {
    const plain = await open(epub({}, { direction: ' page-progression-direction="rtl"' }));
    expect(plain.contents).toMatchObject({ language: "en", direction: "rtl", layout: "" });
    expect(plain.fixedLayout).toBe(false);
    const layout = (value: string) => `<meta property="rendition:layout">${value}</meta>`;
    expect((await open(epub({}, { metadata: layout("pre-paginated") }))).fixedLayout).toBe(true);
    const apple = {
      "META-INF/com.apple.ibooks.display-options.xml":
        '<display_options><platform name="*"><option name="fixed-layout">true</option></platform></display_options>',
    };
    expect((await open({ ...epub(), ...apple })).fixedLayout).toBe(true);
    // The package's own word comes first, and options that cannot be read say nothing.
    expect(
      (await open({ ...epub({}, { metadata: layout("reflowable") }), ...apple })).fixedLayout,
    ).toBe(false);
    expect(
      (
        await open({
          ...epub(),
          "META-INF/com.apple.ibooks.display-options.xml": "<display_options>",
        })
      ).fixedLayout,
    ).toBe(false);
  });

  it("refuses a book without a package it can read", async () => {
    const files = epub();
    await expect(open(without(files, "META-INF/container.xml"))).rejects.toThrow();
    await expect(open(without(files, "OPS/book.opf"))).rejects.toThrow();
    await expect(open({ ...files, "META-INF/container.xml": "<container/>" })).rejects.toThrow();
    await expect(open({ ...files, "OPS/book.opf": "<package/>" })).rejects.toThrow();
    await expect(open({ ...files, "OPS/book.opf": "<package>" })).rejects.toThrow(
      InvalidEpubDocument,
    );
    await expect(open(files, { "OPS/book.opf": 413 })).rejects.toThrow(EpubResourceLimit);
  });
});

describe("a book's contents", () => {
  const navItem =
    '<item id="nav" href="nav/toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>';
  const ncxItem = '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>';
  const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body>
    <nav epub:type="page-list"><ol><li><a href="../one.xhtml#p1">1</a></li></ol></nav>
    <nav epub:type="toc" id="toc"><h1>Contents</h1><ol>
      <li><a href="../one.xhtml">One <i>part</i></a><ol><li><a href="../one.xhtml#a">A</a></li></ol></li>
      <li><span>Heading</span><ol><li><a href="../two.xhtml">Two</a></li></ol></li>
      <li></li>
    </ol></nav>
    <nav epub:type="landmarks"><ol><li><a epub:type="cover" href="../cover.xhtml">Cover</a></li><li><a epub:type="x bodymatter" href="../one.xhtml">Start</a></li></ol></nav>
  </body></html>`;
  const point = (label: string, src: string, inner = "") =>
    `<navPoint id="n"><navLabel><text>${label}</text></navLabel><content src="${src}"/>${inner}</navPoint>`;
  const ncx = (points: string) =>
    `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>${points}</navMap></ncx>`;

  it("reads an EPUB 3 navigation document and its landmarks", async () => {
    const book = await open({
      ...epub({}, { items: navItem + ncxItem }),
      "OPS/nav/toc.xhtml": nav,
      "OPS/toc.ncx": ncx(point("Other", "one.xhtml")),
    });
    const { toc, landmark } = await book.navigation();
    expect(toc).toEqual([
      {
        label: "One part",
        href: "../one.xhtml",
        subitems: [{ label: "A", href: "../one.xhtml#a", subitems: [] }],
      },
      {
        label: "Heading",
        href: "",
        subitems: [{ label: "Two", href: "../two.xhtml", subitems: [] }],
      },
    ]);
    expect(landmark("cover")).toMatchObject({ href: "../cover.xhtml" });
    expect(landmark("bodymatter")).toMatchObject({ href: "../one.xhtml" });
    expect(landmark("toc")).toBeUndefined();
    // The EPUB 2 contents of the same book, asked for by name.
    expect((await book.navigation(book.contents.ncxPath)).toc).toEqual([
      { label: "Other", href: "one.xhtml", subitems: [] },
    ]);
  });

  it("reads an EPUB 2 contents, one entry of which may lack its label or place", async () => {
    const points =
      point("One", "one.xhtml", point("Inner", "one.xhtml#a")) +
      "<navPoint><content src='two.xhtml'/></navPoint><navPoint><navLabel><text>Three</text></navLabel></navPoint>";
    const book = await open({ ...epub({}, { items: ncxItem }), "OPS/toc.ncx": ncx(points) });
    expect((await book.navigation()).toc).toEqual([
      {
        label: "One",
        href: "one.xhtml",
        subitems: [{ label: "Inner", href: "one.xhtml#a", subitems: [] }],
      },
      { label: "", href: "two.xhtml", subitems: [] },
      { label: "Three", href: "", subitems: [] },
    ]);
  });

  it("lists nothing when its document is missing or cannot be read", async () => {
    const none = async (files: Files) => {
      const { toc, landmark } = await (await open(files)).navigation();
      expect(toc).toEqual([]);
      expect(landmark("cover")).toBeUndefined();
    };
    await none(epub());
    await none(epub({}, { items: navItem }));
    await none({ ...epub({}, { items: ncxItem }), "OPS/toc.ncx": "<ncx>" });
  });
});

describe("a book's documents and files", () => {
  it("opens small books and reads no asset before it is shown", async () => {
    const book = await open(
      epub({ "style.css": "p { color: red }", "unused.dat": "x".repeat(65 * 1024) }),
    );
    expect(blobs).toEqual([]);
    await expect(book.text("/OPS/unused.dat")).rejects.toThrow(EpubResourceLimit);
    await expect(book.blob("/OPS/unused.dat")).rejects.toThrow(EpubResourceLimit);
    await expect(book.blob("/OPS/none.dat")).rejects.toThrow();
    expect(await book.text("/OPS/style.css")).toBe("p { color: red }");
    expect(requests).not.toContain("OPS/unused.dat");
  });

  it("transfers only the entries it reads, with the linear documents in one bundle", async () => {
    const book = await open(
      epub(
        { "seen.png": "seen", "unused.png": "unused" },
        { body: chapter.replace("<p>Text</p>", '<p>Text</p><img src="seen.png" alt=""/>') },
      ),
    );
    expect(requests).toEqual([
      "list",
      "META-INF/container.xml",
      "OPS/book.opf",
      "bundle OPS/chapter.xhtml",
    ]);
    await shown(book);
    await book.document("/OPS/chapter.xhtml");
    // Showing the section reads its asset; its document stays from the bundle.
    expect(requests.slice(4)).toEqual(["OPS/seen.png"]);
  });

  it("reads the stylesheets in one bundle and each text entry once", async () => {
    const book = await open(epub({ "a.css": "p { color: red }", "b.css": "p { color: blue }" }));
    expect(requests).toEqual([
      "list",
      "META-INF/container.xml",
      "OPS/book.opf",
      "bundle OPS/a.css OPS/b.css",
      "bundle OPS/chapter.xhtml",
    ]);
    expect(await book.text("/OPS/book.opf")).toContain("<package");
    expect(await book.text("/OPS/b.css")).toBe("p { color: blue }");
    expect(requests).toHaveLength(5);
  });

  it("creates a section's asset URLs as it is shown, each at its own asset's index", async () => {
    const book = await open(
      epub(
        { "seen.png": "seen", "later.png": "later", "unused.png": "unused" },
        {
          body: chapter.replace(
            "<p>Text</p>",
            '<p>Text</p><img src="seen.png" alt=""/><img src="later.png" alt=""/>',
          ),
          missing: ["gone.png"],
        },
      ),
    );
    expect(blobs).toEqual([]);
    const output = await shown(book);
    const sources = [...output.matchAll(/src="([^"]+)"/g)].map((match) => match[1]!);
    expect(sources).toHaveLength(2);
    expect(await Promise.all(sources.map(blobText))).toEqual(["seen", "later"]);
    // Only the shown section's assets were read.
    expect(blobs).toHaveLength(2);
    // Showing it again reuses its URLs.
    await shown(book);
    expect(blobs).toHaveLength(2);
  });

  it("shows an SVG spine document as an XHTML page holding it, with its assets", async () => {
    const drawing =
      '<?xml version="1.0"?><?xml-stylesheet href="../style/page.css" type="text/css"?>' +
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 600 900">' +
      '<title>Page</title><text x="10" y="20">Drawn words</text><image width="600" height="900" xlink:href="../images/art.png"/></svg>';
    const book = await open(
      epub(
        { "images/art.png": "art", "style/page.css": "svg { width: 100% }" },
        { href: "pages/one.svg", type: "image/svg+xml", body: drawing },
      ),
    );
    const output = await shown(book);
    const svg = page(output);
    expect(svg.documentElement.hasAttribute("data-komori-svg-page")).toBe(true);
    expect(svg.body?.firstElementChild?.localName).toBe("svg");
    expect(svg.querySelector("text")?.textContent).toBe("Drawn words");
    const stylesheet = svg.querySelector('link[rel="stylesheet"]')!.getAttribute("href")!;
    expect(await blobText(stylesheet)).toBe("svg { width: 100% }");
    const art = svg.querySelector("image")!.getAttributeNS("http://www.w3.org/1999/xlink", "href")!;
    expect(await blobText(art)).toBe("art");
    // The book-wide count and searches read the same page.
    const loaded = await book.document("/OPS/pages/one.svg");
    expect(loaded.body?.textContent).toBe("Drawn words");

    for (const refused of [
      drawing.replace("</svg>", ""),
      drawing.replace('xmlns="http://www.w3.org/2000/svg" ', ""),
      '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
    ])
      await expect(
        open(epub({}, { href: "pages/one.svg", type: "image/svg+xml", body: refused })),
      ).rejects.toThrow(InvalidEpubDocument);
    await expect(
      open(
        epub(
          {},
          {
            href: "pages/one.svg",
            type: "image/svg+xml",
            body: drawing.replace("Drawn words", "a".repeat(2 * 1024 * 1024)),
          },
        ),
      ),
    ).rejects.toThrow(EpubResourceLimit);
  });

  it("gives a stylesheet the files it names once a page shows it", async () => {
    const link = (name: string) =>
      chapter.replace("<title>", `<link rel="stylesheet" href="${name}"/><title>`);
    const book = await open(
      epub(
        {
          "css/a.css":
            '@import "b.css"; @font-face { font-family: Book; src: url("../font.woff") }',
          // The two import each other: one goes without the other.
          "css/b.css": "@import url(a.css); p { color: red }",
          "css/unused.css": "@font-face { font-family: Other; src: url(../other.woff) }",
          "font.woff": "font",
          "other.woff": "other",
        },
        { body: link("css/a.css"), more: { "two.xhtml": link("css/b.css") } },
      ),
    );
    const [first, second] = await Promise.all([shown(book), shown(book, 1)]);
    const texts = await Promise.all(blobs.map(read));
    expect(texts).toHaveLength(3);
    expect(texts).not.toContain("other");
    const sheet = await blobText(first.match(/href="(blob:[^"]+)"/)![1]!);
    expect(await blobText(sheet.match(/@import "([^"]+)"/)![1]!)).toBe(
      "@import url(a.css); p { color: red }",
    );
    expect(await blobText(sheet.match(/src: url\("([^"]+)"\)/)![1]!)).toBe("font");
    expect(second.match(/href="(blob:[^"]+)"/)![1]).toBe(sheet.match(/@import "([^"]+)"/)![1]);
  });

  it("resolves asset references spelled other than their relative paths", async () => {
    const book = await open(
      epub(
        {
          "images/a.png": "a",
          "images/b.png": "b",
          "images/c.png": "c",
          // As converters write them: from the package's own directory.
          "style.css": "@font-face { font-family: Book; src: url(../OPS/fonts/f.woff?#iefix) }",
          "fonts/f.woff": "f",
        },
        {
          body: chapter
            .replace(
              "<title>One</title>",
              '<title>One</title><link rel="stylesheet" href="./style.css"/>',
            )
            .replace(
              "<p>Text</p>",
              '<p><a href="#note">Text</a></p><img src="../OPS/images/a.png" alt=""/>' +
                '<img src="images/b.png?v=2" srcset="./images/b.png 1x, images/../images/c.png 2x" alt=""/>',
            ),
        },
      ),
    );
    const output = await shown(book);
    const sources = [...output.matchAll(/ src="([^"]+)"/g)].map((match) => match[1]!);
    expect(await Promise.all(sources.map(blobText))).toEqual(["a", "b"]);
    const [one, two] = output.match(/srcset="([^"]+)"/)![1]!.split(", ");
    expect(one).toMatch(/ 1x$/);
    expect(two).toMatch(/ 2x$/);
    expect(await blobText(one!.split(" ")[0]!)).toBe("b");
    expect(await blobText(two!.split(" ")[0]!)).toBe("c");
    expect(output).toContain('href="#note"');
    const css = await blobText(output.match(/href="(blob:[^"]+)"/)![1]!);
    const [, font, fragment] = css.match(/url\((blob:[^#)]+)(#[^)]*)\)/)!;
    expect(fragment).toBe("#iefix");
    expect(await blobText(font!)).toBe("f");
  });

  it("leaves the book's own words as they are, whatever file names they hold", async () => {
    const words = "<p>Open images/a.png, or href=images/a.png</p>";
    const book = await open(
      epub({ "images/a.png": "a" }, { body: chapter.replace("<p>Text</p>", words) }),
    );
    expect(await shown(book)).toContain(words);
    expect(blobs).toEqual([]);
  });

  it("types a drawing or stylesheet by its name, and other files as the package does", async () => {
    const book = await open(epub({ "a.SVG": "<svg/>", "b.woff": "b" }));
    expect((await book.blob("/OPS/a.SVG")).type).toBe("image/svg+xml");
    expect((await book.blob("/OPS/b.woff")).type).toBe("application/octet-stream");
  });

  it("refuses the book once its assets exceed the running total", async () => {
    const assets = Object.fromEntries(
      Array.from({ length: 5 }, (_, index) => [`part${index}.dat`, "y".repeat(60 * 1024)]),
    );
    await expect(open(epub(assets))).rejects.toThrow(EpubResourceLimit);
    expect(blobs.reduce((total, blob) => total + blob.size, 0)).toBeLessThanOrEqual(256 * 1024);
  });

  it("refuses an entry the native side finds longer than it declares", async () => {
    const book = await open(epub({ "false.dat": "z".repeat(1024) }), {
      "OPS/false.dat": 413,
    });
    await expect(book.blob("/OPS/false.dat")).rejects.toThrow(EpubResourceLimit);
    expect(blobs).toEqual([]);
  });

  it("says when the native side finds an entry damaged", async () => {
    const book = await open(epub({ "style.css": "p { margin: 0 }" }), {
      "OPS/style.css": 422,
    });
    await expect(book.text("/OPS/style.css")).rejects.toThrow(InvalidEpubDocument);
    // A damaged linear document comes in its bundle as a damaged frame.
    await expect(open(epub({}), { "OPS/chapter.xhtml": 422 })).rejects.toThrow(InvalidEpubDocument);
    await expect(open(epub({}), { "OPS/chapter.xhtml": 413 })).rejects.toThrow(EpubResourceLimit);
  });

  it("releases the URLs it made, and one still being read when it closes", async () => {
    const book = await open(
      epub(
        { "a.png": "a", "b.png": "b" },
        {
          body: chapter.replace("Text", '<img src="a.png" alt=""/>'),
          more: { "two.xhtml": chapter.replace("Text", '<img src="b.png" alt=""/>') },
        },
      ),
    );
    await shown(book);
    const late = shown(book, 1);
    book.dispose();
    await late;
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:synthetic-1");
    expect(blobs).toHaveLength(1);
  });

  it("readies a section's document once, before it is shown", async () => {
    const book = await open(epub());
    const hook = vi.fn(async (document: Document) => {
      document.querySelector("p")!.textContent = "Readied";
    });
    book.onSection(hook);
    const section = book.section(0)!;
    const [first, second] = await Promise.all([shown(book), shown(book)]);
    expect(first).toBe(second);
    expect(first).toContain("Readied");
    expect(hook).toHaveBeenCalledExactlyOnceWith(section.document, section);
    // Links still resolve from the section's own path.
    expect(section.document!.querySelector("base")!.getAttribute("href")).toBe(
      `${window.location.origin}/OPS/chapter.xhtml`,
    );
    // Its count and searches read the book's own words.
    expect((await book.document("chapter.xhtml")).body.textContent).toBe("Text");
  });

  it("shows a chapter that cannot be read as a notice and refuses a book with none readable", async () => {
    const book = await open(epub({}, { more: { "two.xhtml": broken, "three.xhtml": chapter } }));
    expect(said(await shown(book))).toBeUndefined();
    expect(said(await shown(book, 1))).toBe(notice);
    expect(said(await shown(book, 2))).toBeUndefined();
    // A damaged entry, and one the manifest names but the archive lacks, show the same.
    const damaged = await open(epub({}, { more: { "two.xhtml": chapter } }), {
      "OPS/two.xhtml": 422,
    });
    expect(said(await shown(damaged, 1))).toBe(notice);
    const lacking = await open(
      without(epub({}, { more: { "two.xhtml": chapter } }), "OPS/two.xhtml"),
    );
    expect(said(await shown(lacking, 1))).toBe(notice);

    await expect(open(epub({}, { body: broken, more: { "two.xhtml": broken } }))).rejects.toThrow(
      InvalidEpubDocument,
    );
    // A document too large for its limit still refuses the book.
    await expect(
      open(
        epub({}, { more: { "two.xhtml": chapter.replace("Text", "a".repeat(2 * 1024 * 1024)) } }),
      ),
    ).rejects.toThrow(EpubResourceLimit);
  });

  it("shows images in the spine as pages, and the fallbacks of what no page can show", async () => {
    const png = (width: number, height: number) =>
      `\u0000PNG----------${String.fromCharCode(0, 0, 0, width, 0, 0, 0, height)}`;
    const items =
      '<item id="art" href="Art/a%201.png" media-type="image/png" fallback="c"/>' +
      '<item id="data" href="data.json" media-type="application/json" fallback="odd"/>' +
      '<item id="odd" href="odd.psd" media-type="image/psd" fallback="page"/>' +
      '<item id="page" href="page.xhtml" media-type="application/xhtml+xml"/>' +
      '<item id="loop" href="loop.dat" media-type="application/x-one" fallback="loop"/>' +
      '<item id="star" href="star.psd" media-type="image/psd" fallback="art"/>';
    const spine = ["art", "data", "loop", "c"].map((id) => `<itemref idref="${id}"/>`).join("");
    const files = {
      ...epub({}, { items, spine, body: chapter.replace("Text", '<img src="star.psd"/>') }),
      "OPS/Art/a 1.png": png(60, 90),
      "OPS/data.json": "{}",
      "OPS/page.xhtml": chapter,
      "OPS/loop.dat": "data",
      "OPS/star.psd": "psd",
    };
    const book = await open(files);
    // The image is not read to open the book, only to show it.
    expect(requests.join()).not.toContain("a 1.png");
    expect(book.sections().map(({ href }) => href)).toEqual([
      "Art/a%201.png",
      "page.xhtml",
      "loop.dat",
      "chapter.xhtml",
    ]);
    expect(await shown(book)).toMatch(/<body><img src="blob:[^"]+" alt=""\s*\/><\/body>/);
    expect(await shown(book, 1)).toContain("Text");
    expect(said(await shown(book, 2))).toBe(notice);
    // An image no page can show is its fallback, here the same file as the first page.
    const url = /src="(blob:[^"]+)"/;
    expect(url.exec(await shown(book, 3))?.[1]).toBe(url.exec(await shown(book))?.[1]);

    // One the archive lacks says so, and a book of images alone opens.
    const lacking = await open(without(files, "OPS/Art/a 1.png"));
    expect(said(await shown(lacking))).toBe(notice);
    const comic = await open(epub({}, { type: "image/png", href: "1.png", body: png(60, 90) }));
    expect(await shown(comic)).toContain("<img");
  });

  it("shows what a damaged chapter still holds, and one with no namespace", async () => {
    const bare = chapter.replace(/ xmlns="[^"]*"/, "");
    const book = await open(
      epub(
        {},
        {
          more: {
            "cut.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Cut sho',
            "bare.xhtml": bare,
            "kobo.html": chapter.replace("<body", '<script src="kobo.js"/><body'),
          },
        },
      ),
    );
    expect(bare).not.toBe(chapter);
    for (const [index, text] of [
      [1, "Cut sho"],
      [2, "Text"],
      [3, "Text"],
    ] as const) {
      const markup = await shown(book, index);
      expect(said(markup)).toBeUndefined();
      expect(markup).toContain(`<p>${text}</p>`);
      expect(book.section(index)!.document!.documentElement.style).toBeDefined();
    }
  });

  it("treats a chapter named .html like any other chapter", async () => {
    const named = await open(epub({}, { more: { "two.html": chapter, "three.HTM": chapter } }));
    expect(await shown(named, 1)).toContain("Text");
    expect(said(await shown(named, 2))).toBeUndefined();
    const damaged = await open(epub({}, { more: { "two.html": chapter } }), {
      "OPS/two.html": 422,
    });
    expect(said(await shown(damaged, 1))).toBe(notice);
    const lacking = await open(
      without(epub({}, { more: { "two.html": chapter } }), "OPS/two.html"),
    );
    expect(said(await shown(lacking, 1))).toBe(notice);
    await expect(
      open(
        epub({}, { more: { "two.html": chapter.replace("Text", "a".repeat(2 * 1024 * 1024)) } }),
      ),
    ).rejects.toThrow(EpubResourceLimit);
  });

  it("checks the chapters native code has not read, and stops when closed", async () => {
    const files = epub(
      {},
      {
        more: { "two.xhtml": chapter, "three.xhtml": chapter },
        spine: '<itemref idref="c"/><itemref idref="m0"/><itemref idref="m1" linear="no"/>',
      },
    );
    await open(files, {}, new Set(["/OPS/chapter.xhtml"]));
    expect(requests.at(-1)).toBe("bundle OPS/two.xhtml");
    // One native code read counts as readable.
    await open({ ...files, "OPS/two.xhtml": broken }, {}, new Set(["/OPS/chapter.xhtml"]));

    serve(files, {});
    const closed = new AbortController();
    const book = await EpubBook.open(await openNativeArchive(base, closed.signal), notice, limits);
    closed.abort();
    const before = requests.length;
    await book.check(closed.signal);
    expect(requests).toHaveLength(before);
  });

  it("refuses chapters that together are too many or too large", async () => {
    const zip = (size: number, count: number) => {
      const files = epub(
        {},
        { spine: Array.from({ length: count }, () => '<itemref idref="c"/>').join("") },
      );
      const read: string[] = [];
      return {
        read,
        zip: {
          entry: (name: string) =>
            files[name] === undefined
              ? undefined
              : { name, number: 0, size: name.endsWith("xhtml") ? size : 100 },
          text: async ({ name }: { name: string }) => (read.push(name), files[name]!),
          prefetch: vi.fn(),
        } as unknown as Parameters<typeof EpubBook.open>[0],
      };
    };
    const signal = new AbortController().signal;
    const MiB = 1024 * 1024;
    const many = zip(1, 10_001);
    await expect((await EpubBook.open(many.zip)).check(signal)).rejects.toThrow(EpubResourceLimit);
    const large = zip(2 * MiB, 33);
    await expect((await EpubBook.open(large.zip)).check(signal)).rejects.toThrow(EpubResourceLimit);
    // Refused as it goes over, having fetched nothing ahead but the stylesheets.
    expect(large.read.filter((name) => name.endsWith("xhtml"))).toHaveLength(32);
    expect(large.zip.prefetch).toHaveBeenCalledExactlyOnceWith([]);
  });
});
