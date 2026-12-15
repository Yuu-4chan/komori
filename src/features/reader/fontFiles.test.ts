import { afterEach, describe, expect, it, vi } from "vitest";

import { keepFontFiles, keptFontFiles, releaseFontFiles } from "./fontFiles";

const face = (id: string) =>
  `@font-face { font-family: "Komori"; src: url("http://komori-font.localhost/${id}/a.ttf"); }`;

/** A stand-in for the page's FontFace: records each face made, and loads when told to. */
function stubFontFace(fails: (source: string) => boolean = () => false) {
  const made: { source: string; finish: () => void }[] = [];
  class StubFontFace {
    readonly source: string;
    constructor(_family: string, source: string) {
      this.source = source;
    }
    load() {
      return new Promise<this>((resolve, reject) => {
        made.push({
          source: this.source,
          finish: () => (fails(this.source) ? reject(Error("Font unavailable")) : resolve(this)),
        });
      });
    }
  }
  vi.stubGlobal("FontFace", StubFontFace);
  return made;
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => {
  releaseFontFiles("");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("font files on the PC", () => {
  it("loads each font file once in Komori's own page before the sections are given it", async () => {
    const made = stubFontFace();
    const fetch = vi.spyOn(globalThis, "fetch");
    const css = face("klee") + face("klee") + face("klee-600");

    // Every section asking at once waits for the same two loads.
    const first = keepFontFiles(css);
    const second = keepFontFiles(css);
    expect(first).toBeInstanceOf(Promise);
    expect(second).toBeInstanceOf(Promise);
    await settle();
    expect(made.map((m) => m.source)).toEqual([
      'url("http://komori-font.localhost/klee/a.ttf")',
      'url("http://komori-font.localhost/klee-600/a.ttf")',
    ]);
    let done = false;
    void Promise.all([first, second]).then(() => (done = true));
    made[0].finish();
    await settle();
    expect(done).toBe(false);
    made[1].finish();
    await settle();
    expect(done).toBe(true);

    // Kept: the sections keep Komori's URLs, and nothing more is loaded.
    expect(keptFontFiles(css)).toBe(css);
    expect(keepFontFiles(css)).toBeUndefined();
    expect(made).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves a font file it could not load unkept, and tries it again later", async () => {
    const made = stubFontFace(() => true);
    const waiting = keepFontFiles(face("missing"));
    await settle();
    made[0].finish();
    await waiting;
    const again = keepFontFiles(face("missing"));
    expect(again).toBeInstanceOf(Promise);
    await settle();
    expect(made).toHaveLength(2);
    made[1].finish();
    await again;
  });

  it("still lets the sections be styled when loading a font file throws", async () => {
    vi.stubGlobal(
      "FontFace",
      class {
        constructor() {
          throw Error("Font face unavailable");
        }
      },
    );
    await expect(keepFontFiles(face("broken"))).resolves.toBeUndefined();
    expect(keepFontFiles(face("broken"))).toBeInstanceOf(Promise);
  });

  it("lets go of the files a font pair left no longer names", async () => {
    const made = stubFontFace();
    const keeping = keepFontFiles(face("zen") + face("klee"));
    await settle();
    for (const m of made) m.finish();
    await keeping;

    releaseFontFiles(face("klee"));
    // Klee One stays kept; Zen, left, is loaded again when a pair names it.
    expect(keepFontFiles(face("klee"))).toBeUndefined();
    expect(keepFontFiles(face("zen"))).toBeInstanceOf(Promise);
    await settle();
    expect(made).toHaveLength(3);
    made[2].finish();
  });

  it("gives the sections Komori's own font URLs where the page cannot load fonts", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const css = face("noto");
    expect(keepFontFiles(css)).toBeUndefined();
    expect(keptFontFiles(css)).toBe(css);
    expect(fetch).not.toHaveBeenCalled();
  });
});
