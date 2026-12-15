import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../app/platform", () => ({ isAndroid: true }));

const { keepFontFiles, keptFontFiles, releaseFontFiles } = await import("./fontFiles");

const face = (id: string) =>
  `@font-face { font-family: "Komori"; src: url("http://komori-font.localhost/${id}/a.ttf"); }`;

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A stand-in for the page's FontFace: records each source, and loads unless told it fails. */
function stubFontFace(fails = false) {
  const sources: string[] = [];
  class StubFontFace {
    readonly source: string;
    constructor(_family: string, source: string) {
      this.source = source;
      sources.push(source);
    }
    load() {
      return fails ? Promise.reject(Error("Font unavailable")) : Promise.resolve(this);
    }
  }
  vi.stubGlobal("FontFace", StubFontFace);
  return sources;
}

describe("font files on the phone", () => {
  it("loads each fetched file once in Komori's own page, from the blob URL the sections get", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Blob(["font"]))),
    );
    URL.createObjectURL = vi.fn(() => "blob:face-1");
    const sources = stubFontFace();
    await Promise.all([keepFontFiles(face("faced")), keepFontFiles(face("faced"))]);
    expect(sources).toEqual(['url("blob:face-1")']);
    expect(keptFontFiles(face("faced"))).toContain("blob:face-1");
  });

  it("still gives the sections a fetched file whose face could not load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Blob(["font"]))),
    );
    URL.createObjectURL = vi.fn(() => "blob:unloadable-1");
    stubFontFace(true);
    await keepFontFiles(face("unloadable"));
    expect(keptFontFiles(face("unloadable"))).toContain("blob:unloadable-1");
    expect(keepFontFiles(face("unloadable"))).toBeUndefined();
  });

  it("fetches each font file once and gives the sections its blob URL", async () => {
    const fetch = vi.fn(async () => new Response(new Blob(["font"])));
    vi.stubGlobal("fetch", fetch);
    let made = 0;
    URL.createObjectURL = vi.fn(() => `blob:kept-${++made}`);

    const css = face("noto") + face("noto");
    expect(keptFontFiles(css)).toBe(css);
    // Sections asking at the same time share one fetch.
    await Promise.all([keepFontFiles(css), keepFontFiles(css)]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(keptFontFiles(css)).toBe(
      css.replaceAll("http://komori-font.localhost/noto/a.ttf", "blob:kept-1"),
    );
    // Kept: nothing more to wait for or fetch.
    expect(keepFontFiles(css)).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("leaves a font file it could not fetch to Komori's URL, and tries it again later", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    const css = face("missing");
    await keepFontFiles(css);
    expect(keptFontFiles(css)).toBe(css);
    await keepFontFiles(css);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(keepFontFiles("p { color: red; }")).toBeUndefined();
  });

  it("lets go of the files a font pair left no longer names", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Blob(["font"]))),
    );
    let made = 0;
    URL.createObjectURL = vi.fn(() => `blob:pair-${++made}`);
    URL.revokeObjectURL = vi.fn();
    await keepFontFiles(face("first"));
    await keepFontFiles(face("second"));
    releaseFontFiles(face("second"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:pair-1");
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith("blob:pair-2");
    expect(keptFontFiles(face("first"))).toBe(face("first"));
    expect(keptFontFiles(face("second"))).toContain("blob:pair-2");
    // No pair lets go of them all.
    releaseFontFiles("");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:pair-2");
    expect(keptFontFiles(face("second"))).toBe(face("second"));
  });
});
