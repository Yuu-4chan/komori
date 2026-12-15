import { isAndroid } from "../../app/platform";

/** A Reader font file Komori serves, named by its hash or uploaded id. */
const FONT_FILE = /http:\/\/komori-font\.localhost\/[^"')\s]+/g;

/** A kept font file: the URL the sections ask for, and its face loaded in Komori's own page. */
type KeptFont = { url: string; face?: FontFace };

/** Each font file being kept, by Komori's URL for it. */
const fetching = new Map<string, Promise<void>>();
const kept = new Map<string, KeptFont>();

/**
 * Each section of a book is its own document, and a section decodes a font file again unless
 * the file is already loaded when it asks. A font changed while reading made every section ask
 * at once, so each decoded its own copy: about 2 GB for a Japanese font's two weights in a book
 * of 43 sections. Each font file is therefore loaded once in Komori's own page first, and kept
 * there while the sections use it; the sections then share that copy.
 *
 * Android's WebView also neither caches Komori's own responses nor shares them between a
 * book's sections, and copies each one through the app's small Java heap, so on the phone each
 * file is fetched once and kept as a blob URL, which is what the sections and the kept face load.
 *
 * Starts keeping the font files named in `css` that are not kept yet; resolves once each is
 * kept or could not be loaded. Undefined when there is nothing to wait for.
 */
export function keepFontFiles(css: string): Promise<void> | undefined {
  if (!isAndroid && typeof FontFace === "undefined") return undefined;
  const waiting: Promise<void>[] = [];
  for (const url of new Set(css.match(FONT_FILE) ?? [])) {
    if (kept.has(url)) continue;
    let keeping = fetching.get(url);
    if (!keeping) {
      // Whatever fails, the sections are styled: an unkept file is tried again later.
      keeping = keep(url)
        .catch(() => undefined)
        .then((font) => {
          if (font) kept.set(url, font);
        })
        .finally(() => fetching.delete(url));
      fetching.set(url, keeping);
    }
    waiting.push(keeping);
  }
  return waiting.length ? Promise.all(waiting).then(() => undefined) : undefined;
}

/** Loads one font file in Komori's own page; undefined when it could not be loaded. */
async function keep(url: string): Promise<KeptFont | undefined> {
  let local = url;
  if (isAndroid) {
    const blob = await fetch(url)
      .then((response) => (response.ok ? response.blob() : undefined))
      .catch(() => undefined);
    if (!blob) return undefined;
    local = URL.createObjectURL(blob);
  }
  if (typeof FontFace === "undefined") return { url: local };
  // Never added to the page's fonts: the face only holds the loaded file for the sections.
  const face = new FontFace("Komori Kept Font", `url("${local}")`);
  const loaded = await face.load().then(
    () => true,
    () => false,
  );
  // A fetched file its face cannot load is still the file the sections are given on the phone.
  if (isAndroid) return loaded ? { url: local, face } : { url: local };
  return loaded ? { url: local, face } : undefined;
}

/** `css` with each kept font file's blob URL in place of Komori's URL for it, on the phone. */
export function keptFontFiles(css: string): string {
  if (!isAndroid || !kept.size) return css;
  return css.replace(FONT_FILE, (url) => kept.get(url)?.url ?? url);
}

/**
 * Lets go of the kept font files `css` does not name: called once the sections show the font
 * pair `css` is for, so a font tried and left, or removed, does not stay in memory for the run.
 */
export function releaseFontFiles(css: string) {
  const named = new Set(css.match(FONT_FILE) ?? []);
  for (const [url, font] of kept)
    if (!named.has(url)) {
      kept.delete(url);
      if (font.url !== url) URL.revokeObjectURL(font.url);
    }
}
