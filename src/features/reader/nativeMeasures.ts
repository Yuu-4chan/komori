/** A book's chapters as native code measures them from their archive entries. */
import { invoke, isTauri } from "@tauri-apps/api/core";

/** Counted text, and UTF-16 units of all text, before an element. */
export interface NativeAnchor {
  characters: number;
  words: number;
  raw: number;
  /** False for an element outside the body. */
  inside: boolean;
}

export interface NativeSectionMeasure {
  characters: number;
  words: number;
  letters: number;
  cjk: number;
  /** One image and no text a reader sees. */
  image: boolean;
  /** Text to read, on a page that is not an image page. */
  text: boolean;
  /** Where each ID asked for is, in the order asked; null for one the chapter lacks. */
  anchors: Array<NativeAnchor | null>;
}

/** A chapter to measure: its number in the archive's entry list, and the IDs to find in it. */
export interface NativeSectionRequest {
  entry: number;
  ids: string[];
}

const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function isAnchor(value: unknown): value is NativeAnchor | null {
  if (value === null) return true;
  const anchor = value as NativeAnchor;
  return (
    typeof value === "object" &&
    count(anchor.characters) &&
    count(anchor.words) &&
    count(anchor.raw) &&
    typeof anchor.inside === "boolean"
  );
}

function isMeasure(value: unknown, ids: number): value is NativeSectionMeasure {
  const measure = value as NativeSectionMeasure | null;
  return (
    !!measure &&
    typeof measure === "object" &&
    [measure.characters, measure.words, measure.letters, measure.cjk].every(count) &&
    typeof measure.image === "boolean" &&
    typeof measure.text === "boolean" &&
    Array.isArray(measure.anchors) &&
    measure.anchors.length === ids &&
    measure.anchors.every(isAnchor)
  );
}

/**
 * The measures of the asked chapters of a prepared content URL's book, in the order asked. One
 * that native code cannot read exactly as the web view would is undefined, for the Reader to
 * read itself, and so is every one when there is no native answer.
 */
export async function measureNativeSections(
  contentUrl: string,
  sections: NativeSectionRequest[],
): Promise<Array<NativeSectionMeasure | undefined>> {
  const found = await answers(contentUrl, sections.length, (id, stamp) =>
    invoke<unknown>("measure_book_sections", { id, stamp, sections }),
  );
  return sections.map(({ ids }, index) =>
    isMeasure(found[index], ids.length) ? found[index] : undefined,
  );
}

/**
 * Whether a search for a query finds anything in each of a book's chapters, named by their
 * entry numbers, in the order asked. Undefined leaves the chapter for the Reader to search.
 */
export async function findNativeSections(
  contentUrl: string,
  query: string,
  entries: number[],
): Promise<Array<boolean | undefined>> {
  const found = await answers(contentUrl, entries.length, (id, stamp) =>
    invoke<unknown>("find_book_sections", { id, stamp, query, entries }),
  );
  return entries.map((_, index) => {
    const holds = found[index];
    return typeof holds === "boolean" ? holds : undefined;
  });
}

/** One native answer for each chapter asked about, or none at all. */
async function answers(
  contentUrl: string,
  chapters: number,
  ask: (id: string, stamp: string) => Promise<unknown>,
): Promise<unknown[]> {
  if (!chapters || !isTauri()) return [];
  const [id = "", stamp = ""] = contentUrl.split("/").slice(-2);
  try {
    const found = await ask(id, stamp);
    return Array.isArray(found) && found.length === chapters ? found : [];
  } catch {
    // Native errors may hold private details; the Reader reads the book itself.
    return [];
  }
}
