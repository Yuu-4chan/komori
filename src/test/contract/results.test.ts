import { describe, expect, it } from "vitest";
import type { LibraryBook, LibraryBookProgress } from "../../features/library/libraryApi";
import { normalizeBookmark } from "../../features/reader/bookmarks";
import { normalizeNote } from "../../features/reader/notes";
import { normalizeReaderLocator } from "../../features/reader/readingPosition";
import results from "./results.json";

// Command results as the native side sends them: Rust tests serialize the same values and compare
// them with results.json (library.rs, bookmarks.rs), so a field renamed on one side fails one of
// the two. The key lists must name every key of the frontend's types, and nothing else.
const libraryBookKeys = {
  id: true,
  title: true,
  ownTitle: true,
  titleManual: true,
  author: true,
  ownAuthor: true,
  authorManual: true,
  fileName: true,
  importedAt: true,
  availability: true,
  hasCover: true,
  fromPc: true,
  coverUrl: true,
  progress: true,
  lastReadAt: true,
  language: true,
  lookupLanguage: true,
  series: true,
  seriesIndex: true,
  seriesManual: true,
  characters: true,
  uniqueKanji: true,
  words: true,
} satisfies Record<keyof LibraryBook, true>;
const progressKeys = {
  unit: true,
  current: true,
  total: true,
  completedAt: true,
} satisfies Record<keyof LibraryBookProgress, true>;

const sorted = (value: object) => Object.keys(value).sort();

describe("native command results", () => {
  it("a Library book has every field the Library reads, and no other", () => {
    expect(sorted(results.libraryBook)).toEqual(sorted(libraryBookKeys));
    expect(sorted(results.libraryBook.progress)).toEqual(sorted(progressKeys));
    expect(["available", "missing", "unreadable"]).toContain(results.libraryBook.availability);
  });

  it("a reading position, bookmark and note are read whole by the Reader", () => {
    expect(normalizeReaderLocator(results.readingPosition)).toEqual(results.readingPosition);
    expect(normalizeBookmark(results.bookmark)).toEqual(results.bookmark);
    expect(normalizeNote(results.readerNote)).toEqual(results.readerNote);
  });
});
