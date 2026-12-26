import { i18n } from "../../i18n/i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LookupLanguage } from "../dictionary/lookupLanguage";
import { runBulkOperation, type RemovalBatch } from "../operations/bulkOperation";

export interface LibraryBook {
  id: string;
  /** The title set by hand, or else the book's own. */
  title: string | null;
  /** The book's own title, when one was set by hand. */
  ownTitle?: string | null;
  /** Whether the title was set by hand. */
  titleManual?: boolean;
  /** The author set by hand, or else the book's own. */
  author: string | null;
  /** The book's own author, when one was set by hand. */
  ownAuthor?: string | null;
  /** Whether the author was set by hand. */
  authorManual?: boolean;
  fileName: string;
  importedAt: string;
  availability: "available" | "missing" | "unreadable";
  hasCover: boolean;
  /** On the phone: a copy of a book in the paired PC's Library. */
  fromPc?: boolean;
  /** The cover thumbnail on Komori's cover protocol; it changes whenever the cover does. */
  coverUrl?: string | null;
  /** How far the Reader last counted the book; null before it was opened since this was saved. */
  progress?: LibraryBookProgress | null;
  /** When the Reader last saved the book's position or progress. */
  lastReadAt?: string | null;
  /** A language tag such as `ja`, `zh-Hant`, or `en`, when known: the language, and Chinese's script. */
  language?: string | null;
  /** The series set by hand, or else the book's own metadata's. */
  series?: string | null;
  seriesIndex?: number | null;
  /** Whether the series (or having none) was set by hand. */
  seriesManual?: boolean;
  /** Letters and numbers in a Chinese, Japanese, or Korean book, as the Reader counts them. */
  characters?: number | null;
  /** Distinct kanji in a Chinese, Japanese, or Korean book. */
  uniqueKanji?: number | null;
  /** Words in any other book, as the Reader counts them. */
  words?: number | null;
  /** The language its lookups read, when one was chosen in the Reader. */
  lookupLanguage?: string | null;
}

/** Whole-book progress as the Reader's footer counts it. */
export interface LibraryBookProgress {
  /** Characters for Chinese, Japanese, and Korean books, words for the rest. */
  unit: "characters" | "words";
  current: number;
  total: number;
  /** When the book was marked completed: the Reader's saves keep it at the end until Mark as unread. */
  completedAt?: string;
}

export interface ImportResult {
  fileName: string;
  status: "imported" | "alreadyImported" | "failed";
  message: string | null;
}

export interface ImportBatch {
  canceled: boolean;
  results: ImportResult[];
}

export interface RelinkResult {
  status: "relinked" | "canceled" | "invalid" | "duplicate" | "readFailed" | "failed";
  message: string | null;
}

export interface RemoveResult {
  id: string;
  status: "removed" | "failed";
  message: string | null;
}

function requireDesktop() {
  if (!isTauri()) {
    throw new Error(i18n().t("library.desktopOnly"));
  }
}

export async function listLibrary(): Promise<LibraryBook[]> {
  requireDesktop();
  return invoke<LibraryBook[]>("list_library");
}

/**
 * Marks a book unread: its saved position and progress are removed and its reading sessions
 * no longer count as finishing it. Resolves false for a book no longer in the catalog.
 */
export async function markBookUnread(id: string): Promise<boolean> {
  requireDesktop();
  return invoke<boolean>("mark_book_unread", { id });
}

/**
 * Moves each book's progress to its end, finished at `completedAt` (else now), returning the IDs
 * marked; uncounted books stay.
 */
export async function markBooksCompleted(ids: string[], completedAt?: number): Promise<string[]> {
  requireDesktop();
  return invoke<string[]>("mark_books_completed", { ids, completedAt: completedAt ?? null });
}

/** Whether the Reader may ask, near the book's end, if it is finished. */
export async function getCompletionOffer(id: string): Promise<boolean> {
  return isTauri() && (await invoke<unknown>("get_completion_offer", { id })) === true;
}

/** Keeps that the reader closed that question, so this book is not asked about again. */
export async function declineBookCompletion(id: string): Promise<void> {
  requireDesktop();
  await invoke("decline_book_completion", { id });
}

/** Changes the day a completed book was finished; false when it is not completed. */
export async function setBookCompletedDate(bookId: string, completedAt: number): Promise<boolean> {
  requireDesktop();
  return invoke<boolean>("set_book_completed_date", { bookId, completedAt });
}

/** Keeps the language a book's lookups read; none follows the book's own language again. */
export async function setBookLookupLanguage(
  bookId: string,
  language: LookupLanguage | null,
): Promise<boolean> {
  requireDesktop();
  return invoke<boolean>("set_book_lookup_language", { bookId, language });
}

/** Resolves one catalog record by ID without loading or checking the whole Library. */
export async function getLibraryBook(id: string): Promise<LibraryBook | null> {
  requireDesktop();
  return invoke<LibraryBook | null>("get_library_book", { id });
}

export async function importBooks(): Promise<ImportBatch> {
  requireDesktop();
  return runBulkOperation<ImportBatch>("library", "import_books");
}

/** Consumes an OS-selected drop once; private file paths never enter the request. */
export async function importDroppedBooks(dropId: string): Promise<ImportBatch> {
  requireDesktop();
  return runBulkOperation<ImportBatch>("library", "import_dropped_books", { dropId });
}

export interface LibraryFileDrag {
  phase: "enter" | "leave" | "drop";
  accepted: boolean;
  dropId: string | null;
}

