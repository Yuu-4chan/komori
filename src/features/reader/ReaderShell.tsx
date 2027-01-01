import { i18n, useI18n, type MessageKey } from "../../i18n/i18n";
import {
  useAsianFontFallback,
  useBookFontSupport,
  useReaderFonts,
  useSystemFontFaces,
} from "./readerFonts";
import {
  bookFontLanguage,
  fontChoiceLabel,
  replacementAsianFonts,
  type ReaderFontChoice,
} from "./fontChoices";
import { languageName } from "../library/libraryView";
import { usePopupFont } from "./popupFont";
import { availableFontWeights, resolveFontWeight } from "./fontWeights";
import {
  type CSSProperties,
  type FocusEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useMemo,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";

import { copyText, guardDocument } from "../../app/nativeSurfaces";
import { isAndroid } from "../../app/platform";
import { AutoscrollController } from "../../app/autoscroll";
import { WindowControls } from "../../components/layout/WindowControls";
import { Button } from "../../components/ui/Button";
import type { StepperSource } from "../../components/ui/Stepper";
import { useAppearance } from "../appearance/AppearanceProvider";
import { readerPanelTokens, themeBaseOf } from "../appearance/appThemes";
import { ThemeScope, useThemeScopeOwner } from "../../components/ui/themeScope";
import {
  acceptsReaderInput,
  arrowScrollDistance,
  arrowTurn,
  focusRestsOnBook,
  pageKey,
  revealsVnText,
  WheelNavigationQueue,
  wheelSteps,
  wholeWheelSteps,
} from "./navigationInput";
import { lookupQuery, placeLookupPopup } from "./lookupPopup";
import {
  normalizeLookupTriggers,
  triggerEnabled,
  lookupTextAllowed,
  type LookupTrigger,
  type LookupTriggerPreferences,
} from "./lookupTriggers";
import { selectionLookup } from "./textSelection";
import { useReaderMonitor } from "./useReaderMonitor";
import { readerMaxHeight as maxHeightRange, readerMaxWidth as maxWidthRange } from "./presentation";
import { resolveReaderTheme } from "./readerThemes";
import type { ReaderIdentity } from "./readerIdentity";
import type {
  ReaderBookProgress,
  ReaderLocator,
  ReaderPositionStore,
  ReaderProgressUnit,
  ReaderRect,
  ReaderRendererFactory,
  ReaderSelection,
  ReaderStatus,
} from "./renderer";
import { ReaderCompletionOffer, ReaderHint, useReaderHint } from "./ReaderNotices";
import { ReaderLookupPopup, type ChildLookupRequest } from "./ReaderLookupPopup";
import { useDefinitionSources } from "../dictionary/definitionSources";
import { setBookLookupLanguage } from "../library/libraryApi";
import {
  isLookupLanguage,
  lookupLanguageOf,
  type LookupLanguage,
} from "../dictionary/lookupLanguage";
import {
  ReaderReadingStatus,
  ReadingSpeedValue,
  useReadingSpeed,
  useStatsHover,
  type ReadingStatsSource,
} from "./ReaderReadingStatus";
import { ReadingStatsPanel } from "./ReadingStatsPanel";
import type { ReadingSpeed } from "../statistics/readingSession";
import type { ReaderFooterPreferences } from "./footerPreferences";
import { ReaderScrollbar } from "./ReaderScrollbar";
import { flattenContents, ReaderSidebar, type ReaderSidebarView } from "./ReaderSidebar";
import type { ReaderAppearancePanelProps } from "./ReaderAppearancePanel";
import { ReaderViewport } from "./ReaderViewport";
import { ReaderBackgroundSurface } from "./ReaderBackground";
import { ReaderImageViewer, type ImageViewerSession } from "./ReaderImageViewer";
import { useReaderRenderer } from "./useReaderRenderer";
import { isFarJump, ReaderReturnPoint, type ReturnPoint } from "./returnPoint";
import { rememberLastBook } from "../startup/startupApi";
import { useReadingSession } from "./useReadingSession";
import { useDiscordPresence } from "../discord/useDiscordPresence";
import type { ReadingSession } from "../statistics/readingSession";
import { useBookmarks } from "./useBookmarks";
import type { BookmarkStore } from "./bookmarks";
import { useNotes } from "./useNotes";
import type { ReaderBookmarksPanelProps } from "./ReaderBookmarksPanel";
import type { ReaderImagesPanelProps } from "./ReaderImagesPanel";
import { NoteEditor, type ReaderNotesPanelProps } from "./ReaderNotesPanel";
import type { ReaderSearchPanelProps } from "./ReaderSearchPanel";
import type { ContextMenuItem } from "../../components/ui/ContextMenu";
import { ContextToolbar } from "../../components/ui/ContextToolbar";
import { DeleteConfirm } from "./DeleteConfirm";
import { copyBookImage, imageBlob, saveBookImage } from "./bookImageActions";
import { galleryImages } from "./bookImages";
import {
  CopyIcon,
  DownloadSimpleIcon,
  HighlighterIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  TranslateIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { WikipediaIcon } from "./WikipediaIcon";
import { noteAtPoint, noteHoverCursor } from "./noteHighlights";
import { ReaderWikipediaPopup } from "./ReaderWikipediaPopup";
import type { NotePassage, NoteStore } from "./notes";
import { commandTarget, escapeReturnWindow, matchesModifiers, shortcutCommand } from "./shortcuts";
import { popupShortcut } from "./popupShortcuts";
import { useBookGlide } from "../motion/glide"; // motion-test
import { dragPages, usePageDrag } from "../motion/pageDrag"; // motion-test
import { usePopupOrigin } from "../motion/popup"; // motion-test
import { libraryCache, libraryReturn } from "../library/libraryCache";
import { amountOf } from "../../i18n/amounts";
import { bookLinkOf } from "./bookLinks";

interface Lookup {
  id: number;
  query: string;
  /** A scan's hyphenated-word part (see `ReaderSelection.part`). */
  part?: number;
  sentence?: string;
  trigger: LookupTrigger;
  /** The root lookup's highlight of its match in the book. */
  onMatch?: (length: number, offset?: number) => void;
  /** The root lookup's text in the book, which the phone's sheet keeps clear of. */
  rect?: ReaderRect;
  placement: { left: number; top: number; width: number; height: number; above?: boolean };
}

// On the phone, the book is read by touch, without the sidebar or the window's controls.
const MobileReader =
  import.meta.env.TAURI_ENV_PLATFORM === "android"
    ? lazy(() =>
        import("../../mobile/MobileReader").then((module) => ({ default: module.MobileReader })),
      )
    : null;

interface ReaderShellProps {
  identity?: ReaderIdentity;
  rendererFactory?: ReaderRendererFactory;
  positionStore?: ReaderPositionStore;
  bookmarkStore?: BookmarkStore;
  noteStore?: NoteStore;
}

export function ReaderShell({
  identity = { status: "empty" },
  rendererFactory,
  positionStore,
  bookmarkStore,
  noteStore,
}: ReaderShellProps) {
  const { t, inSentence } = useI18n();
  // A floating sidebar starts hidden, so a book opens immersed; the left edge brings it back.
  const [sidebarShown, setSidebarShown] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [sidebarView, setSidebarView] = useState<ReaderSidebarView>("main");
  const [roomBesideBook, setRoomBesideBook] = useState(() => !narrowLayout());
  const appearanceRef = useRef<HTMLButtonElement>(null);
  const bookmarksRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLButtonElement>(null);
  const imagesRef = useRef<HTMLButtonElement>(null);
  const notesRef = useRef<HTMLButtonElement>(null);
  const [noteDraft, setNoteDraft] = useState<{ store?: NoteStore; place: NotePassage } | null>(
    null,
  );
  // A saved note opened from the phone's selection toolbar, edited in place.
  const [noteEditing, setNoteEditing] = useState<{ store?: NoteStore; id: string } | null>(null);
  const capturingNote = useRef(false);
  const notes = useNotes(noteStore);
  // The saved passage a deletion waits on, until the reader confirms it.
  const [deletingNote, setDeletingNote] = useState<string | null>(null);
  const deletingItem = notes.items.find((item) => item.id === deletingNote);
  const editingNote =
    noteEditing && noteEditing.store === noteStore
      ? notes.items.find((item) => item.id === noteEditing.id)
      : undefined;
  const noteContext = useMemo(
    () => ({ store: noteStore, factory: rendererFactory, active: true }),
    [noteStore, rendererFactory],
  );
  const noteContextRef = useRef(noteContext);
  noteContextRef.current = noteContext;
  useEffect(() => {
    noteContext.active = true;
    return () => {
      noteContext.active = false;
    };
  }, [noteContext]);
  const [feedback, setFeedback] = useState("");
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [escapeWarning, setEscapeWarning] = useState(false);
  const escapeDeadline = useRef(0);
  const escapeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearEscape = useCallback(() => {
    escapeDeadline.current = 0;
    clearTimeout(escapeTimer.current);
    setEscapeWarning(false);
  }, []);
  /** Text the text menu's Search sends to the Search panel. */
  const [searchRequest, setSearchRequest] = useState<{ query: string }>();
  const showFeedback = useCallback((message: string) => {
    clearTimeout(feedbackTimer.current);
    setFeedback(message);
    feedbackTimer.current = setTimeout(() => setFeedback(""), 2600);
  }, []);
  const [imageViewer, setImageViewer] = useState<{
    factory?: ReaderRendererFactory;
    session: ImageViewerSession;
    /** Opened from the sidebar's images, beside the sidebar. */
    docked?: boolean;
    pick?: { index: number };
    shown?: number;
  } | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const imageOpen = useRef(false);
  const bookImageRequest = useRef<AbortController | null>(null);
  const bookImageClick = useRef<(element: Element) => void>(() => {});
  // The book's own right-click toolbar: on selected text, a saved note or an image. It shows
  // above `x, y` (the pointer, or the selection's start from the keyboard), or below `below`.
  const [bookMenu, setBookMenu] = useState<
    | ({ x: number; y: number; below?: number; keyboard?: boolean } & (
        | { kind: "text"; text: string; lookup: ReaderSelection | null }
        | { kind: "image"; element: Element }
        | { kind: "note"; id: string }
      ))
    | null
  >(null);
  // The Wikipedia page selected text names, shown where the text menu opened.
  const [wikipedia, setWikipedia] = useState<{ x: number; y: number; text: string } | null>(null);
  const [focusNote, setFocusNote] = useState<{ id: string } | undefined>();
  // How many times the image viewer has gone to an image's page, which the phone's
  // Images sheet closes for.
  const [imageJumps, setImageJumps] = useState(0);
  const bookContextMenu = useRef<(event: MouseEvent, document: Document) => void>(() => {});
  const bookNoteMenu = useRef<(event: MouseEvent, document: Document, id: string) => void>(
    () => {},
  );
  imageOpen.current =
    imageViewer !== null &&
    imageViewer.factory === rendererFactory &&
    !imageViewer.session.signal.aborted;
  const dockedViewer = imageOpen.current && !!imageViewer?.docked;
  const showViewerIndex = useCallback(
    (shown: number) =>
      setImageViewer((current) =>
        current && current.shown !== shown ? { ...current, shown } : current,
      ),
    [],
  );
  const bookmarks = useBookmarks(bookmarkStore);
  const viewportRef = useRef<HTMLElement>(null);
  const pointerOverSidebar = useRef(false);
  const readingAreaRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const appearance = useAppearance();
  const { fonts: managedFonts, loaded: fontsListed } = useReaderFonts();
  // The default Yu Mincho, or the Noto Serif JP that stands in for it on a computer without it.
  const shownAsianFont = useAsianFontFallback(appearance.readerAsianFont);
  const bookLanguage = identity.status === "book" ? identity.book.language : undefined;
  const fontLanguage = bookFontLanguage(bookLanguage);
  // A font picked in a Chinese, Japanese or Korean book stays with that language. Otherwise the saved font
  // is kept where it has the book's text, and replaced for this book where it doesn't.
  const pickedAsianFont = fontLanguage && appearance.readerAsianFontByLanguage[fontLanguage];
  const savedAsianFont = shownAsianFont ?? appearance.readerAsianFont;
  const savedFontFits = useBookFontSupport(
    fontLanguage && !pickedAsianFont ? savedAsianFont : undefined,
    identity.status === "book" ? identity.book.id : undefined,
  );
  const replacedFont =
    fontLanguage && !pickedAsianFont && savedFontFits === false
      ? replacementAsianFonts[fontLanguage]
      : undefined;
  const asianFont = pickedAsianFont ?? replacedFont ?? savedAsianFont;
  // With the book's own formatting no Komori font is shown, so none is said to change.
  const fontNotice =
    replacedFont && bookLanguage && !appearance.readerBookFormatting
      ? t("reader.fontChanged", {
          font: fontChoiceLabel(replacedFont),
          language: inSentence(languageName(bookLanguage)),
        })
      : "";
  const checkedFaces = useSystemFontFaces([appearance.readerWesternFont, asianFont]);
  const systemFaces = checkedFaces ?? [];
  // A book is laid out once its fonts are known, so it does not open in one and turn to another.
  const fontsKnown =
    fontsListed &&
    !!shownAsianFont &&
    !!checkedFaces &&
    identity.status !== "loading" &&
    savedFontFits !== undefined;
  const westernWeight = resolveFontWeight(
    appearance.readerWesternFontWeight,
    availableFontWeights(appearance.readerWesternFont, managedFonts),
  );
  const asianWeight = resolveFontWeight(
    appearance.readerAsianFontWeight,
    availableFontWeights(asianFont, managedFonts),
  );
  const downloadedFonts = managedFonts
    .filter(
      (f) =>
        f.available &&
        [asianFont, appearance.readerWesternFont].some(
          (choice) => choice.source === "google" && choice.id === (f.familyId ?? f.id),
        ),
    )
    .map((f) => f.id);
  const selectedUploadedFamilies = managedFonts
    .filter(
      (f) =>
        f.source === "uploaded" &&
        [asianFont, appearance.readerWesternFont].some(
          (c) => c.source === "uploaded" && c.id === f.id,
        ),
    )
    .map((f) => f.family);
  const uploadedFonts = managedFonts
    .filter(
      (f) => f.source === "uploaded" && f.available && selectedUploadedFamilies.includes(f.family),
    )
    .map((f) => ({ id: f.id, family: f.family, weight: f.weight!, style: f.style! }));
  const { readerPopupWidth, readerPopupHeight, readerPopupChildLevels } = appearance;
  // Lookups read the language chosen for this book, else the book's own when it has a
  // dictionary, else the app's lookup language.
  const openBook = identity.status === "book" ? identity.book : null;
  const [pickedLookupLanguage, setPickedLookupLanguage] = useState<{
    bookId: string;
    language: LookupLanguage | null;
  } | null>(null);
  const savedLookupLanguage = isLookupLanguage(openBook?.lookupLanguage)
    ? openBook.lookupLanguage
    : null;
  const chosenLookupLanguage =
    pickedLookupLanguage && pickedLookupLanguage.bookId === openBook?.id
      ? pickedLookupLanguage.language
      : savedLookupLanguage;
  const bookLookupLanguage = lookupLanguageOf(bookLanguage);
  const otherLanguage =
    bookLookupLanguage !== appearance.lookupLanguage ? bookLookupLanguage : undefined;
  const otherDefinitions = useDefinitionSources(otherLanguage !== undefined, otherLanguage);
  // A book in another lookup language than lookups read, with no dictionary of its own.
  const bookWithoutDictionary =
    !chosenLookupLanguage && otherDefinitions === false ? otherLanguage : undefined;
  const followedLookupLanguage =
    otherLanguage && otherDefinitions ? otherLanguage : appearance.lookupLanguage;
  const lookupLanguage = chosenLookupLanguage ?? followedLookupLanguage;
  const chooseLookupLanguage = (language: LookupLanguage) => {
    if (!openBook) return;
    const before = pickedLookupLanguage;
    // The book's own language, once it is the one followed, needs no choice of its own.
    const follows = language === bookLookupLanguage && language === followedLookupLanguage;
    const picked = { bookId: openBook.id, language: follows ? null : language };
    setPickedLookupLanguage(picked);
    setBookLookupLanguage(picked.bookId, picked.language).catch(() => {
      setPickedLookupLanguage((current) => (current === picked ? before : current));
      showFeedback(i18n().t("devices.saveError"));
    });
  };
  // The popup font loads with the book, so the first lookup shows in it at once.
  usePopupFont(appearance.readerPopupFont, lookupLanguage);
  const triggerKey = JSON.stringify({ ...normalizeLookupTriggers(appearance), lookupLanguage });
  const triggers = useMemo(() => JSON.parse(triggerKey) as LookupTriggerPreferences, [triggerKey]);
  const triggersRef = useRef(triggers);
  triggersRef.current = triggers;
  // Keep the renderer's selection callback stable when lookup is switched off or on.
  // Selected text or a Shift scan, anchored beside it; each report starts a new lookup.
  // Child popups (lookups from inside a popup) follow the root lookup, deepest last.
  const [lookups, setLookups] = useState<Lookup[]>([]);
  // Read once for the book's popups rather than once per lookup.
  const definitionSources = useDefinitionSources(true, lookupLanguage);
  const lookup = lookups[0] ?? null;
  const lookupOpen = useRef(false);
  // When a press last closed the lookup, so the phone's tap that did reads on no further.
  const lookupPressClosedAt = useRef(Number.NEGATIVE_INFINITY);
  lookupOpen.current = lookup !== null;
  const lookupIds = useRef(0);
  const popupRef = useRef<HTMLElement>(null);
  const insidePopup = (target: EventTarget | null) =>
    !!(target as Element | null)?.closest?.(".reader-lookup");
  // In VN, finishes the text reveal in progress, or reads on once all text shows (true
  // when it did either); undefined outside VN.
  const vnStep = useRef<((advance: boolean) => boolean) | undefined>(undefined);
  const highlightPointerMatchRef = useRef<
    (scanId: number | null, length?: number, offset?: number) => void
  >(() => {});
  const closeLookup = useCallback(() => {
    // Keys go back to the book when a popup held focus.
    if ((document.activeElement as Element | null)?.closest?.(".reader-lookup"))
      viewportRef.current?.focus({ preventScroll: true });
    lookupIds.current++;
    highlightPointerMatchRef.current(null);
    setLookups([]);
  }, []);
  // What held focus when each child popup opened, by its depth, so closing it gives focus back.
  const childOpeners = useRef<(HTMLElement | null)[]>([]);
  // Escape closes the deepest popup first.
  const closeDeepestLookup = useCallback(() => {
    const popups = Array.from(
      document.querySelectorAll<HTMLElement>(".reader-lookup:not(.reader-lookup--preview)"),
    );
    const depth = popups.length - 1;
    const focused = document.activeElement;
    // Focus in the closing popup goes back to what opened it, or else to the book.
    if (depth >= 1 && focused && popups[depth].contains(focused)) {
      const opener = childOpeners.current[depth];
      if (opener?.isConnected && popups[depth - 1].contains(opener))
        opener.focus({ preventScroll: true });
      else viewportRef.current?.focus({ preventScroll: true });
    }
    setLookups((current) => {
      if (current.length <= 1) return current;
      return current.slice(0, -1);
    });
  }, []);
  const openChildLookup = useCallback(
    (depth: number, request: ChildLookupRequest) => {
      const area = viewportRef.current?.getBoundingClientRect();
      const origin = readingAreaRef.current?.getBoundingClientRect();
      if (!area || !origin || depth >= readerPopupChildLevels) return undefined;
      const focused = document.activeElement;
      childOpeners.current[depth + 1] =
        focused instanceof HTMLElement && focused.closest(".reader-lookup") ? focused : null;
      const shown = placeLookupPopup(request.rect, area, "horizontal", {
        width: readerPopupWidth,
        height: readerPopupHeight,
      });
      const id = ++lookupIds.current;
      setLookups((current) => {
        if (!current[depth]) return current;
        return [
          ...current.slice(0, depth + 1),
          {
            id,
            query: request.query,
            ...(request.part !== undefined ? { part: request.part } : {}),
            sentence: current[0].sentence,
            trigger: current[0].trigger,
            placement: {
              left: shown.left - origin.left,
              top: shown.top - origin.top,
              width: shown.right - shown.left,
              height: shown.bottom - shown.top,
              above: shown.bottom <= request.rect.top,
            },
          },
        ];
      });
      return id;
    },
    [readerPopupWidth, readerPopupHeight, readerPopupChildLevels],
  );
  // A lookup from the Wikipedia card: a root lookup beside its word, over the card.
  const openCardLookup = useCallback(
    (request: ChildLookupRequest) => {
      const area = viewportRef.current?.getBoundingClientRect();
      const origin = readingAreaRef.current?.getBoundingClientRect();
      if (!area || !origin || !triggersRef.current.readerPopupEnabled) return undefined;
      const shown = placeLookupPopup(request.rect, area, "horizontal", {
        width: readerPopupWidth,
        height: readerPopupHeight,
      });
      highlightPointerMatchRef.current(null);
      const id = ++lookupIds.current;
      setLookups([
        {
          id,
          query: request.query,
          ...(request.part !== undefined ? { part: request.part } : {}),
          trigger: request.trigger ?? "pointer",
          placement: {
            left: shown.left - origin.left,
            top: shown.top - origin.top,
            width: shown.right - shown.left,
            height: shown.bottom - shown.top,
            above: shown.bottom <= request.rect.top,
          },
        },
      ]);
      return id;
    },
    [readerPopupWidth, readerPopupHeight],
  );
  const onSelectionChanged = useCallback(
    (selection: ReaderSelection | null) => {
      if (imageOpen.current || document.querySelector("dialog[open]")) return;
      const query = selection ? lookupQuery(selection.text) : "";
      const area = viewportRef.current?.getBoundingClientRect();
      const origin = readingAreaRef.current?.getBoundingClientRect();
      if (!triggersRef.current.readerPopupEnabled || !selection || !query || !area || !origin) {
        closeLookup();
        return;
      }
      // Shift scans and keyboard selections retain their own triggers.
      const trigger = selection.origin ?? (selection.scanId === undefined ? "keyboard" : "shift");
      if (
        !triggerEnabled(triggersRef.current, trigger) ||
        !lookupTextAllowed(triggersRef.current, query)
      )
        return;
      // On the phone the popup shows above or below the word, as across horizontal text: the
      // narrow screen leaves no room beside a vertical line.
      const flow = isAndroid ? "horizontal" : selection.writingMode;
      const shown = placeLookupPopup(
        selection.rect,
        area,
        flow,
        { width: readerPopupWidth, height: readerPopupHeight },
        selection.direction,
      );
      // Browser selections keep their own highlighting. A new pointer scan has already
      // cleared the old paint inside the adapter while retaining its new detached ranges.
      if (selection.scanId === undefined) highlightPointerMatchRef.current(null);
      const id = ++lookupIds.current;
      setLookups([
        {
          id,
          query,
          ...(selection.part !== undefined ? { part: selection.part } : {}),
          sentence: selection.sentence,
          trigger,
          rect: selection.rect,
          onMatch: (length, offset) => {
            if (
              triggerEnabled(triggersRef.current, trigger) &&
              lookupIds.current === id &&
              selection.scanId !== undefined
            )
              if (offset) highlightPointerMatchRef.current(selection.scanId, length, offset);
              else highlightPointerMatchRef.current(selection.scanId, length);
          },
          placement: {
            left: shown.left - origin.left,
            top: shown.top - origin.top,
            width: shown.right - shown.left,
            height: shown.bottom - shown.top,
            above: flow === "horizontal" && shown.bottom <= selection.rect.top,
          },
        },
      ]);
    },
    [closeLookup, readerPopupWidth, readerPopupHeight],
  );
  const {
    readerWheelStep,
    setReaderWheelStep,
    readerFontSize,
    setReaderFontSize,
    readerLineHeight,
    setReaderLineHeight,
    readerLetterSpacing,
    setReaderLetterSpacing,
    readerWordSpacing,
    setReaderWordSpacing,
    readerWesternFont,
    readerFontFamilyGroup1,
    readerFontFamilyGroup2,
    readerParagraphIndent,
    setReaderParagraphIndent,
    readerParagraphMargin,
    setReaderParagraphMargin,
    readerPageMargin,
    setReaderPageMargin,
    readerMaxWidth,
    setReaderMaxWidth,
    readerMaxHeight,
    setReaderMaxHeight,
    readerWritingMode,
    setReaderWritingMode,
    readerTextOrientation,
    setReaderTextOrientation,
    readerTextJustification,
    setReaderTextJustification,
    readerPrettyTextWrap,
    setReaderPrettyTextWrap,
    readerBookFormatting,
    setReaderBookFormatting,
    readerHideFurigana,
    setReaderHideFurigana,
    readerFuriganaStyle,
    setReaderFuriganaStyle,
    readerMinorImages,
    setReaderMinorImages,
    readerBlurImage,
    readerBlurMode,
    setReaderBlurMode,
    setReaderBlurImage,
    readerPageLayout,
    setReaderPageLayout,
    readerViewMode,
    setReaderViewMode,
    readerVnParagraphs,
    readerVnTextSpeed,
    readerSidebarPinned: savedSidebarPinned,
    setReaderSidebarPinned,
    readerTheme,
    setReaderTheme,
    readerCustomThemes,
    createReaderCustomTheme,
    updateReaderCustomTheme,
    deleteReaderCustomTheme,
  } = useAppearance();
  // Too narrow to read beside it, a saved pinned sidebar floats and hides like an unpinned one.
  const sidebarPinned = savedSidebarPinned && roomBesideBook;
  const colors = resolveReaderTheme(readerTheme, readerCustomThemes);
  // The sidebar, and the dialogs, menus and toolbars of the Reader, wear the Reader theme alone,
  // so they belong to the page.
  const sidebarStyle = useMemo(
    () =>
      ({
        ...readerPanelTokens(colors),
        colorScheme: themeBaseOf(colors.background),
      }) as CSSProperties,
    [colors],
  );
  // The menus, lists and tooltips drawn for anything in the Reader wear these colors too.
  useThemeScopeOwner(shellRef, sidebarStyle);
  const inputRef = useRef<{
    key: (event: KeyboardEvent, content: boolean) => void;
    wheel: (event: WheelEvent, content: boolean) => void;
    turnQueued: () => boolean;
  }>({ key: () => {}, wheel: () => {}, turnQueued: () => false });
  const contentCleanups = useRef(new Map<Document, () => void>());
  const touchRef = useRef<(event: TouchEvent) => void>(() => {});
  const selectionRef = useRef<(document: Document) => void>(() => {});
  // `P` starts, pauses and resumes the reading session.
  const sessionToggle = useRef(() => {});
  // Paginated wheel steps turn one page each, queued behind the turn in progress.
  const wheelQueue = useRef(new WheelNavigationQueue(appearance.readerChapterWheelThreshold));
  const wheelTurning = useRef(false);
  const crossingChapter = useRef(false);
  const wheelEpoch = useRef(0);
  const autoscroll = useRef<AutoscrollController | null>(null);
  const stopWheelTurns = () => {
    wheelQueue.current.reset();
    autoscroll.current?.stop();
  };
  const onContentDocument = useCallback(
    (document: Document) => {
      if (contentCleanups.current.has(document)) return;
      // Every displayed section brings a new iframe document. Drop the ones the views have
      // already let go so a long reading session does not keep old sections alive.
      for (const [previous, cleanup] of contentCleanups.current) {
        if (previous.defaultView) continue;
        cleanup();
        contentCleanups.current.delete(previous);
      }
      const key = (event: KeyboardEvent) => inputRef.current.key(event, true);
      const wheel = (event: WheelEvent) => inputRef.current.wheel(event, true);
      // A click in the book is a click outside the lookup popup.
      let closingLookup = false;
      const pointer = () => {
        clearEscape();
        closingLookup = lookupOpen.current;
        if (lookupOpen.current && triggersRef.current.readerPopupCloseBehavior !== "persistent") {
          lookupPressClosedAt.current = performance.now();
          closeLookup();
        }
      };
      // A plain click on a saved passage offers to open it in Notes or delete it.
      const noteClick = (event: MouseEvent) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          document.getSelection()?.isCollapsed === false ||
          bookLinkOf(event.target)
        )
          return;
        const id = noteAtPoint(document, event.clientX, event.clientY);
        if (!id) return;
        event.preventDefault();
        event.stopPropagation();
        bookNoteMenu.current(event, document, id);
      };
      const imageClick = (event: MouseEvent) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        const target = event.target as Element | null;
        // A linked image, an SVG link or an image map's area follows its link.
        if (bookLinkOf(target)) return;
        let image = target?.closest?.("svg") ?? target?.closest?.("img");
        while (image?.parentElement?.closest("svg")) image = image.parentElement.closest("svg");
        if (!image || image.hasAttribute("data-komori-image-action")) return;
        event.preventDefault();
        event.stopPropagation();
        bookImageClick.current(image);
      };
      // A plain click in a VN book shows all of the group's text, or reads on once all of
      // it shows, as Space does. A click that closes a lookup, looks a word up (Mouse click
      // with a left or double click) or follows a link only finishes the reveal.
      const vnClick = (event: MouseEvent) => {
        const step = vnStep.current;
        if (!step || event.defaultPrevented || event.button !== 0) return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (document.getSelection()?.isCollapsed === false) return;
        const link = !!bookLinkOf(event.target);
        step(
          !closingLookup &&
            !lookupOpen.current &&
            !link &&
            !(
              triggersRef.current.readerPopupClickLookup &&
              ["left", "double"].includes(triggersRef.current.readerPopupMouseTrigger)
            ),
        );
      };
      document.addEventListener("keydown", key);
      document.addEventListener("wheel", wheel, { passive: false });
      document.addEventListener("pointerdown", pointer);
      const contextMenu = (event: MouseEvent) => bookContextMenu.current(event, document);
      const touch = (event: TouchEvent) => touchRef.current(event);
      let removePlatformListeners: () => void;
      if (import.meta.env.TAURI_ENV_PLATFORM === "android") {
        // The end of a tap may cancel its click.
        for (const type of touchTypes)
          document.addEventListener(type, touch, { passive: type === "touchstart" });
        // A long press selects; the phone's toolbar follows the selection.
        const selection = () => selectionRef.current(document);
        document.addEventListener("selectionchange", selection);
        removePlatformListeners = () => {
          for (const type of touchTypes) document.removeEventListener(type, touch);
          document.removeEventListener("selectionchange", selection);
        };
      } else {
        document.addEventListener("click", noteClick);
        const unhover = noteHoverCursor(document);
        document.addEventListener("click", imageClick);
        document.addEventListener("contextmenu", contextMenu);
        removePlatformListeners = () => {
          document.removeEventListener("click", noteClick);
          unhover();
          document.removeEventListener("click", imageClick);
          document.removeEventListener("contextmenu", contextMenu);
        };
      }
      document.addEventListener("click", vnClick);
      const blur = () => clearEscape();
      document.defaultView?.addEventListener("blur", blur);
      // The book's tooltips, menus and browser keys are Komori's too.
      const unguard = guardDocument(document);
      autoscroll.current?.addDocument(document);
      const undrag = dragPages(document); // motion-test
      contentCleanups.current.set(document, () => {
        undrag(); // motion-test
        autoscroll.current?.removeDocument(document);
        document.defaultView?.removeEventListener("blur", blur);
        unguard();
        document.removeEventListener("keydown", key);
        document.removeEventListener("wheel", wheel);
        document.removeEventListener("pointerdown", pointer);
        removePlatformListeners();
        document.removeEventListener("click", vnClick);
      });
    },
    [closeLookup, clearEscape],
  );
  const own = readerBookFormatting;
  const {
    hostRef,
    status,
    pageTurns,
    turning,
    reflowing,
    turnPage,
    scrollBy,
    scrollWithin,
    chapterEdge,
    scrolledNatively,
    scrollTrack,
    contents,
    currentEntryId,
    navigationError,
    goToContentsEntry,
    captureBookmark,
    captureNote,
    goToBookmark,
    goToOffset,
    goToPosition,
    placeUnreadable,
    retryPlace,
    searchBook,
    goToSearchResult,
    searchMatchRect,
    locatorOffset,
    listImages,
    imageAt,
    imageBlurBoundary,
    loadImage,
    releaseImage,
    goToImage,
    progress,
    progressJumped,
    revealVnText,
    measureReadingHeight,
    measureReadingWidth,
    highlightPointerMatch,
    lookupAt,
    vnGroupAt,
    setNoteHighlights,
  } = useReaderRenderer(
    rendererFactory,
    onContentDocument,
    positionStore,
    readerFontSize,
    // The book's own formatting keeps its fonts, line height, weight, indentation, paragraph
    // spacing, letter and word spacing and alignment; size, margins, colors and the page stay.
    own ? undefined : readerLineHeight,
    own ? undefined : westernWeight,
    own ? undefined : readerParagraphIndent,
    readerPageMargin,
    readerWritingMode,
    readerViewMode === "paginated" ? undefined : readerViewMode,
    readerMaxHeight,
    readerTextOrientation,
    own ? undefined : readerParagraphMargin,
    readerHideFurigana,
    readerBlurImage,
    colors.text,
    colors.selection,
    colors.highlight,
    onSelectionChanged,
    triggers,
    own ? undefined : readerFontFamilyGroup1,
    own ? undefined : readerFontFamilyGroup2,
    readerBlurMode,
    !own && readerTextJustification,
    readerPrettyTextWrap,
    own ? undefined : readerLetterSpacing,
    own ? undefined : readerWordSpacing,
    readerMaxWidth,
    readerPageLayout,
    own
      ? undefined
      : {
          asian: asianFont,
          western: readerWesternFont,
          weights: { western: westernWeight, asian: asianWeight },
          ...(systemFaces.length ? { systemFaces } : {}),
          downloaded: downloadedFonts,
          ...(uploadedFonts.length ? { uploaded: uploadedFonts } : {}),
        },
    readerVnParagraphs,
    readerVnTextSpeed,
    readerFuriganaStyle,
    fontsKnown,
  );
  const glide = useBookGlide({ scrollBy, scrollWithin, chapterEdge }); // motion-test
  usePageDrag({ host: hostRef, turnPage, pageTurns }); // motion-test
  usePopupOrigin(lookups[0]); // motion-test
  highlightPointerMatchRef.current = highlightPointerMatch;
  const bookReady = status === "ready";
  useEffect(() => {
    if (bookReady && fontNotice) showFeedback(fontNotice);
  }, [bookReady, fontNotice, showFeedback]);

  // A saved place reads as its chapter, the last contents entry at or before it, and how far
  // into the book it lies; before the book is counted, or ahead of every entry, its section.
  const place = useCallback(
    (locator: ReaderLocator) => {
      const offset = locatorOffset(locator);
      let chapter: { label: string; at: number } | undefined;
      if (offset)
        for (const entry of flattenContents(contents)) {
          const at = entry.location?.current;
          if (at !== undefined && at <= offset.current && at >= (chapter?.at ?? 0))
            chapter = { label: entry.label, at };
        }
      return chapter && offset
        ? `${chapter.label} · ${i18n().percentLabel(Math.floor((offset.current / offset.total) * 100))}`
        : `${t("reader.section", { number: locator.spineIndex + 1 })} · ${i18n().percentLabel(Math.floor(locator.progress * 100))}`;
    },
    [contents, locatorOffset, t],
  );

  // Where reading was before a far jump from the contents, the images or the last bookmark,
  // offered back above the progress pill until dismissed.
  const [returnPoint, setReturnPoint] = useState<ReturnPoint | null>(null);
  const returnCandidate = useRef<(ReturnPoint & { settled: boolean }) | null>(null);
  const progressRef = useRef(progress);
  progressRef.current = progress;
  useEffect(() => {
    setReturnPoint(null);
    returnCandidate.current = null;
  }, [rendererFactory]);
  useEffect(() => {
    const candidate = returnCandidate.current;
    if (!candidate?.settled || turning) return;
    returnCandidate.current = null;
    if (progress && isFarJump(candidate.current, progress.current, progress.total))
      setReturnPoint({
        locator: candidate.locator,
        current: candidate.current,
        total: candidate.total,
      });
  }, [progress, turning]);
  /** Runs a jump, remembering the place it leaves; `jump` reports whether it started. */
  async function jumpRemembering(
    jump: (settled: (succeeded: boolean) => void) => boolean,
    settled: (succeeded: boolean) => void = () => {},
  ): Promise<boolean> {
    const from = progressRef.current;
    const place = from?.total ? await captureBookmark() : null;
    const candidate =
      place && from
        ? { locator: place.locator, current: from.current, total: from.total, settled: false }
        : null;
    returnCandidate.current = candidate;
    return jump((succeeded) => {
      if (candidate && returnCandidate.current === candidate) {
        if (succeeded) candidate.settled = true;
        else returnCandidate.current = null;
      }
      settled(succeeded);
    });
  }
  function goToLastBookmark() {
    if (status !== "ready" || turning || bookmarks.status !== "ready") return;
    const last = bookmarks.items.at(-1);
    if (!last) {
      showFeedback(i18n().t("reader.noBookmarkYet"));
      return;
    }
    stopWheelTurns();
    closeLookup();
    void jumpRemembering((settled) => goToBookmark(last.locator, settled));
  }

  vnStep.current =
    readerViewMode === "vn" && pageTurns.scrollAxis
      ? (advance) => {
          if (pageTurns.vnRevealing) {
            revealVnText();
            return true;
          }
          if (!advance || !turnPage("advance")) return false;
          retreatSidebar();
          return true;
        }
      : undefined;
  bookImageClick.current = (element) => {
    if (imageOpen.current || status !== "ready" || turning || reflowing) return;
    bookImageRequest.current?.abort();
    const controller = new AbortController();
    bookImageRequest.current = controller;
    stopWheelTurns();
    closeLookup();
    void imageAt(element, controller.signal).then(
      (selection) => {
        if (controller.signal.aborted) return;
        if (selection) {
          // Browse what the Images panel lists, unless the image is one it leaves out.
          const chosen = selection.items[selection.index];
          const listed = galleryImages(selection.items, readerMinorImages);
          const items = listed.includes(chosen) ? listed : selection.items;
          setImageViewer({
            factory: rendererFactory,
            session: { items, index: items.indexOf(chosen), signal: controller.signal },
          });
        } else showFeedback(i18n().t("reader.imageUnavailable"));
      },
      () => {
        if (!controller.signal.aborted) showFeedback(i18n().t("reader.imageFailed"));
      },
    );
  };
  bookContextMenu.current = (event, contentDocument) => {
    // The Menu key and Shift+F10 open it with no pointer: the button is not the right one.
    const keyboard = event.button !== 2;
    if (
      event.defaultPrevented ||
      (event.shiftKey && !keyboard) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      status !== "ready" ||
      imageOpen.current
    )
      return;
    const frame = contentDocument.defaultView?.frameElement?.getBoundingClientRect();
    const x = event.clientX + (frame?.left ?? 0);
    const y = event.clientY + (frame?.top ?? 0);
    const target = event.target as Element | null;
    let image = target?.closest?.("svg") ?? target?.closest?.("img");
    while (image?.parentElement?.closest("svg")) image = image.parentElement.closest("svg");
    const selection = contentDocument.getSelection();
    const text = selection?.toString() ?? "";
    const note = text.trim() ? null : noteAtPoint(contentDocument, event.clientX, event.clientY);
    if (text.trim()) {
      event.preventDefault();
      const lookup = selectionLookup(
        contentDocument,
        viewportRef.current ?? undefined,
        "menu",
        triggersRef.current.lookupLanguage,
      );
      const start = keyboard && selection ? selectionStart(selection) : null;
      setBookMenu(
        start
          ? {
              x: (start.left + start.right) / 2 + (frame?.left ?? 0),
              y: start.top + (frame?.top ?? 0),
              below: start.bottom + (frame?.top ?? 0),
              keyboard,
              kind: "text",
              text,
              lookup,
            }
          : { x, y, keyboard, kind: "text", text, lookup },
      );
    } else if (note) {
      event.preventDefault();
      setBookMenu({ x, y, keyboard, kind: "note", id: note });
    } else if (image && !image.hasAttribute("data-komori-image-action")) {
      event.preventDefault();
      setBookMenu({ x, y, keyboard, kind: "image", element: image });
    }
  };
  bookNoteMenu.current = (event, contentDocument, id) => {
    if (status !== "ready" || imageOpen.current) return;
    const frame = contentDocument.defaultView?.frameElement?.getBoundingClientRect();
    setBookMenu({
      x: event.clientX + (frame?.left ?? 0),
      y: event.clientY + (frame?.top ?? 0),
      kind: "note",
      id,
    });
  };
  // Another book or load closes the menus as it renders. A reset left to an effect could
  // still be pending when the next book's text menu opens, and close that menu.
  const [menuOwner, setMenuOwner] = useState({ rendererFactory, status });
  if (menuOwner.rendererFactory !== rendererFactory || menuOwner.status !== status) {
    setMenuOwner({ rendererFactory, status });
    setBookMenu(null);
    setWikipedia(null);
  }
  // A page turn closes the right-click toolbar.
  const [menuPage, setMenuPage] = useState(progress?.current);
  if (menuPage !== progress?.current) {
    setMenuPage(progress?.current);
    setBookMenu(null);
  }
  /** The image a book element shows, as the viewer would show it. */
  async function bookImage(element: Element) {
    const controller = new AbortController();
    const selection = await imageAt(element, controller.signal);
    const item = selection?.items[selection.index];
    if (!item) throw Error("Image unavailable");
    const resource = await loadImage(item.id, "viewer", controller.signal);
    try {
      return { blob: await imageBlob(resource), number: selection.index + 1 };
    } finally {
      releaseImage(resource.url);
    }
  }
  const bookTitle = identity.status === "book" ? (identity.book.title ?? "") : "";
  const bookMenuItems = (): ContextMenuItem[] => {
    if (!bookMenu) return [];
    if (bookMenu.kind === "text") {
      const { lookup } = bookMenu;
      return [
        ...(lookup && triggers.readerPopupEnabled
          ? [
              {
                label: t("textMenu.lookUp"),
                icon: <TranslateIcon aria-hidden="true" />,
                onSelect: () => onSelectionChanged(lookup),
              },
            ]
          : []),
        {
          // The Search panel's own name, Find in book: in some languages its tile's Search is
          // Look up's word.
          label: t("sidebar.find"),
          icon: <MagnifyingGlassIcon aria-hidden="true" />,
          onSelect: () => {
            setSearchRequest({ query: bookMenu.text.trim() });
            setSidebarHidden(false);
            setSidebarView("search");
            setSidebarShown(true);
          },
        },
        {
          label: t("textMenu.copy"),
          icon: <CopyIcon aria-hidden="true" />,
          onSelect: () => {
            copyText(bookMenu.text);
            showFeedback(i18n().t("textMenu.copied"));
          },
        },
        {
          label: t("textMenu.note"),
          icon: <NotePencilIcon aria-hidden="true" />,
          onSelect: () => void createSelectedNote(),
        },
        {
          label: t("textMenu.highlight"),
          icon: <HighlighterIcon aria-hidden="true" />,
          onSelect: () => void createSelectedNote("highlight"),
        },
        {
          label: t("textMenu.wikipedia"),
          icon: <WikipediaIcon aria-hidden="true" />,
          onSelect: () => setWikipedia({ x: bookMenu.x, y: bookMenu.y, text: bookMenu.text }),
        },
      ];
    }
    if (bookMenu.kind === "note") {
      const { id } = bookMenu;
      return [
        {
          label: t("noteMenu.open"),
          icon: <NotePencilIcon aria-hidden="true" />,
          onSelect: () => {
            setSidebarHidden(false);
            setSidebarView("notes");
            setSidebarShown(true);
            setFocusNote({ id });
          },
        },
        {
          label: t("noteMenu.delete"),
          icon: <TrashIcon aria-hidden="true" />,
          onSelect: () => {
            notes.clearError();
            setDeletingNote(id);
          },
        },
      ];
    }
    const { element } = bookMenu;
    return [
      {
        label: t("imageActions.copy"),
        icon: <CopyIcon aria-hidden="true" />,
        onSelect: () =>
          void bookImage(element)
            .then(({ blob }) => copyBookImage(blob))
            .then(
              () => showFeedback(i18n().t("imageActions.copied")),
              () => showFeedback(i18n().t("imageActions.copyFailed")),
            ),
      },
      {
        label: t("imageActions.save"),
        icon: <DownloadSimpleIcon aria-hidden="true" />,
        onSelect: () =>
          void bookImage(element)
            .then(({ blob, number }) => saveBookImage(blob, `${bookTitle} ${number}`.trim()))
            .then(
              (saved) => {
                if (saved === "saved") showFeedback(i18n().t("imageActions.saved"));
                else if (saved === "failed") showFeedback(i18n().t("imageActions.saveFailed"));
              },
              () => showFeedback(i18n().t("imageActions.saveFailed")),
            ),
      },
    ];
  };
  useEffect(() => () => bookImageRequest.current?.abort(), [rendererFactory]);
  useEffect(() => {
    if (status === "ready") setNoteHighlights(notes.items);
  }, [status, notes.items, setNoteHighlights]);
  // Reading keys pressed while focus stays on a control of a sidebar that hid as the
  // pointer left it read on in the book instead, as arrows and Space do there.
  useEffect(() => {
    const redirect = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.(".reader-sidebar--hidden")) return;
      if (event.key !== " " && !event.key.startsWith("Arrow")) return;
      const viewport = viewportRef.current;
      if (!viewport) return;
      event.preventDefault();
      event.stopPropagation();
      viewport.focus({ preventScroll: true });
      viewport.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: event.key,
          code: event.code,
          repeat: event.repeat,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    };
    document.addEventListener("keydown", redirect, true);
    return () => document.removeEventListener("keydown", redirect, true);
  }, []);
  const saveSession = useMemo(
    () =>
      positionStore?.saveSession
        ? (session: ReadingSession) => positionStore.saveSession!(session)
        : undefined,
    [positionStore],
  );
  // A book opened from a folder, outside the Library, keeps nothing: no last book, reading
  // sessions, statistics, or Library cover on cards.
  const outsideLibrary = identity.status === "book" && identity.opened === true;
  const recording = useMemo(
    () => ({
      enabled: appearance.statisticsEnabled && !outsideLibrary,
      start: appearance.statisticsSessionStart,
      jumpLimit: appearance.statisticsJumpLimit,
      idleMinutes: appearance.statisticsIdleMinutes,
    }),
    [
      appearance.statisticsEnabled,
      appearance.statisticsSessionStart,
      appearance.statisticsJumpLimit,
      appearance.statisticsIdleMinutes,
      outsideLibrary,
    ],
  );
  const readyId = status === "ready" && identity.status === "book" ? identity.book.id : null;
  const openedId = outsideLibrary ? null : readyId;
  useEffect(() => {
    if (openedId) void rememberLastBook(openedId);
  }, [openedId]);

  const hint = useReaderHint(status === "ready", lookup !== null);
  const canLookUp =
    triggers.readerPopupEnabled &&
    definitionSources !== false &&
    (MobileReader ? appearance.readerTapLookup : triggers.readerPopupShiftLookup);
  const hintLines: MessageKey[] = [
    ...(canLookUp
      ? [MobileReader ? ("reader.hintTap" as const) : ("reader.hintShift" as const)]
      : []),
    ...(MobileReader
      ? (["reader.hintMenuTap"] as const)
      : sidebarPinned
        ? []
        : (["reader.hintMenuEdge"] as const)),
  ];

  const session = useReadingSession(
    rendererFactory,
    status === "ready",
    progress,
    progressJumped,
    saveSession,
    recording,
  );
  sessionToggle.current = session.toggle;
  const speed = useReadingSpeed(
    status === "ready" &&
      !reflowing &&
      appearance.readerShowReadingSpeed &&
      appearance.statisticsEnabled,
    session.readingSpeed,
  );
  useDiscordPresence(
    readyId ? { id: readyId, title: bookTitle } : null,
    status === "ready" ? progress : null,
    session.readingSpeed,
  );
  useEffect(() => {
    if (
      !triggers.readerPopupEnabled ||
      (lookup &&
        (!triggerEnabled(triggers, lookup.trigger) || !lookupTextAllowed(triggers, lookup.query)))
    )
      closeLookup();
  }, [triggers, lookup, closeLookup]);
  const monitor = useReaderMonitor();
  // A max height or width larger than the reading area changes nothing on the page, so the
  // first step down from one goes to just below what the page shows: the area's height, or the
  // width each page's text takes. A typed value applies as typed, and a later change replaces
  // a step down still measuring.
  const maxSteps = useRef({
    width: { stepping: false, changes: 0 },
    height: { stepping: false, changes: 0 },
  });
  const changeMax = (dimension: "width" | "height", next: number, source: StepperSource) => {
    const [current, set, measure, step] =
      dimension === "width"
        ? [readerMaxWidth, setReaderMaxWidth, measureReadingWidth, maxWidthRange.step]
        : [readerMaxHeight, setReaderMaxHeight, measureReadingHeight, maxHeightRange.step];
    const state = maxSteps.current[dimension];
    const steppingDown = source === "button" && next < current;
    if (steppingDown && state.stepping) return;
    const change = ++state.changes;
    if (!steppingDown) {
      set(next);
      return;
    }
    state.stepping = true;
    void measure()
      .then((shown) => {
        if (change !== state.changes) return;
        const below = shown === null ? next : (Math.ceil(shown / step) - 1) * step;
        set(Math.min(next, below));
      })
      .finally(() => {
        state.stepping = false;
      });
  };
  const changeMaxHeight = (next: number, source: StepperSource) =>
    changeMax("height", next, source);
  const changeMaxWidth = (next: number, source: StepperSource) => changeMax("width", next, source);
  // A floating sidebar gets out of the way once the reader is reading, unless the pointer
  // or keyboard focus is still in it.
  const retreatSidebar = () => {
    if (sidebarPinned || pointerOverSidebar.current) return;
    if (document.getElementById("reader-sidebar")?.contains(document.activeElement)) return;
    setSidebarShown(false);
  };
  const openSearch = () => {
    setSidebarView("search");
    setSidebarShown(true);
    requestAnimationFrame(() =>
      document.querySelector<HTMLInputElement>(".reader-search-box input")?.focus(),
    );
  };

  /** A note from the selected passage, or a highlight: the passage marked without a note. */
  const sidebarVisible = !sidebarHidden && (sidebarPinned || sidebarShown);
  /** Show a sidebar panel, or the reader controls again when it already shows. */
  function toggleSidebarView(view: Exclude<ReaderSidebarView, "main">) {
    if (sidebarVisible && sidebarView === view) {
      setSidebarView("main");
      return;
    }
    setSidebarHidden(false);
    setSidebarView(view);
    setSidebarShown(true);
  }

  /** Note or highlight the selected text; from N, no selection opens or closes the notes. */
  async function createSelectedNote(kind: "note" | "highlight" = "note", fromKey = false) {
    if (capturingNote.current || notes.busy || turning) {
      showFeedback(i18n().t("reader.waitAction"));
      return;
    }
    if (status !== "ready") {
      showFeedback(i18n().t("reader.noteNeedsBook"));
      return;
    }
    // Notes that cannot take one yet show why, and N still opens or closes them.
    if (notes.status !== "ready") {
      if (fromKey) {
        toggleSidebarView("notes");
        return;
      }
      setSidebarHidden(false);
      setSidebarShown(true);
      setSidebarView("notes");
      return;
    }
    capturingNote.current = true;
    const store = noteStore;
    const context = noteContext;
    try {
      const place = await captureNote();
      if (context !== noteContextRef.current || !context.active) return;
      if (!place) {
        if (fromKey) toggleSidebarView("notes");
        else showFeedback(i18n().t("reader.noteSelection"));
        return;
      }
      closeLookup();
      if (kind === "note") {
        notes.clearError();
        setNoteDraft({ store, place });
      } else if (await notes.create(place, "")) showFeedback(i18n().t("notes.highlighted"));
    } finally {
      capturingNote.current = false;
    }
  }

  useEffect(() => {
    const clear = () => clearEscape();
    const otherKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !matchesModifiers(event, "none")) clearEscape();
    };
    window.addEventListener("blur", clear);
    document.addEventListener("pointerdown", clear, true);
    document.addEventListener("wheel", clear, { capture: true, passive: true });
    document.addEventListener("keydown", otherKey, true);
    document.addEventListener("focusin", clear);
    return () => {
      window.removeEventListener("blur", clear);
      document.removeEventListener("pointerdown", clear, true);
      document.removeEventListener("wheel", clear, true);
      document.removeEventListener("keydown", otherKey, true);
      document.removeEventListener("focusin", clear);
      clearTimeout(escapeTimer.current);
      clearTimeout(feedbackTimer.current);
    };
  }, [clearEscape]);
  useEffect(() => {
    clearEscape();
    setNoteDraft(null);
    setNoteEditing(null);
    setFeedback("");
  }, [rendererFactory, noteStore, clearEscape]);

  inputRef.current = {
    key: (event, content) => {
      if (event.key !== "Escape" || !matchesModifiers(event, "none")) clearEscape();
      // Escape from the sidebar closes the viewer docked beside it.
      if (
        dockedViewer &&
        event.key === "Escape" &&
        matchesModifiers(event, "none") &&
        !(event.target as Element | null)?.closest?.("dialog")
      ) {
        event.preventDefault();
        clearEscape();
        setImageViewer(null);
        return;
      }
      if (
        imageOpen.current ||
        document.querySelector("dialog[open]") ||
        (event.target as Element | null)?.closest?.("dialog")
      ) {
        clearEscape();
        return;
      }
      if (popupShortcut(event)) return;
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape" && matchesModifiers(event, "none")) {
        if (event.repeat) return;
        if (lookupOpen.current) {
          clearEscape();
          if (triggersRef.current.readerPopupCloseBehavior !== "escape-outside") return;
          event.preventDefault();
          if (lookups.length > 1) closeDeepestLookup();
          else closeLookup();
          return;
        }
        if (!sidebarPinned && sidebarShown && !sidebarHidden) {
          event.preventDefault();
          clearEscape();
          setSidebarShown(false);
          viewportRef.current?.focus({ preventScroll: true });
          return;
        }
        if (!commandTarget(event.target, true)) return;
        event.preventDefault();
        if (Date.now() < escapeDeadline.current) {
          clearEscape();
          navigate(libraryCache.lastPage(), { state: libraryReturn });
        } else {
          escapeDeadline.current = Date.now() + escapeReturnWindow;
          setEscapeWarning(true);
          clearTimeout(escapeTimer.current);
          escapeTimer.current = setTimeout(clearEscape, escapeReturnWindow);
        }
        return;
      }
      const command = shortcutCommand(event, "Reader");
      if (command && commandTarget(event.target, true)) {
        switch (command) {
          case "session":
            sessionToggle.current();
            break;
          case "find":
            setSidebarHidden(false);
            openSearch();
            break;
          case "bookmarks":
          case "images":
          case "appearance":
            toggleSidebarView(command);
            break;
          case "sidebar":
            // The contents from any panel; on the contents, hides and shows the sidebar.
            if (sidebarVisible && sidebarView !== "main") setSidebarView("main");
            else {
              if (!sidebarVisible) setSidebarView("main");
              setSidebarHidden(sidebarVisible);
              setSidebarShown(true);
            }
            break;
          case "bookmark":
            if (status !== "ready" || turning || bookmarks.status !== "ready" || bookmarks.busy)
              return;
            void bookmarks.create(captureBookmark, "", showFeedback);
            break;
          case "note":
            void createSelectedNote("note", true);
            break;
          case "last-bookmark":
            goToLastBookmark();
            break;
        }
        event.preventDefault();
        return;
      }
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      // Shift only goes back a page with Space.
      if (event.shiftKey && event.key !== " ") return;
      const target = event.target;
      const bodyFocus = !content && focusRestsOnBook(target);
      // Space shows all of a VN group's text at once, or reads on once all of it shows.
      if (event.key === " " && !event.shiftKey && vnStep.current) {
        if (!bodyFocus && !revealsVnText(target)) return;
        event.preventDefault();
        vnStep.current(!event.repeat);
        return;
      }
      // Home goes to the start of the current chapter and End to the start of the next.
      if (event.key === "Home" || event.key === "End") {
        if (event.repeat || (!bodyFocus && !acceptsReaderInput(target, content))) return;
        if (status !== "ready" || turning) return;
        const order = flattenContents(contents).filter((entry) => entry.navigable);
        const current = order.findIndex((entry) => entry.id === currentEntryId);
        const entry = event.key === "Home" ? order[current] : order[current + 1];
        if (!entry) return;
        event.preventDefault();
        stopWheelTurns();
        closeLookup();
        void jumpRemembering((settled) => goToContentsEntry(entry.id, settled));
        retreatSidebar();
        return;
      }
      const forwardArrow = pageTurns.forwardArrow ?? "ArrowRight";
      const scrollAxis = pageTurns.scrollAxis;
      // A continuous book scrolls while an arrow is held; a page turns once per press.
      if (!scrollAxis && event.repeat) return;
      // A page key turns a whole page in every view, as the footer's page turns do.
      const page = pageKey(event.key, event.shiftKey);
      if (page) {
        if (!bodyFocus && !acceptsReaderInput(target, content)) return;
        stopWheelTurns();
        if (!turnPage(page)) return;
        event.preventDefault();
        retreatSidebar();
        return;
      }
      const direction = arrowTurn(event.key, forwardArrow);
      if (!direction) return;
      if (!bodyFocus && !acceptsReaderInput(target, content)) return;
      if (scrollAxis) {
        const viewport = viewportRef.current;
        const extent =
          (scrollAxis === "horizontal" ? viewport?.clientWidth : viewport?.clientHeight) ?? 0;
        const distance = arrowScrollDistance(extent);
        if (!glide.scrollBy(direction === "advance" ? distance : -distance)) return; // motion-test
        closeLookup();
      } else {
        stopWheelTurns();
        if (!turnPage(direction)) return;
      }
      event.preventDefault();
      retreatSidebar();
    },
    wheel: (event, content) => {
      clearEscape();
      // A scroll or wheel page turn closes the right-click toolbar, as a press elsewhere does.
      setBookMenu(null);
      if (imageOpen.current || document.querySelector("dialog[open]")) return;
      if (popupShortcut(event)) return;
      if (event.defaultPrevented || event.ctrlKey) return;
      if (!acceptsReaderInput(event.target, content)) return;
      // The browser scrolls a sideways or Shift wheel itself, which reads on across the
      // lines of a vertical book.
      if (
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ) {
        if (pageTurns.scrollAxis) scrolledNatively();
        return;
      }
      const steps = wheelSteps(event.deltaY, event.deltaMode);
      // A continuous book scrolls the chosen distance for each wheel step, and finer
      // movement in proportion, down reading on in either axis.
      if (pageTurns.scrollAxis) {
        const distance = (wholeWheelSteps(steps) ?? steps) * readerWheelStep;
        // A chapter shown alone turns to its neighbour only after the saved number of wheel
        // steps at its edge, as paginated pages do.
        if (readerViewMode === "semi-continuous") {
          const scrolled = crossingChapter.current ? "edge" : glide.scrollWithin(distance); // motion-test
          if (scrolled === "unavailable") return;
          event.preventDefault();
          if (scrolled === "scrolled") {
            wheelQueue.current.reset();
            closeLookup();
            retreatSidebar();
            return;
          }
          if (crossingChapter.current) return;
          wheelQueue.current.add(steps, true, turning || wheelTurning.current);
          const direction = wheelQueue.current.take(true);
          if (!direction) return;
          crossingChapter.current = true;
          const epoch = wheelEpoch.current;
          const started = turnPage(direction > 0 ? "advance" : "retreat", () => {
            if (epoch === wheelEpoch.current) crossingChapter.current = false;
          });
          if (!started) {
            crossingChapter.current = false;
            wheelQueue.current.reset();
            return;
          }
          closeLookup();
          retreatSidebar();
          return;
        }
        if (!glide.scrollBy(distance)) return; // motion-test
        closeLookup();
        event.preventDefault();
        retreatSidebar();
        return;
      }
      if (status !== "ready" || reflowing) return;
      event.preventDefault();
      if (crossingChapter.current) return;
      wheelQueue.current.add(
        steps,
        steps > 0 ? !!pageTurns.advanceChapter : !!pageTurns.retreatChapter,
        turning || wheelTurning.current,
      );
      if (inputRef.current.turnQueued()) retreatSidebar();
    },
    /** Turn the next queued wheel page, unless a wheel turn is still in progress. */
    turnQueued: () => {
      if (imageOpen.current) return false;
      const queued = wheelQueue.current.pendingDirection;
      if (!queued) return false;
      if (wheelTurning.current) return true;
      const boundary = queued > 0 ? !!pageTurns.advanceChapter : !!pageTurns.retreatChapter;
      const direction = wheelQueue.current.take(boundary);
      if (!direction) return false;
      wheelTurning.current = true;
      crossingChapter.current = boundary;
      const epoch = wheelEpoch.current;
      const started = turnPage(direction > 0 ? "advance" : "retreat", () => {
        if (epoch !== wheelEpoch.current) return;
        wheelTurning.current = false;
        crossingChapter.current = false;
      });
      if (!started) {
        wheelTurning.current = false;
        crossingChapter.current = false;
        wheelQueue.current.reset();
        return false;
      }
      return true;
    },
  };

  useEffect(() => {
    const key = (event: KeyboardEvent) => inputRef.current.key(event, false);
    const wheel = (event: WheelEvent) => inputRef.current.wheel(event, false);
    document.addEventListener("keydown", key);
    document.addEventListener("wheel", wheel, { passive: false });
    const cleanups = contentCleanups.current;
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("wheel", wheel);
      for (const cleanup of cleanups.values()) cleanup();
      cleanups.clear();
      stopWheelTurns();
      wheelEpoch.current++;
      wheelTurning.current = false;
      crossingChapter.current = false;
    };
  }, [rendererFactory]);

  useEffect(() => {
    wheelQueue.current = new WheelNavigationQueue(appearance.readerChapterWheelThreshold);
    autoscroll.current?.stop();
  }, [
    appearance.readerChapterWheelThreshold,
    readerViewMode,
    readerWritingMode,
    readerPageLayout,
    reflowing,
  ]);

  // Current callbacks keep the controller independent of React renders and EPUB iframe lifetimes.
  const autoInput = useRef({ pageTurns, scrollBy, ready: false, move: (_distance: number) => {} });
  autoInput.current = {
    pageTurns,
    scrollBy,
    ready: status === "ready" && !reflowing && !imageOpen.current,
    move: (distance) => {
      if (pageTurns.scrollAxis) {
        if (turning) return;
        if (!scrollBy(distance)) autoscroll.current?.stop();
      } else if (!crossingChapter.current) {
        wheelQueue.current.add(
          distance / 100,
          distance > 0 ? !!pageTurns.advanceChapter : !!pageTurns.retreatChapter,
          turning || wheelTurning.current,
        );
        inputRef.current.turnQueued();
      }
    },
  };
  useEffect(() => {
    if (!appearance.middleClickAutoscroll || status !== "ready") return;
    const controller = new AutoscrollController(
      document,
      (event, doc) => {
        if (
          !autoInput.current.ready ||
          document.querySelector("dialog[open], .reader-lookup") ||
          !acceptsReaderInput(event.target, doc !== document)
        )
          return null;
        stopWheelTurns();
        const horizontal = autoInput.current.pageTurns.scrollAxis === "horizontal";
        return {
          axes: horizontal ? "horizontal" : "vertical",
          move: (x, y) => {
            if (!autoInput.current.ready) {
              controller.stop();
              return;
            }
            const direction = autoInput.current.pageTurns.forwardArrow === "ArrowLeft" ? -1 : 1;
            autoInput.current.move(horizontal ? x * direction : y);
          },
        };
      },
      () => wheelQueue.current.reset(),
    );
    autoscroll.current = controller;
    controller.addDocument(document);
    for (const doc of contentCleanups.current.keys()) controller.addDocument(doc);
    return () => {
      controller.dispose();
      autoscroll.current = null;
    };
  }, [
    appearance.middleClickAutoscroll,
    status,
    rendererFactory,
    readerViewMode,
    readerWritingMode,
  ]);

  // Once a turn finishes, the next wheel step waiting for it turns.
  useEffect(() => {
    if (!turning) inputRef.current.turnQueued();
  }, [turning]);

  // A page turn, contents jump, or reflow moves the text the lookup popup is beside, and
  // another book has none of it.
  useEffect(() => {
    if (turning) closeLookup();
  }, [turning, closeLookup]);
  useEffect(() => closeLookup, [rendererFactory, closeLookup]);
  useEffect(() => {
    setImageViewer(null);
  }, [rendererFactory]);
  // A docked viewer belongs to the sidebar's images and closes when they do.
  useEffect(() => {
    if (sidebarView !== "images" || sidebarHidden)
      setImageViewer((current) => (current?.docked ? null : current));
  }, [sidebarView, sidebarHidden]);
  useEffect(() => {
    if (!imageViewer) return;
    const close = () => setImageViewer(null);
    imageViewer.session.signal.addEventListener("abort", close, { once: true });
    return () => imageViewer.session.signal.removeEventListener("abort", close);
  }, [imageViewer]);

  // A click anywhere outside the lookup popup closes it.
  useEffect(() => {
    if (!lookup) return;
    const outside = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.("dialog")) return;
      if (
        triggersRef.current.readerPopupCloseBehavior !== "persistent" &&
        !insidePopup(event.target)
      ) {
        lookupPressClosedAt.current = performance.now();
        closeLookup();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [lookup, closeLookup]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const media = window.matchMedia(narrowQuery);
    const follow = () => setRoomBesideBook(!media.matches);
    follow();
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, []);

  useEffect(() => {
    if (!window.matchMedia) return;
    const media = window.matchMedia("(max-width: 820px)");
    const closeOnCompact = (event: MediaQueryListEvent) => {
      if (event.matches) setSidebarShown(false);
    };
    media.addEventListener("change", closeOnCompact);
    return () => media.removeEventListener("change", closeOnCompact);
  }, []);

  // The lookup popups, deepest last.
  const lookupPopups = lookups.map((shown, depth) => (
    <ReaderLookupPopup
      key={shown.id}
      onMatch={shown.onMatch}
      onSearchTerm={(term) =>
        navigate(
          `/dictionary?q=${encodeURIComponent(term)}` +
            (lookupLanguage === appearance.lookupLanguage ? "" : `&language=${lookupLanguage}`),
        )
      }
      onChildLookup={
        depth < readerPopupChildLevels ? (request) => openChildLookup(depth, request) : undefined
      }
      childId={lookups[depth + 1]?.id}
      // A press in a parent popup closes the child popups above it.
      onPointerDown={() =>
        setLookups((current) =>
          current.length > depth + 1 ? current.slice(0, depth + 1) : current,
        )
      }
      placement={shown.placement}
      definitionSources={definitionSources}
      bookWithoutDictionary={bookWithoutDictionary}
      language={lookupLanguage}
      query={shown.query}
      part={shown.part}
      readerContext={{
        sentence: lookup?.sentence,
        bookTitle: identity.status === "book" ? (identity.book.title ?? "") : "",
        bookId: identity.status === "book" && !outsideLibrary ? identity.book.id : undefined,
      }}
      ref={depth === 0 ? popupRef : undefined}
    />
  ));

  // The tools the sidebar shows, which the phone shows in sheets.
  const imagesPanel: ReaderImagesPanelProps = {
    ready: status === "ready",
    session: rendererFactory,
    listImages,
    loadImage,
    releaseImage,
    onOpen: (items, index, signal) => {
      bookImageRequest.current?.abort();
      stopWheelTurns();
      closeLookup();
      // Beside the sidebar when there is room, where another image shows in it at once.
      setImageViewer((current) =>
        current?.docked &&
        current.factory === rendererFactory &&
        current.session.items === items &&
        !current.session.signal.aborted
          ? { ...current, pick: { index } }
          : {
              factory: rendererFactory,
              session: { items, index, signal },
              docked: roomBesideBook,
            },
      );
    },
    current:
      dockedViewer && imageViewer?.shown !== undefined
        ? imageViewer.session.items[imageViewer.shown]?.id
        : undefined,
    showMinor: readerMinorImages,
    onShowMinorChange: setReaderMinorImages,
  };
  const searchPanel: ReaderSearchPanelProps = {
    searchFor: searchRequest,
    // Run once: the panel opened again later starts afresh, as on the phone.
    onSearchForRun: () => setSearchRequest(undefined),
    language: bookLanguage,
    ready: status === "ready",
    navigationBusy: turning,
    session: rendererFactory,
    onSearch: searchBook,
    onExit: () => {
      clearEscape();
      viewportRef.current?.focus({ preventScroll: true });
    },
    onJump: (id, signal, settled) => {
      stopWheelTurns();
      closeLookup();
      const origin = document.activeElement;
      void jumpRemembering(
        (done) => goToSearchResult(id, signal, done),
        (success) => {
          settled(success);
          if (!success || signal.aborted) return;
          // A floating sidebar over the marked match steps aside, keeping its results.
          const match = searchMatchRect();
          const sidebar = document.getElementById("reader-sidebar")?.getBoundingClientRect();
          if (
            !sidebarPinned &&
            (compactLayout() ||
              (match &&
                sidebar &&
                match.left < sidebar.right &&
                match.right > sidebar.left &&
                match.top < sidebar.bottom &&
                match.bottom > sidebar.top))
          ) {
            pointerOverSidebar.current = false;
            setSidebarShown(false);
          }
          const focused = document.activeElement;
          if (focused !== origin && focused !== document.body) return;
          viewportRef.current?.focus({ preventScroll: true });
        },
      ).then((started) => {
        if (!started && !signal.aborted) settled(false);
      });
      return true;
    },
  };
  const bookmarksPanel: ReaderBookmarksPanelProps = {
    bookmarks,
    canCreate: status === "ready",
    navigationBusy: turning,
    onCreate: (label) => bookmarks.create(captureBookmark, label),
    place,
    onJump: (bookmark, settled) => {
      stopWheelTurns();
      const origin = document.activeElement;
      return goToBookmark(bookmark.locator, (success) => {
        settled(success);
        const focused = document.activeElement;
        if (!success || (focused !== origin && focused !== document.body)) return;
        if (compactLayout() && !sidebarPinned) setSidebarShown(false);
        viewportRef.current?.focus({ preventScroll: true });
      });
    },
  };
  const notesPanel: ReaderNotesPanelProps = {
    notes,
    ready: status === "ready",
    navigationBusy: turning,
    focus: focusNote,
    place,
    onJump: (note, settled) => {
      stopWheelTurns();
      closeLookup();
      const origin = document.activeElement;
      return goToBookmark(note.locator, (success) => {
        settled(success);
        const focused = document.activeElement;
        if (!success || (focused !== origin && focused !== document.body)) return;
        if (compactLayout() && !sidebarPinned) setSidebarShown(false);
        viewportRef.current?.focus({ preventScroll: true });
      });
    },
  };

  // The Appearance panel, in the sidebar on the PC and in the Reader's sheet on the phone.
  const appearancePanel: ReaderAppearancePanelProps = {
    footer: appearance,
    onFooterChange: appearance.setReaderFooter,
    fontSize: readerFontSize,
    onFontSizeChange: setReaderFontSize,
    lineHeight: readerLineHeight,
    onLineHeightChange: setReaderLineHeight,
    letterSpacing: readerLetterSpacing,
    onLetterSpacingChange: setReaderLetterSpacing,
    wordSpacing: readerWordSpacing,
    onWordSpacingChange: setReaderWordSpacing,
    paragraphIndent: readerParagraphIndent,
    onParagraphIndentChange: setReaderParagraphIndent,
    paragraphMargin: readerParagraphMargin,
    onParagraphMarginChange: setReaderParagraphMargin,
    pageMargin: readerPageMargin,
    onPageMarginChange: setReaderPageMargin,
    maxWidth: readerMaxWidth,
    onMaxWidthChange: changeMaxWidth,
    monitor,
    pageLayout: readerPageLayout,
    onPageLayoutChange: setReaderPageLayout,
    maxHeight: readerMaxHeight,
    onMaxHeightChange: changeMaxHeight,
    writingMode: readerWritingMode,
    onWritingModeChange: setReaderWritingMode,
    textOrientation: readerTextOrientation,
    onTextOrientationChange: setReaderTextOrientation,
    textJustification: readerTextJustification,
    onTextJustificationChange: setReaderTextJustification,
    prettyTextWrap: readerPrettyTextWrap,
    onPrettyTextWrapChange: setReaderPrettyTextWrap,
    bookFormatting: readerBookFormatting,
    onBookFormattingChange: setReaderBookFormatting,
    hideFurigana: readerHideFurigana,
    onHideFuriganaChange: setReaderHideFurigana,
    furiganaStyle: readerFuriganaStyle,
    onFuriganaStyleChange: setReaderFuriganaStyle,
    blurImage: readerBlurImage,
    onBlurImageChange: setReaderBlurImage,
    blurMode: readerBlurMode,
    onBlurModeChange: setReaderBlurMode,
    imageBlurBoundary: status === "ready" ? imageBlurBoundary : undefined,
    vnNotice: pageTurns.vnNotice,
    asianFont,
    onAsianFontChange: (font: ReaderFontChoice) =>
      fontLanguage
        ? appearance.setReaderAsianFontForLanguage(fontLanguage, font)
        : appearance.setReaderAsianFont(font),
    viewMode: readerViewMode,
    onViewModeChange: setReaderViewMode,
    wheelStep: readerWheelStep,
    onWheelStepChange: setReaderWheelStep,
    theme: readerTheme,
    customThemes: readerCustomThemes,
    onThemeChange: setReaderTheme,
    onCreateCustomTheme: createReaderCustomTheme,
    onCustomThemeChange: updateReaderCustomTheme,
    onDeleteCustomTheme: deleteReaderCustomTheme,
    // A book opened from a folder keeps no choices of its own.
    lookupLanguage:
      openBook && !outsideLibrary && appearance.readerPopupEnabled ? lookupLanguage : undefined,
    onLookupLanguageChange: chooseLookupLanguage,
  };
  return (
    <ThemeScope.Provider value={sidebarStyle}>
      <div
        ref={shellRef}
        className={
          MobileReader
            ? "reader-shell reader-shell--mobile"
            : `reader-shell reader-shell--${sidebarPinned && !sidebarHidden ? "pinned" : "floating"}`
        }
        style={{ "--reader-page": colors.background } as CSSProperties}
      >
        <ReaderBackgroundSurface />
        <a className="skip-link" href="#reader-main">
          {t("reader.skip")}
        </a>
        <h1 className="visually-hidden">{t("reader.title")}</h1>
        {/* The window has no system frame: the top edge drags it. */}
        {!MobileReader && (
          <div aria-hidden="true" className="reader-drag-strip" data-tauri-drag-region />
        )}
        {!MobileReader && (!sidebarPinned || sidebarHidden) && (
          // A hover strip along the window's left edge brings the sidebar back;
          // a tap does too. Keyboard focus reaches the sidebar itself.
          <div
            className="reader-sidebar-hotspot"
            aria-hidden="true"
            onPointerEnter={() => {
              setSidebarHidden(false);
              setSidebarShown(true);
            }}
            onClick={() => {
              setSidebarHidden(false);
              setSidebarShown(true);
            }}
          />
        )}
        {/* Before the book, so Shift+Tab from the book reaches the contents. */}
        {!MobileReader && (
          <ReaderSidebar
            style={sidebarStyle}
            identity={identity}
            pinned={sidebarPinned}
            shown={!sidebarHidden && (sidebarPinned || sidebarShown || dockedViewer)}
            status={status}
            progress={status === "ready" ? progress : null}
            contents={contents}
            currentEntryId={currentEntryId}
            navigationBusy={turning}
            navigationError={navigationError}
            onSelectEntry={(id) => {
              stopWheelTurns();
              const origin = document.activeElement;
              void jumpRemembering(
                (settled) => goToContentsEntry(id, settled),
                (succeeded) => {
                  // Hand page-turn keys to the book after a jump, unless the reader has
                  // already moved focus elsewhere. A failed jump leaves focus on the entry.
                  const focused = document.activeElement;
                  if (!succeeded || (focused !== origin && focused !== document.body)) return;
                  if (compactLayout() && !sidebarPinned) setSidebarShown(false);
                  viewportRef.current?.focus({ preventScroll: true });
                },
              );
            }}
            view={sidebarView}
            // A second press returns to the reader controls.
            onToggleAppearance={() =>
              setSidebarView((current) => (current === "appearance" ? "main" : "appearance"))
            }
            onCloseAppearance={() => {
              const previous = sidebarView;
              setSidebarView("main");
              if (previous === "bookmarks")
                requestAnimationFrame(() => bookmarksRef.current?.focus());
              else if (previous === "search")
                requestAnimationFrame(() => searchRef.current?.focus());
              else if (previous === "images")
                requestAnimationFrame(() => imagesRef.current?.focus());
              else if (previous === "notes") requestAnimationFrame(() => notesRef.current?.focus());
              else appearanceRef.current?.focus();
            }}
            appearanceRef={appearanceRef}
            searchRef={searchRef}
            onOpenSearch={openSearch}
            imagesRef={imagesRef}
            onOpenImages={() => setSidebarView("images")}
            images={imagesPanel}
            search={searchPanel}
            bookmarksRef={bookmarksRef}
            onOpenBookmarks={() => setSidebarView("bookmarks")}
            bookmarks={bookmarksPanel}
            notesRef={notesRef}
            onOpenNotes={() => setSidebarView("notes")}
            notes={notesPanel}
            onTogglePin={
              roomBesideBook
                ? () => {
                    setReaderSidebarPinned(!sidebarPinned);
                    setSidebarShown(true);
                  }
                : undefined
            }
            onPointerEnter={() => {
              pointerOverSidebar.current = true;
              setSidebarShown(true);
            }}
            onPointerLeave={() => {
              pointerOverSidebar.current = false;
              if (!sidebarPinned) setSidebarShown(false);
            }}
            onFocus={() => {
              setSidebarHidden(false);
              setSidebarShown(true);
            }}
            onBlur={(event: FocusEvent<HTMLElement>) => {
              // Focus moving on to the book, such as after a contents jump, hides it.
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              if (event.relatedTarget && !pointerOverSidebar.current && !sidebarPinned)
                setSidebarShown(false);
            }}
            appearance={appearancePanel}
          />
        )}
        <div
          className="reader-reading-area"
          ref={readingAreaRef}
          // The Reader theme colors the book surface, as it does the sidebar.
          style={
            {
              "--reader-page": colors.background,
              "--reader-ink": colors.text,
              "--reader-footer-text": colors.footerText,
            } as CSSProperties
          }
        >
          {/* In the space kept free above the book's pages, in the Reader theme's colors;
            a docked image viewer covers the book and shows its own. */}
          {!MobileReader && !dockedViewer && <WindowControls className="reader-window-controls" />}
          <ReaderViewport
            hostRef={hostRef}
            viewportRef={viewportRef}
            identity={identity}
            status={status}
          />
          {!MobileReader && status === "ready" && pageTurns.scrollAxis && (
            <ReaderScrollbar track={scrollTrack} refresh={pageTurns} />
          )}
          {MobileReader && (
            <Suspense fallback={null}>
              <MobileReader
                identity={identity}
                appearance={appearancePanel}
                ready={status === "ready" && !reflowing}
                turning={turning}
                progress={status === "ready" ? progress : null}
                pageTurns={pageTurns}
                contents={contents}
                currentEntryId={currentEntryId}
                session={session}
                speed={speed}
                bookmarks={bookmarks}
                captureBookmark={captureBookmark}
                tools={{
                  images: imagesPanel,
                  search: searchPanel,
                  bookmarks: bookmarksPanel,
                  notes: notesPanel,
                }}
                selectionRef={selectionRef}
                onSelectionAction={(action, contentDocument, note) => {
                  const clear = () => contentDocument.getSelection()?.removeAllRanges();
                  if (action === "delete") {
                    clear();
                    notes.clearError();
                    if (note) setDeletingNote(note);
                    return;
                  }
                  // Note on a saved passage opens its note rather than starting another.
                  if (action === "note" && note) {
                    clear();
                    closeLookup();
                    notes.clearError();
                    setNoteEditing({ store: noteStore, id: note });
                    return;
                  }
                  if (action === "note" || action === "highlight") {
                    void createSelectedNote(action).finally(clear);
                    return;
                  }
                  if (action === "copy") {
                    copyText(contentDocument.getSelection()?.toString() ?? "");
                    clear();
                    showFeedback(i18n().t("textMenu.copied"));
                    return;
                  }
                  const lookup = selectionLookup(
                    contentDocument,
                    viewportRef.current ?? undefined,
                    "menu",
                    triggersRef.current.lookupLanguage,
                  );
                  clear();
                  if (lookup) onSelectionChanged(lookup);
                }}
                image={{
                  viewing: imageOpen.current && !!imageViewer,
                  jumps: imageJumps,
                  close: () => {
                    setImageViewer(null);
                    bookImageRequest.current?.abort();
                  },
                }}
                touchRef={touchRef}
                viewportRef={viewportRef}
                onTurn={(direction) => {
                  closeLookup();
                  turnPage(direction);
                }}
                onLookUp={(x, y) => triggersRef.current.readerPopupEnabled && lookupAt(x, y)}
                lookup={{
                  open: !!lookup,
                  closedAt: () => lookupPressClosedAt.current,
                  back: () => (lookups.length > 1 ? closeDeepestLookup() : closeLookup()),
                }}
                onScroll={scrolledNatively}
                onChapterEdge={chapterEdge}
                onReadOn={(advance) => vnStep.current?.(advance) ?? false}
                onVnGroupAt={vnGroupAt}
                onGoToEntry={(id) => {
                  closeLookup();
                  void jumpRemembering((settled) => goToContentsEntry(id, settled));
                }}
                onGoToOffset={(offset, settled) => {
                  closeLookup();
                  void jumpRemembering((done) => goToOffset(offset, done), settled).then(
                    (started) => {
                      if (!started) settled(false);
                    },
                  );
                }}
                onGoToPosition={(locator, settled) => {
                  closeLookup();
                  if (!goToPosition(locator, settled)) settled(false);
                }}
                onBack={() => navigate(libraryCache.lastPage(), { state: libraryReturn })}
                onFeedback={showFeedback}
              />
            </Suspense>
          )}
          {status === "ready" && reflowing && (
            <p className="reader-layout-status" role="status">
              {t("reader.layingOut")}
            </p>
          )}
          <span className="visually-hidden" role="status">
            {t(footerLabel(identity, status))}
          </span>
          {!MobileReader && status === "ready" && !reflowing && (
            <ReaderReadingStatus
              clock={appearance.readerShowClock}
              readingTime={appearance.readerShowReadingTime}
              readingMs={session.readingMs}
              session={session.state}
              onToggleSession={() => {
                session.toggle();
                // Reading keys keep turning pages after a click on the button.
                viewportRef.current?.focus({ preventScroll: true });
              }}
              manual={appearance.statisticsSessionStart === "manual"}
              stats={openedId ? { bookId: openedId, progress, live: session.live } : undefined}
            />
          )}
          {status === "ready" && returnPoint && (
            <ReaderReturnPoint
              point={returnPoint}
              busy={turning || reflowing}
              onReturn={() => {
                const point = returnPoint;
                stopWheelTurns();
                closeLookup();
                goToBookmark(point.locator, (succeeded) => {
                  if (succeeded) setReturnPoint((current) => (current === point ? null : current));
                  viewportRef.current?.focus({ preventScroll: true });
                });
              }}
              onDismiss={() => {
                setReturnPoint(null);
                viewportRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {!MobileReader && (
            <BookProgress
              progress={status === "ready" ? progress : null}
              visibility={appearance}
              speed={speed}
              stats={
                openedId && session.state !== "off"
                  ? { bookId: openedId, progress, live: session.live }
                  : undefined
              }
            />
          )}
          {status === "ready" && placeUnreadable && (
            <div className="reader-place-notice" role="status" style={sidebarStyle}>
              <span>{t("reader.placeUnreadable")}</span>
              <Button tone="secondary" onClick={retryPlace}>
                {t("common.tryAgain")}
              </Button>
            </div>
          )}
          {status === "ready" && hint.pending && hintLines.length ? (
            <ReaderHint lines={hintLines} onClose={hint.end} />
          ) : openedId ? (
            <ReaderCompletionOffer
              bookId={openedId}
              onFeedback={showFeedback}
              progress={progress}
            />
          ) : null}
          <p className="reader-floating-feedback" role="status" aria-live="polite">
            {escapeWarning ? t("reader.escapeAgain") : feedback}
          </p>
          {lookupPopups}
        </div>
        {noteDraft && noteDraft.store === noteStore && (
          <NoteEditor
            title={t("reader.newNote")}
            passage={noteDraft.place.passage}
            busy={notes.busy}
            error={notes.error}
            onCancel={() => setNoteDraft(null)}
            onSave={(body) => {
              void notes.create(noteDraft.place, body).then((saved) => {
                if (saved) {
                  setNoteDraft(null);
                  // The phone has no sidebar to show it in: it says so and reads on.
                  if (MobileReader) showFeedback(i18n().t("notes.saved"));
                  setSidebarHidden(false);
                  setSidebarView("notes");
                  setSidebarShown(true);
                }
              });
            }}
          />
        )}
        {editingNote && (
          <NoteEditor
            key={editingNote.id}
            title={t("notes.editTitle")}
            passage={editingNote.passage}
            initial={editingNote.body}
            busy={notes.busy}
            error={notes.error}
            onCancel={() => setNoteEditing(null)}
            onSave={(body) => {
              void notes.edit(editingNote.id, body).then((saved) => {
                if (saved) setNoteEditing(null);
              });
            }}
          />
        )}
        {deletingItem && (
          <DeleteConfirm
            title={t(deletingItem.body ? "notes.deleteNoteTitle" : "notes.deleteHighlightTitle")}
            busy={notes.busy}
            error={notes.error}
            onCancel={() => setDeletingNote(null)}
            onConfirm={() =>
              void notes.remove(deletingItem.id).then((removed) => {
                if (!removed) return;
                setDeletingNote(null);
                showFeedback(i18n().t("notes.removed"));
              })
            }
          />
        )}
        {bookMenu && (
          <ContextToolbar
            items={bookMenuItems()}
            label={t(
              bookMenu.kind === "text"
                ? "textMenu.label"
                : bookMenu.kind === "note"
                  ? "noteMenu.label"
                  : "imageActions.label",
            )}
            onClose={() => setBookMenu(null)}
            position={{
              x: bookMenu.x,
              y: bookMenu.y,
              below: bookMenu.below,
              keyboard: bookMenu.keyboard,
            }}
          />
        )}
        {wikipedia && (
          <ReaderWikipediaPopup
            // The book's language names its Wikipedia; a book without one uses the interface's.
            language={bookLanguage ?? i18n().language}
            onClose={() => setWikipedia(null)}
            onLookup={triggers.readerPopupEnabled ? openCardLookup : undefined}
            lookupId={lookup?.id}
            // Beside the lookup popups, which show over it.
            container={shellRef.current}
            position={{ x: wikipedia.x, y: wikipedia.y }}
            text={wikipedia.text}
          />
        )}
        {imageOpen.current && imageViewer && (
          <ReaderImageViewer
            fileName={bookTitle}
            session={imageViewer.session}
            docked={imageViewer.docked}
            container={shellRef.current}
            pick={imageViewer.pick}
            onIndexChange={showViewerIndex}
            loadImage={loadImage}
            releaseImage={releaseImage}
            navigationBusy={turning}
            forwardArrow={pageTurns.forwardArrow}
            onJump={(id, signal, settled) => {
              stopWheelTurns();
              closeLookup();
              void jumpRemembering((done) => goToImage(id, signal, done), settled).then(
                (started) => {
                  if (!started) settled(false);
                },
              );
              return true;
            }}
            onClose={(jumped) => {
              setImageViewer(null);
              bookImageRequest.current?.abort();
              if (jumped) setImageJumps((count) => count + 1);
              if (jumped)
                requestAnimationFrame(() => viewportRef.current?.focus({ preventScroll: true }));
            }}
          />
        )}
      </div>
    </ThemeScope.Provider>
  );
}

/**
 * Book and chapter positions and percentages, in that order. Empty
 * until the book is counted. Resting on it shows the reading statistics above it.
 */
function BookProgress({
  progress,
  visibility,
  speed,
  stats,
}: {
  progress: ReaderBookProgress | null;
  visibility: ReaderFooterPreferences;
  /** The session's speed when shown and a minute was read. */
  speed: ReadingSpeed | null;
  /** Given while statistics are recorded, resting on the pill shows them. */
  stats?: ReadingStatsSource;
}) {
  const statsHover = useStatsHover(Boolean(stats && progress?.total));
  if (!progress?.total) return null;
  const chapter = progress.chapter;
  const bookShown = visibility.readerShowReadingPosition || visibility.readerShowPercentage;
  const chapterShown =
    !!chapter?.total &&
    (visibility.readerShowChapterPosition || visibility.readerShowChapterPercentage);
  if (!bookShown && !chapterShown && !speed) return null;
  return (
    <footer
      className={`reader-footer${statsHover.area ? " reader-stats-area" : ""}`}
      {...statsHover.area}
    >
      {bookShown && (
        <ProgressValues
          kind="book"
          position={visibility.readerShowReadingPosition}
          percentage={visibility.readerShowPercentage}
          unit={progress.unit}
          current={progress.current}
          total={progress.total}
        />
      )}
      {chapterShown && chapter ? (
        <ProgressValues
          kind="chapter"
          position={visibility.readerShowChapterPosition}
          percentage={visibility.readerShowChapterPercentage}
          unit={progress.unit}
          current={chapter.current}
          total={chapter.total}
        />
      ) : null}
      {speed && <ReadingSpeedValue speed={speed} />}
      {statsHover.open && stats ? (
        <ReadingStatsPanel above bookId={stats.bookId} live={stats.live} progress={progress} />
      ) : null}
    </footer>
  );
}

function ProgressValues({
  position,
  percentage,
  kind,
  unit,
  current,
  total,
}: {
  position: boolean;
  percentage: boolean;
  kind: "book" | "chapter";
  unit: ReaderProgressUnit;
  current: number;
  total: number;
}) {
  const { t } = useI18n();
  const shown = Math.min(current, total);
  const percent = Math.floor((shown / total) * 100);
  const book = kind === "book";
  return (
    <span
      className="reader-footer__values"
      role="group"
      aria-label={t(book ? "readerFooter.bookProgress" : "readerFooter.chapterProgress")}
    >
      {position && (
        <span
          aria-label={t(
            book
              ? unit === "words"
                ? "readerFooter.readingPositionWords"
                : "readerFooter.readingPositionCharacters"
              : unit === "words"
                ? "readerFooter.chapterPositionWords"
                : "readerFooter.chapterPositionCharacters",
            { current: shown, total },
          )}
        >
          {amountOf(unit, shown, total)}
        </span>
      )}
      {percentage && (
        <span
          aria-label={t(book ? "readerFooter.bookPercentage" : "readerFooter.chapterPercentage", {
            percent,
          })}
        >
          {book ? "" : `${t("readerFooter.chapterPrefix")} `}
          {i18n().percentLabel(percent)}
        </span>
      )}
    </span>
  );
}

const touchTypes = ["touchstart", "touchend", "touchcancel"] as const;

const narrowQuery = "(max-width: 1080px)";

/**
 * Where a selection starts, in its document's coordinates: the caret at its start, or its first
 * line when the caret has no box.
 */
function selectionStart(selection: Selection): DOMRect | null {
  if (selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  // Some engines draw no boxes for ranges; the pointer's place stands in.
  if (typeof range.getClientRects !== "function") return null;
  const caret = range.cloneRange();
  caret.collapse(true);
  const box = caret.getClientRects()[0];
  if (box && (box.width || box.height)) return box;
  return range.getClientRects()[0] ?? null;
}

function narrowLayout(): boolean {
  return window.matchMedia ? window.matchMedia(narrowQuery).matches : false;
}

function compactLayout(): boolean {
  return window.matchMedia
    ? window.matchMedia("(max-width: 820px)").matches
    : window.innerWidth <= 820;
}

function footerLabel(identity: ReaderIdentity, status: ReaderStatus): MessageKey {
  if (identity.status === "book") {
    if (identity.book.availability !== "available") return "readerStatus.sourceUnavailable";
    if (status === "ready") return "readerStatus.ready";
    if (status === "loading") return "readerStatus.preparing";
    if (status === "empty") return "readerStatus.selected";
    return "readerStatus.unavailable";
  }
  if (identity.status === "unknown") return "readerStatus.notFound";
  if (identity.status === "error") return "library.unavailable";
  if (identity.status === "loading") return "readerStatus.finding";
  if (status === "loading") return "readerStatus.preparing";
  if (status === "error") return "readerStatus.unavailable";
  if (status === "ready") return "readerStatus.ready";
  return "readerStatus.noBook";
}
