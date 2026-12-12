import {
  ArrowClockwiseIcon,
  ArrowLeftIcon,
  BooksIcon,
  CheckCircleIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  UploadSimpleIcon,
  StackIcon,
  TrashIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { commandTarget, shortcutCommand } from "../features/reader/shortcuts";
import { failureText } from "../i18n/failure";
import { i18n, useI18n } from "../i18n/i18n";

import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { MarkCompletedDialog } from "../features/library/MarkCompletedDialog";
import { useShellSearchSlot } from "../components/layout/shellSlots";
import { EmptyState } from "../components/ui/EmptyState";
import { NoticeClose } from "../components/ui/NoticeClose";
import { resolveReaderTheme, type ReaderThemeColors } from "../features/reader/readerThemes";
import { useAppearance, type LibraryDisplay } from "../features/appearance/AppearanceProvider";
import {
  LibraryBookCard,
  type CardDetails,
  type SelectGesture,
} from "../features/library/LibraryBookCard";
import { LibraryCollection } from "../features/library/LibraryCollection";
import { LibrarySummary } from "../features/library/LibraryOverview";
import { useLibraryImport } from "../features/library/libraryImport";
import { useLibraryDrop } from "../features/library/useLibraryDrop";
import { useBulkOperation, operationLabel } from "../features/operations/bulkOperation";
import { OperationNotice } from "../features/operations/OperationNotice";
import {
  ImportNotice,
  RelinkNotice,
  relinkNoticeFor,
  type RelinkNoticeState,
} from "../features/library/LibraryNotices";
import { LibrarySearch, LibraryToolbar } from "../features/library/LibraryToolbar";
import {
  isLibraryReturn,
  libraryCache,
  librarySearchFrom,
  type ScrollPlace,
} from "../features/library/libraryCache";
import { BookEditDialog } from "../features/library/BookEditDialog";
import { SeriesDialog, type SeriesChoice } from "../features/library/SeriesDialog";
import {
  bookTitle,
  canMarkCompleted,
  groupBooks,
  ALL_BOOKS,
  groupPageLink,
  groupRenames,
  renamedGroupKey,
  READING_GROUP,
  matchesQuery,
  hasReadingProgress,
  readingStatus,
  renamableGroup,
  sectionGroup,
  seriesFromTitles,
  sortBooks,
  type LibrarySection,
  type LibraryView,
} from "../features/library/libraryView";
import {
  listLibrary,
  onLibraryDetailsUpdated,
  relinkBook,
  markBookUnread,
  markBooksCompleted,
  removeBook,
  removeBooks,
  resetBookSeries,
  setBookSeries,
  editBooks,
  renameBookGroup,
  type BookEdit,
  type LibraryBook,
} from "../features/library/libraryApi";
import { GroupName } from "../features/library/GroupName";
import { useSelection } from "../features/selection/useSelection";
import { selectAllKey, selectionKeyTarget } from "../features/selection/selectionKeyboard";

type LibraryState =
  | { status: "loading"; books: LibraryBook[] }
  | { status: "ready"; books: LibraryBook[] }
  | { status: "error"; books: LibraryBook[]; message: string };

interface BulkFailure {
  id: string;
  title: string;
  message: string;
}

const sectionPageLink = (section: Pick<LibrarySection, "key">) => groupPageLink(section.key);

export function LibraryPage() {
  const [params] = useSearchParams();
  const group = params.get("group");
  // Each group's page starts afresh; the whole Library returns where it was left.
  return <LibraryContent group={group} key={group ?? ""} />;
}

function LibraryContent({ group }: { group: string | null }) {
  const { t, tp, language } = useI18n();
  const navigate = useNavigate();
  // A Library listed earlier this session shows at once, where it was left, while it refreshes.
  const [library, setLibrary] = useState<LibraryState>(() => {
    const cached = libraryCache.books();
    return cached ? { status: "ready", books: cached } : { status: "loading", books: [] };
  });
  const groupKind = group === null ? null : sectionGroup(group);
  const onGroupPage = group !== null;
  const page = group ?? "";
  const location = useLocation();
  // The whole Library returns where it was left; a group's page does when the Reader returns
  // to it, and otherwise (from See all) starts at its top.
  const [restore] = useState<ScrollPlace | undefined>(() =>
    onGroupPage && !isLibraryReturn(location.state)
      ? { scrollTop: 0 }
      : libraryCache.books()
        ? (libraryCache.place(page) ?? { scrollTop: 0 })
        : undefined,
  );
  const savePlace = useCallback((place: ScrollPlace) => libraryCache.setPlace(page, place), [page]);
  useEffect(() => {
    libraryCache.setLastPage(onGroupPage ? groupPageLink(page) : "/library");
  }, [onGroupPage, page]);
  const imports = useLibraryImport();
  const operation = useBulkOperation("library");
  const loadSequence = useRef(0);
  useEffect(
    () => () => {
      loadSequence.current += 1;
    },
    [],
  );
  const [relinkingId, setRelinkingId] = useState<string | null>(null);
  const [relinkNotice, setRelinkNotice] = useState<RelinkNoticeState | null>(null);
  const [removeTarget, setRemoveTarget] = useState<LibraryBook | null>(null);
  const [unreadTarget, setUnreadTarget] = useState<LibraryBook | null>(null);
  const [editTargets, setEditTargets] = useState<LibraryBook[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [markingUnread, setMarkingUnread] = useState(false);
  const [unreadError, setUnreadError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);
  // The books Mark as completed asks the day for, and whether they are the selection.
  const [completeTargets, setCompleteTargets] = useState<{
    ids: string[];
    selection: boolean;
  } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [bulkRemoveOpen, setBulkRemoveOpen] = useState(false);
  const [bulkRemoving, setBulkRemoving] = useState(false);
  const [bulkDialogError, setBulkDialogError] = useState<string | null>(null);
  const [bulkFailures, setBulkFailures] = useState<BulkFailure[]>([]);
  const availableBookIds = useMemo(() => library.books.map((book) => book.id), [library.books]);
  const selection = useSelection(availableBookIds);
  const { library: savedDisplay, updateLibrary, readerTheme, readerCustomThemes } = useAppearance();
  // A group's own page keeps a sort of its own, so neither changes the other's.
  const display = useMemo<LibraryDisplay>(
    () =>
      onGroupPage
        ? {
            ...savedDisplay,
            sort: savedDisplay.groupSort,
            sortReversed: savedDisplay.groupSortReversed,
          }
        : savedDisplay,
    [onGroupPage, savedDisplay],
  );
  const updateDisplay = useCallback(
    ({ sort, sortReversed, ...patch }: Partial<LibraryDisplay>) =>
      updateLibrary(
        onGroupPage
          ? {
              ...patch,
              ...(sort !== undefined && { groupSort: sort }),
              ...(sortReversed !== undefined && { groupSortReversed: sortReversed }),
            }
          : { ...patch, sort, sortReversed },
      ),
    [onGroupPage, updateLibrary],
  );
  // A search typed in the top bar on another page continues here.
  const [searchedElsewhere] = useState(() => librarySearchFrom(location.state));
  const [query, setQuery] = useState(searchedElsewhere);
  const searchSlot = useShellSearchSlot();
  const details: CardDetails = useMemo(
    () => ({
      series: display.cardSeries,
      language: display.cardLanguage,
      kanji: display.cardKanji,
      lastRead: display.cardLastRead,
    }),
    [display.cardSeries, display.cardLanguage, display.cardKanji, display.cardLastRead],
  );
  const [seriesOpen, setSeriesOpen] = useState(false);
  const [seriesBusy, setSeriesBusy] = useState(false);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const dropBusy =
    imports.busy ||
    Boolean(relinkingId) ||
    removing ||
    bulkRemoving ||
    markingUnread ||
    seriesBusy ||
    Boolean(removeTarget || unreadTarget || editTargets || bulkRemoveOpen || seriesOpen);
  const dragging = useLibraryDrop(dropBusy, imports.drop, imports.failDrop);

  useEffect(() => {
    if (library.status === "ready") libraryCache.setBooks(library.books);
  }, [library]);

  const readingBooks = useMemo(
    () => sortBooks(library.books.filter(hasReadingProgress), "recent", false),
    [library.books],
  );
  // Grouped, the Library's sort orders the groups, and each carousel's books follow the
  // group pages' sort, as See all shows them.
  const grouped = !onGroupPage && display.group !== "none";
  const bookSort = grouped ? savedDisplay.groupSort : display.sort;
  const bookSortReversed = grouped ? savedDisplay.groupSortReversed : display.sortReversed;
  const shownBooks = useMemo(
    () =>
      sortBooks(
        library.books.filter(
          (book) =>
            matchesQuery(book, query) &&
            (display.filter === "all" || readingStatus(book) === display.filter),
        ),
        bookSort,
        bookSortReversed,
      ),
    [library.books, query, display.filter, bookSort, bookSortReversed],
  );
  // A group's page shows only that group's books, in the order its carousel shows them.
  const readingTitle = t("libraryCard.continue");
  const groupSection = useMemo(
    () =>
      group === READING_GROUP
        ? { key: READING_GROUP, title: readingTitle, books: shownBooks.filter(hasReadingProgress) }
        : groupKind && group !== null
          ? (groupBooks(shownBooks, groupKind).find((section) => section.key === group) ?? null)
          : null,
    // Group names follow the interface language.
    [group, groupKind, shownBooks, language, readingTitle],
  );
  // The whole group, whatever the search or filters, for its title and summary.
  const wholeGroup = useMemo(
    () =>
      group === READING_GROUP
        ? { key: READING_GROUP, title: readingTitle, books: readingBooks }
        : groupKind && group !== null
          ? (groupBooks(library.books, groupKind).find((section) => section.key === group) ?? null)
          : null,
    [group, groupKind, library.books, language, readingBooks, readingTitle],
  );
  const sections = useMemo<LibrarySection[]>(
    () =>
      onGroupPage
        ? groupSection
          ? [{ key: groupSection.key, title: null, books: groupSection.books }]
          : []
        : groupBooks(shownBooks, display.group, display.sort, display.sortReversed),
    [
      display.group,
      display.sort,
      display.sortReversed,
      groupSection,
      onGroupPage,
      shownBooks,
      language,
    ],
  );
  const sectionBooks = useMemo(() => sections.flatMap((section) => section.books), [sections]);
  // Continue reading is the Library's first group whenever a book in progress is among the
  // books shown, most recently read first; searching and filtering narrow it as any group.
  // Ungrouped, the Library's own books follow under All books.
  const shownIds = useMemo(() => new Set(shownBooks.map((book) => book.id)), [shownBooks]);
  const allBooksTitle = t("libraryToolbar.filter.all");
  const collectionSections = useMemo<readonly LibrarySection[]>(() => {
    const reading = onGroupPage ? [] : readingBooks.filter((book) => shownIds.has(book.id));
    if (reading.length === 0) return sections;
    return [
      { key: READING_GROUP, title: readingTitle, books: reading },
      ...sections.map((section) =>
        section.key === ALL_BOOKS ? { ...section, title: allBooksTitle } : section,
      ),
    ];
  }, [allBooksTitle, onGroupPage, readingBooks, readingTitle, sections, shownIds]);
  // The books in the order they are shown, which Shift+click ranges and series numbers follow.
  const orderedIds = useMemo(() => sectionBooks.map((book) => book.id), [sectionBooks]);
  const orderedIdsRef = useRef(orderedIds);
  orderedIdsRef.current = orderedIds;
  // Continue reading stays while selecting; Shift+click there ranges over its own books.
  const readingIdsRef = useRef<string[]>([]);
  readingIdsRef.current = readingBooks.map((book) => book.id);
  const anchorRef = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const books = await listLibrary();
      if (sequence !== loadSequence.current) return false;
      setLibrary({ status: "ready", books });
      return true;
    } catch (error) {
      if (sequence !== loadSequence.current) return false;
      setLibrary((current) => ({
        status: "error",
        books: current.books,
        message: errorMessage(error),
      }));
      return false;
    }
  }, []);

  // A renamed series or author group renames all its books, whatever the search or filters
  // show; a group's page follows its new name.
  const libraryBooks = library.books;
  const renameGroup = useCallback(
    async (section: Pick<LibrarySection, "key">, name: string) => {
      const kind = renamableGroup(section.key);
      if (!kind) return;
      const books =
        groupBooks(libraryBooks, kind).find((each) => each.key === section.key)?.books ?? [];
      if (books.length === 0) return;
      setRenameError(null);
      try {
        await renameBookGroup(groupRenames(section.key, books, name));
        await refresh();
        const renamed = renamedGroupKey(section.key, name);
        if (onGroupPage && renamed) navigate(groupPageLink(renamed), { replace: true });
      } catch (error) {
        setRenameError(errorMessage(error));
      }
    },
    [libraryBooks, navigate, onGroupPage, refresh],
  );

  // Import results show while the Library is open and are cleared once it is left.
  const { view: viewImports } = imports;
  useEffect(() => viewImports(), [viewImports]);

  // Lists again on every visit and after each import that added to the catalog.
  useEffect(() => {
    void refresh();
  }, [refresh, imports.version]);

  // Each visit (and a reload) also looks for new books in the book folders; any it imports
  // count as an import, so the Library lists again.
  const { scanFolders } = imports;
  useEffect(() => {
    void scanFolders();
  }, [scanFolders]);

  // Languages, series, and counts of older books arrive in the background after startup.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onLibraryDetailsUpdated(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 300);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [refresh]);

  const { active: selecting, add: addToSelection, toggle: toggleSelected } = selection;
  const enterSelection = selection.enter;
  // A plain or Ctrl/Cmd+click flips one book and becomes the anchor; Shift+click adds every
  // book shown between the anchor and this one. Either starts selecting.
  const selectBook = useCallback(
    (id: string, gesture: SelectGesture, ids: readonly string[] = orderedIdsRef.current) => {
      if (operation?.active) return;
      if (!selecting) {
        setBulkFailures([]);
        enterSelection();
      }
      const from = anchorRef.current ? ids.indexOf(anchorRef.current) : -1;
      const to = ids.indexOf(id);
      if (gesture === "range" && from >= 0 && to >= 0) {
        addToSelection(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
        return;
      }
      toggleSelected(id);
      anchorRef.current = id;
    },
    [addToSelection, enterSelection, selecting, toggleSelected, operation?.active],
  );
  const selectShelfBook = useCallback(
    (id: string, gesture: SelectGesture) => selectBook(id, gesture, readingIdsRef.current),
    [selectBook],
  );

  const dialogOpen =
    bulkRemoveOpen ||
    removeTarget !== null ||
    unreadTarget !== null ||
    editTargets !== null ||
    seriesOpen;
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (
        dialogOpen ||
        document.querySelector("dialog[open]") ||
        (event.target as Element | null)?.closest?.(
          '[role="menu"], [role="listbox"], [role="dialog"]',
        )
      )
        return;
      const command = shortcutCommand(event, "Library");
      if (!command) return;
      event.preventDefault();
      if (command === "library-search") {
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>(".book-search input")?.focus(),
        );
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [dialogOpen]);
  // A group's page goes back to the whole Library with Escape or Alt+Left, as its back link does,
  // also from a book's selection box but not from a text field.
  useEffect(() => {
    const choice = 'input[type="checkbox"], input[type="radio"]';
    if (!onGroupPage || selection.active || dialogOpen) return;
    function handleKey(event: KeyboardEvent) {
      const back =
        (event.key === "Escape" && !event.altKey) || (event.key === "ArrowLeft" && event.altKey);
      if (
        !back ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        document.querySelector("dialog[open]") ||
        !(commandTarget(event.target, true) || (event.target as Element).matches?.(choice))
      )
        return;
      event.preventDefault();
      navigate("/library");
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [dialogOpen, navigate, onGroupPage, selection.active]);
  useEffect(() => {
    if (!selection.active || dialogOpen || operation?.active) return;
    function handleKey(event: KeyboardEvent) {
      if (!selectionKeyTarget(event, ".page--library, .library-selection-bar")) return;
      if (event.key === "Escape" && !event.ctrlKey && !event.metaKey) {
        selection.cancel();
        setBulkFailures([]);
        anchorRef.current = null;
      } else if (selectAllKey(event)) {
        event.preventDefault();
        selection.replace(orderedIdsRef.current);
      } else if (
        event.key === "Delete" &&
        !event.ctrlKey &&
        !event.metaKey &&
        selection.selectedCount > 0
      ) {
        event.preventDefault();
        setBulkDialogError(null);
        setBulkRemoveOpen(true);
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [dialogOpen, selection, operation?.active]);

  // A ref guards against a second picker even before the relinking state re-renders.
  const relinkingRef = useRef(false);
  const handleRelink = useCallback(
    async (book: LibraryBook) => {
      if (relinkingRef.current) return;
      relinkingRef.current = true;
      setRelinkingId(book.id);
      setRelinkNotice(null);
      try {
        const result = await relinkBook(book.id);
        if (result.status === "relinked") {
          // The refreshed record names the new cover revision, so its card shows the new cover.
          const refreshed = await refresh();
          setRelinkNotice(
            refreshed
              ? {
                  kind: "success",
                  title: i18n().t("library.relinked"),
                  message: i18n().t("library.relinkedMessage", {
                    title: book.title ?? book.fileName,
                  }),
                }
              : {
                  kind: "error",
                  title: i18n().t("library.relinkedNoRefresh"),
                  message: i18n().t("library.relinkedNoRefreshMessage"),
                },
          );
        } else {
          setRelinkNotice(relinkNoticeFor(result));
        }
      } catch {
        setRelinkNotice({
          kind: "error",
          title: i18n().t("library.relinkFailed"),
          message: i18n().t("library.relinkFailedNative"),
        });
      } finally {
        relinkingRef.current = false;
        setRelinkingId(null);
      }
    },
    [refresh],
  );
  const relink = useCallback((book: LibraryBook) => void handleRelink(book), [handleRelink]);

  const requestRemoval = useCallback((book: LibraryBook) => {
    setRemoveError(null);
    setRemoveTarget(book);
  }, []);

  async function confirmRemoval() {
    if (!removeTarget || removing || operation?.active) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const removed = await removeBook(removeTarget.id);
      if (!removed) throw new Error(i18n().t("library.notInLibrary"));
      setLibrary((current) => ({
        ...current,
        books: current.books.filter((book) => book.id !== removeTarget.id),
      }));
      setRemoveTarget(null);
    } catch (error) {
      setRemoveError(errorMessage(error));
    } finally {
      setRemoving(false);
    }
  }

  const requestEdit = useCallback((book: LibraryBook) => {
    setEditError(null);
    setEditTargets([book]);
  }, []);

  async function saveEdits(edits: BookEdit[]) {
    const several = (editTargets?.length ?? 0) > 1;
    setEditing(true);
    setEditError(null);
    try {
      await editBooks(edits);
      await refresh();
      setEditTargets(null);
      if (several) cancelSelection();
    } catch (error) {
      setEditError(errorMessage(error));
    } finally {
      setEditing(false);
    }
  }

  const requestUnread = useCallback((book: LibraryBook) => {
    setUnreadError(null);
    setUnreadTarget(book);
  }, []);

  async function confirmUnread() {
    if (!unreadTarget) return;
    setMarkingUnread(true);
    setUnreadError(null);
    try {
      const marked = await markBookUnread(unreadTarget.id);
      if (!marked) throw new Error(i18n().t("library.notInLibrary"));
      await refresh();
      setUnreadTarget(null);
    } catch (error) {
      setUnreadError(errorMessage(error));
    } finally {
      setMarkingUnread(false);
    }
  }

  // Marking completed asks only the day they were finished; the saved position stays.
  const markCompleted = useCallback(
    async (ids: string[], completedAt: number) => {
      setCompleting(true);
      setCompleteError(null);
      try {
        await markBooksCompleted(ids, completedAt);
        await refresh();
        return true;
      } catch (error) {
        setCompleteError(errorMessage(error));
        return false;
      } finally {
        setCompleting(false);
      }
    },
    [refresh],
  );
  const requestCompleted = useCallback((book: LibraryBook) => {
    setCompleteError(null);
    setCompleteTargets({ ids: [book.id], selection: false });
  }, []);

  function cancelSelection() {
    selection.cancel();
    setBulkFailures([]);
    anchorRef.current = null;
  }

  const seriesNames = useMemo(
    () =>
      [...new Set(library.books.flatMap((book) => (book.series ? [book.series] : [])))].sort(
        (a, b) => a.localeCompare(b),
      ),
    [library.books],
  );
  // Whether any chosen book can be marked completed.
  const canComplete = useMemo(
    () =>
      library.books.some((book) => selection.selectedIds.has(book.id) && canMarkCompleted(book)),
    [library.books, selection.selectedIds],
  );
  // The series every chosen book shares or, without one, the name their titles begin with.
  const sharedSeries = useMemo(() => {
    const chosen = library.books.filter((book) => selection.selectedIds.has(book.id));
    const first = chosen[0]?.series ?? "";
    return first && chosen.every((book) => book.series === first)
      ? first
      : seriesFromTitles(chosen.map(bookTitle));
  }, [library.books, selection.selectedIds]);

  async function saveSeries(choice: SeriesChoice) {
    // Numbered in the order shown; any selected book no longer shown follows.
    const shown = orderedIds.filter((id) => selection.selectedIds.has(id));
    const shownSet = new Set(shown);
    const ids = [...shown, ...[...selection.selectedIds].filter((id) => !shownSet.has(id))];
    if (ids.length === 0) return;
    setSeriesBusy(true);
    setSeriesError(null);
    try {
      if (choice.kind === "metadata") await resetBookSeries(ids);
      else await setBookSeries(ids, choice.kind === "name" ? choice.name : null);
      await refresh();
      setSeriesOpen(false);
      cancelSelection();
    } catch (error) {
      setSeriesError(errorMessage(error));
    } finally {
      setSeriesBusy(false);
    }
  }

  function requestBulkRemoval() {
    if (selection.selectedCount === 0) return;
    setBulkDialogError(null);
    setBulkRemoveOpen(true);
  }

  async function confirmBulkRemoval() {
    const requestedIds = [...selection.selectedIds];
    if (requestedIds.length === 0 || bulkRemoving || operation?.active) return;
    setBulkRemoving(true);
    setBulkDialogError(null);
    setBulkFailures([]);
    try {
      const results = await removeBooks(
        requestedIds,
        Object.fromEntries(
          library.books
            .filter((book) => selection.selectedIds.has(book.id))
            .map((book) => [book.id, book.title ?? book.fileName]),
        ),
      );
      const byId = new Map(results.map((result) => [result.id, result]));
      const removedIds = new Set(requestedIds.filter((id) => byId.get(id)?.status === "removed"));
      const failed = requestedIds
        .filter((id) => !removedIds.has(id))
        .map((id) => {
          const book = library.books.find((item) => item.id === id);
          return {
            id,
            title: book?.title ?? book?.fileName ?? i18n().t("library.untitled"),
            message: byId.get(id)?.message ?? i18n().t("library.noRemovalResult"),
          };
        });

      setLibrary((current) => ({
        ...current,
        books: current.books.filter((book) => !removedIds.has(book.id)),
      }));
      setBulkRemoveOpen(false);
      if (failed.length > 0) {
        selection.replace(failed.map((item) => item.id));
        setBulkFailures(failed);
      } else {
        selection.cancel();
      }
    } catch (error) {
      setBulkDialogError(errorMessage(error));
    } finally {
      setBulkRemoving(false);
    }
  }

  const card = useCallback(
    (book: LibraryBook, view: LibraryView, onSelect: typeof selectBook) => (
      <LibraryBookCard
        busy={Boolean(operation?.active)}
        key={book.id}
        book={book}
        view={view}
        details={details}
        onRelink={relink}
        onRemove={requestRemoval}
        onEdit={requestEdit}
        onMarkUnread={requestUnread}
        onMarkCompleted={requestCompleted}
        relinkDisabled={relinkingId !== null || Boolean(operation?.active)}
        relinking={relinkingId === book.id}
        onSelect={onSelect}
        selected={selection.isSelected(book.id)}
        selectionMode={selection.active}
      />
    ),
    [
      details,
      relink,
      relinkingId,
      requestRemoval,
      requestEdit,
      requestUnread,
      requestCompleted,
      selection.active,
      selection.isSelected,
      operation?.active,
    ],
  );
  const renderBook = useCallback(
    (book: LibraryBook) => card(book, display.view, selectBook),
    [card, display.view, selectBook],
  );
  // Continue reading's cards, in the Library's view as any group's.
  const renderShelfBook = useCallback(
    (book: LibraryBook) => card(book, display.view, selectShelfBook),
    [card, display.view, selectShelfBook],
  );

  // The search stays in the top bar even when the Library is empty.
  const search = (
    <LibrarySearch focused={searchedElsewhere !== ""} onQueryChange={setQuery} query={query} />
  );
  const ready = library.status === "ready";
  const hasBooks = ready && library.books.length > 0;

  return (
    <div
      className="page page--library"
      style={{ ["--library-card-min" as string]: `${display.cardSize}px` }}
    >
      {dragging && (
        <div className="library-drop-overlay" role="status" aria-live="polite">
          <div className="library-drop-overlay__card">
            <UploadSimpleIcon size={44} aria-hidden="true" />
            <strong>
              {t(
                dropBusy
                  ? "operation.busy"
                  : dragging === "epub"
                    ? "library.dropEpubs"
                    : "library.epubsOnly",
              )}
            </strong>
          </div>
        </div>
      )}
      {searchSlot ? createPortal(search, searchSlot) : search}
      <h1 className="visually-hidden">{t("shell.library")}</h1>
      <div
        className="library-notices"
        style={noticeColors(resolveReaderTheme(readerTheme, readerCustomThemes))}
      >
        <OperationNotice
          operation={operation}
          items={library.books.map((book) => ({ id: book.id, title: book.title ?? book.fileName }))}
        />

        {imports.error ? (
          <div className="library-notice" role="alert">
            <span>{t("library.importFailed", { error: failureText(imports.error, t) })}</span>
            <NoticeClose onClose={imports.dismiss} />
          </div>
        ) : null}
        {imports.result ? <ImportNotice result={imports.result} onClose={imports.dismiss} /> : null}
        {completeError && !completeTargets ? (
          <div className="library-notice" role="alert">
            <span>{t("library.completeFailed", { error: failureText(completeError, t) })}</span>
            <NoticeClose onClose={() => setCompleteError(null)} />
          </div>
        ) : null}
        {renameError ? (
          <div className="library-notice" role="alert">
            <span>{t("library.renameFailed", { error: failureText(renameError, t) })}</span>
            <NoticeClose onClose={() => setRenameError(null)} />
          </div>
        ) : null}
        {relinkNotice ? (
          <RelinkNotice notice={relinkNotice} onClose={() => setRelinkNotice(null)} />
        ) : null}
        {bulkFailures.length > 0 ? (
          <div className="library-notice library-notice--error" role="alert">
            <WarningCircleIcon aria-hidden="true" />
            <div>
              <strong>{tp("library.removeFailures", bulkFailures.length)}</strong>
              <ul>
                {bulkFailures.map((failure) => (
                  <li key={failure.id}>
                    <strong>{failure.title}:</strong> {failureText(failure.message, t)}
                  </li>
                ))}
              </ul>
            </div>
            <NoticeClose onClose={() => setBulkFailures([])} />
          </div>
        ) : null}
      </div>

      <section className="library-collection" aria-labelledby="library-collection-title">
        <div className="library-section-heading">
          {onGroupPage ? (
            <div className="library-section-heading__title">
              <Link className="library-back" to="/library">
                <ArrowLeftIcon aria-hidden="true" className="flip-rtl" size={15} weight="bold" />
                {t("shell.library")}
              </Link>
              <h2 id="library-collection-title">
                {wholeGroup?.title ? (
                  <GroupName
                    name={wholeGroup.title}
                    onRename={
                      group && renamableGroup(group)
                        ? (name) => renameGroup({ key: group }, name)
                        : undefined
                    }
                  />
                ) : (
                  t("library.groupNotFound")
                )}
              </h2>
              {wholeGroup ? <LibrarySummary books={wholeGroup.books} shown={sectionBooks} /> : null}
            </div>
          ) : (
            <div className="library-section-heading__title">
              <h2 id="library-collection-title">{t("shell.library")}</h2>
              {hasBooks ? <LibrarySummary books={library.books} shown={shownBooks} /> : null}
            </div>
          )}
          {library.status === "error" ? (
            <Button
              tone="secondary"
              icon={<ArrowClockwiseIcon aria-hidden="true" />}
              onClick={() => void refresh()}
            >
              {t("common.tryAgain")}
            </Button>
          ) : hasBooks ? (
            <LibraryToolbar
              display={display}
              grouping={!onGroupPage}
              onDisplayChange={updateDisplay}
            />
          ) : null}
        </div>

        {library.status === "loading" ? (
          <Card className="content-card content-card--fill">
            <div className="library-status" role="status">
              {t("library.loading")}
            </div>
          </Card>
        ) : null}
        {library.status === "error" ? (
          <Card className="content-card content-card--fill">
            <EmptyState
              icon={WarningCircleIcon}
              title={t("library.unavailable")}
              description={library.message}
            />
          </Card>
        ) : null}
        {ready && library.books.length === 0 ? (
          <Card className="content-card content-card--fill">
            <EmptyState
              icon={BooksIcon}
              title={t("library.empty")}
              description={t("library.emptyDescription")}
              action={
                <Button
                  disabled={imports.busy}
                  icon={<PlusIcon aria-hidden="true" />}
                  onClick={() => void imports.run()}
                >
                  {imports.busy ? imports.label : t("shell.addBooks")}
                </Button>
              }
            />
          </Card>
        ) : null}
        {hasBooks && sectionBooks.length === 0 ? (
          <div className="book-library__empty" role="status">
            <MagnifyingGlassIcon aria-hidden="true" />
            <strong>{t("library.noneFound")}</strong>
            <span>{t("library.noneFoundHint")}</span>
          </div>
        ) : null}
        {ready && sectionBooks.length > 0 ? (
          <LibraryCollection
            groupLink={onGroupPage ? undefined : sectionPageLink}
            renameGroup={renameGroup}
            renderReadingBook={renderShelfBook}
            sections={collectionSections}
            onRowOffset={libraryCache.setRowOffset}
            onScroll={savePlace}
            renderBook={renderBook}
            restore={restore}
            rowOffset={libraryCache.rowOffset}
            view={display.view}
          />
        ) : null}
      </section>
      {/* On the body, so the page's own arrival animation never moves it. */}
      {hasBooks && selection.active
        ? createPortal(
            <div
              className="library-selection-bar"
              aria-label={t("library.selection")}
              role="toolbar"
            >
              <output aria-live="polite" className="library-selection-bar__count">
                {tp("library.selected", selection.selectedCount)}
              </output>
              <span className="library-selection-bar__hint">{t("library.rangeHint")}</span>
              <span aria-hidden="true" className="library-selection-bar__divider" />
              <button
                className="library-selection-bar__button"
                disabled={Boolean(operation?.active)}
                onClick={() => selection.replace(orderedIds)}
                title={t("library.selectAllTitle")}
                type="button"
              >
                {t("library.selectAll")}
              </button>
              <button
                className="library-selection-bar__button"
                disabled={selection.selectedCount === 0 || Boolean(operation?.active)}
                onClick={() => {
                  selection.replace([]);
                  anchorRef.current = null;
                }}
                type="button"
              >
                {t("library.clear")}
              </button>
              <button
                className="library-selection-bar__button"
                disabled={selection.selectedCount === 0 || Boolean(operation?.active)}
                onClick={() => {
                  setSeriesError(null);
                  setSeriesOpen(true);
                }}
                type="button"
              >
                <StackIcon aria-hidden="true" size={16} />
                {t("library.series")}
              </button>
              <button
                className="library-selection-bar__button"
                disabled={selection.selectedCount === 0 || Boolean(operation?.active)}
                onClick={() => {
                  // In the order shown; any selected book no longer shown follows.
                  const byId = new Map(library.books.map((book) => [book.id, book]));
                  const shown = orderedIds.filter((id) => selection.selectedIds.has(id));
                  const shownSet = new Set(shown);
                  const ids = [
                    ...shown,
                    ...[...selection.selectedIds].filter((id) => !shownSet.has(id)),
                  ];
                  setEditError(null);
                  setEditTargets(ids.flatMap((id) => byId.get(id) ?? []));
                }}
                type="button"
              >
                <PencilSimpleIcon aria-hidden="true" size={16} />
                {t("libraryCard.editMenu")}
              </button>
              <button
                className="library-selection-bar__button"
                disabled={!canComplete || completing || Boolean(operation?.active)}
                onClick={() => {
                  setCompleteError(null);
                  setCompleteTargets({ ids: [...selection.selectedIds], selection: true });
                }}
                type="button"
              >
                <CheckCircleIcon aria-hidden="true" size={16} />
                {t("library.markCompleted")}
              </button>
              <button
                className="library-selection-bar__button library-selection-bar__button--danger"
                disabled={selection.selectedCount === 0 || Boolean(operation?.active)}
                onClick={requestBulkRemoval}
                title={t("library.removeTitle")}
                type="button"
              >
                <TrashIcon aria-hidden="true" size={16} />
                {t("common.remove")}
              </button>
              <button
                aria-label={t("library.doneSelecting")}
                disabled={Boolean(operation?.active)}
                className="library-selection-bar__close"
                onClick={cancelSelection}
                title={t("library.doneTitle")}
                type="button"
              >
                <XIcon aria-hidden="true" size={16} weight="bold" />
              </button>
            </div>,
            document.body,
          )
        : null}
      <BookEditDialog
        books={editTargets}
        busy={editing}
        error={editError}
        onCancel={() => setEditTargets(null)}
        onConfirm={(edits) => void saveEdits(edits)}
      />
      <SeriesDialog
        busy={seriesBusy}
        count={selection.selectedCount}
        error={seriesError}
        initialName={sharedSeries}
        onCancel={() => setSeriesOpen(false)}
        onConfirm={(choice) => void saveSeries(choice)}
        open={seriesOpen}
        suggestions={seriesNames}
      />
      <ConfirmDialog
        busy={removing}
        busyLabel={operation?.active ? operationLabel(operation) : t("library.removing")}
        confirmDisabled={Boolean(operation?.active)}
        confirmLabel={t("library.removeConfirm")}
        description={t("library.removeDescription")}
        error={removeError}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => void confirmRemoval()}
        open={removeTarget !== null}
        title={t("library.removeDialogTitle")}
      />
      <MarkCompletedDialog
        busy={completing}
        error={
          completeError
            ? t("library.completeFailed", { error: failureText(completeError, t) })
            : null
        }
        onCancel={() => {
          setCompleteTargets(null);
          setCompleteError(null);
        }}
        onConfirm={(completedAt) => {
          const targets = completeTargets;
          if (!targets) return;
          void markCompleted(targets.ids, completedAt).then((marked) => {
            if (!marked) return;
            setCompleteTargets(null);
            if (targets.selection) cancelSelection();
          });
        }}
        open={completeTargets !== null}
      />
      <ConfirmDialog
        busy={markingUnread}
        busyLabel={t("library.markingUnread")}
        confirmLabel={t("library.markUnread")}
        confirmTone="primary"
        description={t("library.unreadDescription")}
        error={unreadError}
        onCancel={() => setUnreadTarget(null)}
        onConfirm={() => void confirmUnread()}
        open={unreadTarget !== null}
        title={t("library.unreadTitle")}
      />
      <ConfirmDialog
        busy={bulkRemoving}
        busyLabel={operation?.active ? operationLabel(operation) : t("library.removing")}
        confirmDisabled={Boolean(operation?.active)}
        confirmLabel={tp("library.bulkConfirm", selection.selectedCount)}
        description={tp("library.bulkDescription", selection.selectedCount)}
        error={bulkDialogError}
        onCancel={() => setBulkRemoveOpen(false)}
        onConfirm={() => void confirmBulkRemoval()}
        open={bulkRemoveOpen}
        title={tp("library.bulkTitle", selection.selectedCount)}
      />
    </div>
  );
}

/** The Library's notices wear the Reader theme, through the tokens they already use. */
function noticeColors({ background, text, selection, footerText }: ReaderThemeColors) {
  return {
    "--surface-raised": background,
    "--surface-subtle": selection,
    "--text-primary": text,
    "--text-secondary": footerText,
    "--text-muted": footerText,
    "--border-subtle": selection,
    "--accent-strong": footerText,
  } as CSSProperties;
}

function errorMessage(error: unknown): string {
  return failureText(error instanceof Error ? error.message : String(error), i18n().t);
}