/** WebView2 transfers native File objects; no path string or archive bytes cross IPC. */
export function postLibraryFiles(files: File[]): boolean {
  const webview = (
    window as Window & {
      chrome?: {
        webview?: { postMessageWithAdditionalObjects?: (message: string, files: File[]) => void };
      };
    }
  ).chrome?.webview;
  if (!isTauri() || !webview?.postMessageWithAdditionalObjects) return false;
  webview.postMessageWithAdditionalObjects("komori-library-epub-drop", files);
  return true;
}

export function onLibraryFileDrag(callback: (notice: LibraryFileDrag) => void): () => void {
  if (!isTauri()) return () => {};
  let active = true;
  let stop: (() => void) | undefined;
  void listen<LibraryFileDrag>("library-file-drag", ({ payload }) => {
    if (active) callback(payload);
  }).then(
    (unlisten) => {
      if (active) stop = unlisten;
      else unlisten();
    },
    () => {},
  );
  return () => {
    active = false;
    stop?.();
  };
}

/** A book folder: Komori imports the new EPUBs in it and its subfolders. */
export interface LibraryFolder {
  id: number;
  /** The folder as the reader chose it, for showing only. */
  path: string;
  availability: "available" | "missing" | "unreadable";
  /** Library books whose source is in the folder. */
  books: number;
}

export interface AddFolderResult {
  status: "added" | "canceled" | "duplicate" | "tooMany" | "failed";
  message: string | null;
  /** The new folder's first scan. */
  results: ImportResult[];
}

export async function listLibraryFolders(): Promise<LibraryFolder[]> {
  requireDesktop();
  return invoke<LibraryFolder[]>("list_library_folders");
}

/** Opens the native folder picker, adds the folder, and imports its EPUBs. */
export async function addLibraryFolder(): Promise<AddFolderResult> {
  requireDesktop();
  return runBulkOperation<AddFolderResult>("library", "add_library_folder");
}

/** Stops scanning a folder; its books stay in the Library. */
export async function removeLibraryFolder(id: number): Promise<boolean> {
  requireDesktop();
  return invoke<boolean>("remove_library_folder", { id });
}

/**
 * Imports the EPUBs in every book folder that no scan has met before. A book removed from the
 * Library is not imported again. Outside the desktop app there are no folders.
 */
export async function scanLibraryFolders(): Promise<ImportResult[]> {
  if (!isTauri()) return [];
  return runBulkOperation<ImportResult[]>("library", "scan_library_folders");
}

export async function relinkBook(id: string): Promise<RelinkResult> {
  requireDesktop();
  return invoke<RelinkResult>("relink_book", { id });
}

export async function removeBook(id: string): Promise<boolean> {
  requireDesktop();
  return (await runBulkOperation<RemovalBatch<boolean>>("library", "remove_book", { id })).results;
}

/** The Library catalog's size on disk in bytes. */
export async function getLibraryStoreSize(): Promise<number> {
  requireDesktop();
  return invoke<number>("get_library_store_size");
}

/** `titles` names the books in the outcome, even those the Library no longer lists. */
export async function removeBooks(
  ids: string[],
  titles?: Record<string, string>,
): Promise<RemoveResult[]> {
  requireDesktop();
  return (
    await runBulkOperation<RemovalBatch<RemoveResult[]>>("library", "remove_books", { ids }, titles)
  ).results;
}

/**
 * Puts the books, in this order (numbered from 1), in one series by hand; null puts them in
 * none, whatever their metadata says. Returns how many books changed.
 */
export async function setBookSeries(ids: string[], series: string | null): Promise<number> {
  requireDesktop();
  const result = await invoke<{ updated: number }>("set_book_series", { ids, series });
  return result.updated;
}

/** A book's title and author to show; one left out stays, a blank one shows the book's own. */
export interface BookEdit {
  id: string;
  title?: string;
  author?: string;
}

/**
 * Shows the books under these titles and authors in Komori, all or none; the EPUBs are never
 * changed.
 */
export async function editBooks(edits: BookEdit[]): Promise<void> {
  requireDesktop();
  await invoke<{ updated: number }>("edit_books", { edits });
}

/** One book of a renamed group: its series by hand with the number it shows, or its author. */
export interface GroupRename {
  id: string;
  series?: string;
  seriesIndex?: number | null;
  author?: string;
}

/** Renames a series or author group by giving its books the new name, all or none. */
export async function renameBookGroup(renames: GroupRename[]): Promise<void> {
  requireDesktop();
  await invoke<{ updated: number }>("rename_book_group", { renames });
}

/** Lets the books follow their own metadata's series again. */
export async function resetBookSeries(ids: string[]): Promise<number> {
  requireDesktop();
  const result = await invoke<{ updated: number }>("reset_book_series", { ids });
  return result.updated;
}

/**
 * Calls back whenever Komori has read the language, series, and text counts of more books in
 * the background. Returns the unsubscribe function; nothing happens outside the desktop app.
 */
export function onLibraryDetailsUpdated(callback: () => void): () => void {
  if (!isTauri()) return () => {};
  let active = true;
  let stop: (() => void) | null = null;
  void listen("library-details-updated", () => {
    if (active) callback();
  }).then(
    (unlisten) => {
      if (active) stop = unlisten;
      else unlisten();
    },
    () => {},
  );
  return () => {
    active = false;
    stop?.();
  };
}
