import { i18n } from "../../i18n/i18n";
import { openExternalLink } from "../dictionary/dictionaryApi";
import {
  isReaderFontChoice,
  fontPairStack,
  fontPairFaces,
  fontPairBaseWeight,
  sameFontPair,
  googleFontFiles,
  validUploadedFont,
  validFontFamily,
  type ReaderFontPair,
} from "./fontChoices";
import { isFaceWeight } from "./fontWeights";
import { keepFontFiles, keptFontFiles, releaseFontFiles } from "./fontFiles";
import { InvalidEpubDocument, EpubResourceLimit } from "./epubTolerance";
import { applyBookImageLayout, fitBookImagePage, isTextImage, shownText } from "./bookImageLayout";
import { fillFixedSvgPage, isSvgPage } from "./svgPage";
import { EpubBook, type EpubSection } from "./engine/epubBook";
import type { EpubNavigation, NavigationEntry } from "./engine/epubPackage";
import { MIN_SPREAD_WIDTH, type PageLayout } from "./engine/pageLayout";
import { PagedView, type PageLocation, type PagePlace } from "./engine/pagedView";
import { ScrolledView, type ScrolledSection, type SectionRange } from "./engine/scrolledView";
import type { SectionFrame } from "./engine/sectionFrame";
import { isAndroid } from "../../app/platform";
import {
  isReaderSerifFont,
  isReaderSansFont,
  readerFontStack,
  readerInterFace,
  type ReaderSerifFont,
  type ReaderSansFont,
} from "./fontFamilies";

import { vnBlocks, vnGroupStarts, type VnBlock } from "./vnGroups";
import { VnReveal } from "./vnReveal";
import { applyParagraphLayout } from "./paragraphLayout";
import { drawingSheets, drawingStyles } from "./drawingStyles";
import { fitDropCaps } from "./dropCaps";
import { applyHangingIndentLayout } from "./hangingIndentLayout";
import { prepareReaderContent } from "./contentApi";
import { openNativeArchive } from "./nativeArchive";
import {
  findNativeSections,
  measureNativeSections,
  type NativeSectionMeasure,
} from "./nativeMeasures";
import {
  countUnits,
  progressUnit,
  readableText,
  readableUnits,
  readableUnitsBefore,
  scriptCounts,
  type TextPoint,
} from "./readingMeasure";
import {
  isBlurMode,
  isFuriganaStyle,
  type ReaderFuriganaStyle,
  type ReaderBlurMode,
  normalizeFontSize,
  normalizeFontWeight,
  normalizeLineHeight,
  normalizeMaxHeight,
  normalizeMaxWidth,
  normalizePageLayout,
  type ReaderPageLayout,
  normalizeParagraphIndent,
  normalizeParagraphMargin,
  normalizeLetterSpacing,
  normalizeWordSpacing,
  normalizeSideMargin,
  normalizeTextOrientation,
  normalizeViewMode,
  normalizeVnParagraphs,
  normalizeVnTextSpeed,
  normalizeWritingMode,
  readerFontSize,
  readerFontWeight,
  type ReaderTextOrientation,
  type ReaderViewMode,
  type ReaderWritingMode,
} from "./presentation";
import { ImageBlurSession, type ImageBlurBoundary } from "./imageBlur";
import { FuriganaSession } from "./furigana";
import { imageInkShift, type InkShift } from "./imageInk";
import {
  IMAGE_LIMIT,
  IMAGE_BYTES,
  THUMBNAIL_CACHE_BYTES,
  IMAGE_DOCUMENT_BYTES,
  imageElements,
  imageAlt,
  imageArchivePath,
  isMinorImage,
  isSpacer,
  rasterDimensions,
  rasterType,
  inertSvg,
  renderBookImage,
  MEASURED_BYTES,
} from "./bookImages";
import type {
  ReaderImage,
  ReaderImages,
  ReaderImageResource,
  ReaderScrollMetrics,
} from "./renderer";
import { normalizeReaderLocator } from "./readingPosition";
import { normalizeBookmarkLocator } from "./bookmarks";
import { notePassage } from "./noteCapture";
import type { NotePassage, ReaderNote } from "./notes";
import {
  LOOKUP_MARKS,
  NOTE_MARKS,
  noteHighlightResolver,
  paintLookupMatch,
  paintNoteHighlights,
  paintSearchMatch,
  paintSelection,
  SEARCH_MARKS,
  SELECTION_MARKS,
  textRanges,
} from "./noteHighlights";
import { isThemeColor } from "./readerThemes";
import type {
  ReaderBookProgress,
  ReaderBookmarkLocator,
  ReaderBookmarkPlace,
  ReaderProgressUnit,
  ReaderContentsEntry,
  ReaderLocator,
  ReaderMountResult,
  ReaderPageTurnAvailability,
  ReaderPositionBinding,
  ReaderPresentation,
  ReaderRect,
  ReaderRenderer,
  ReaderRendererFactory,
  ReaderSelection,
} from "./renderer";
import { readerRangeRect, watchTextSelection, type SelectionWatch } from "./textSelection";
import { bookLinkOf, XLINK } from "./bookLinks";
import { defaultLookupTriggers, type LookupTriggerPreferences } from "./lookupTriggers";
import {
  SEARCH_LIMIT,
  SEARCH_QUERY_LIMIT,
  literalMatches,
  matchExcerpt,
  searchQuery,
  searchText,
} from "./bookSearch";
import type { ReaderSearchResults, ReaderSearchScope } from "./renderer";

const unavailable: ReaderPageTurnAvailability = { canAdvance: false, canRetreat: false };

interface DisplayedPosition {
  locator: ReaderLocator;
  atEnd: boolean;
  /** The first displayed character and the point just after the last one, when resolvable. */
  pageStart?: PagePoint;
  pageEnd?: PagePoint;
}

/** The most VN groups a book is split into; later sections show whole. */
const VN_GROUP_LIMIT = 100_000;
const WEB_LINK = /^https?:\/\//iu;
const SCHEME = /^[a-z][a-z\d+.-]*:/iu;

/**
 * A link the section's frame leaves alone: an SVG link written with `xlink:href`, or an image
 * map's `area`. Its href, or nothing for a link the frame handles (`a[href]`) or no link at all.
 */
function otherLinkHref(link: Element): string | undefined {
  if (link.localName === "a" && link.hasAttribute("href")) return undefined;
  const href = link.getAttribute("href") ?? link.getAttributeNS(XLINK, "href");
  return href?.trim() || undefined;
}

/** A relative link's place in the book, as the section's frame gives one: its path and fragment. */
function bookLinkPath(section: Document, href: string): string | undefined {
  const base = section.querySelector("base")?.getAttribute("href") ?? section.baseURI;
  try {
    const url = new URL(href, new URL(base, "http://book.invalid/"));
    return url.pathname + url.search + url.hash;
  } catch {
    return undefined;
  }
}

/**
 * A book's web link opens in the browser: its section's frame marks it for a new window, which
 * the frame's sandbox blocks. A link to anything else outside the book (mail, an app, a script)
 * does nothing. An SVG `xlink:href` link and an image map's `area`, which the frame does not
 * handle, follow the same rules, and one to another place in the book goes to `followInBook` as
 * the frame's own links do. The browser listener runs after the Reader's own, so a click on a
 * VN page still finishes the reveal.
 */
function followBookLinks(section: Document, followInBook: (path: string) => void): void {
  for (const link of section.querySelectorAll<HTMLElement>("a[href]")) {
    const href = link.getAttribute("href")?.trim() ?? "";
    if (SCHEME.test(href) && !WEB_LINK.test(href)) link.onclick = () => false;
  }
  (section.defaultView ?? section).addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const link = bookLinkOf(event.target);
    if (!link) return;
    const other = otherLinkHref(link);
    const href = other ?? link.getAttribute("href")?.trim();
    if (!href) return;
    if (!WEB_LINK.test(href)) {
      if (other === undefined) return;
      // The section frame must never follow it.
      event.preventDefault();
      const path = SCHEME.test(href) ? undefined : bookLinkPath(section, href);
      if (path) followInBook(path);
      return;
    }
    event.preventDefault();
    let url: string;
    try {
      url = new URL(href).href;
    } catch {
      return;
    }
    void openExternalLink(url).catch(() => {});
  });
}

/** A point in a displayed section document. */
interface PagePoint extends TextPoint {
  spineIndex: number;
  document: Document;
}

/** The book as the Reader shows it: in pages, or scrolled. */
type BookView = PagedView | ScrolledView;

/** The reading point a presentation change keeps displayed. */
interface ReflowAnchor {
  spineIndex: number;
  /** Text progress of the point, for when its displayed document is gone. */
  progress: number;
  point?: PagePoint;
}

/**
 * The width inside a paginated page's margins, which images fit in. Two pages across,
 * `columnWidth` excludes the gap; one page across it is the whole page.
 */
export function pageInnerWidth({ pageWidth, gap }: Pick<PageLayout, "pageWidth" | "gap">): number {
  return Math.max(1, pageWidth - gap);
}

/** How long the host's size must stay unchanged before the book follows it. */
const HOST_SIZE_SETTLE_MS = 150;
/** SVG content that draws something besides a framed picture. */
const SVG_DRAWING =
  "path, rect, circle, ellipse, line, polyline, polygon, text, use, foreignObject";
/** How long a continuous book must stay still before its position publishes. */
const SCROLL_SETTLE_MS = 250;
/** The share of the reading area a page turn scrolls a continuous book by. */
const CONTINUOUS_PAGE = 0.9;
/** How long a search jump's match stays marked, fading out over its last second. */
const SEARCH_MATCH_MS = 3500;
/**
 * The most linear sections of a book whose text is all read before the first page needs it. A
 * longer one shows first: its chapters are found around the section shown until then.
 */
const QUICKLY_READ_SECTIONS = 400;
/** The most sections a chapter view lays out whole in its own view, for an exact length. */
const WHOLE_CHAPTER_SECTIONS = 60;
/**
 * How long a chapter view waits for the whole book's chapters before it shows those found
 * around its section instead, which can differ where sections between them hold no text.
 */
const LOCAL_CHAPTERS_AFTER_MS = 500;
/** The automatic margin on the left and right of a vertical page, in pixels. */
const VERTICAL_PAGE_MARGIN = 20;
/** The host's custom property for a continuous vertical book's left and right margin. */
const SIDE_INSET = "--reader-side-inset";
/** The host's custom property for the tallest the reading area may be. */
const MAX_HEIGHT = "--reader-max-height";

// The book's own paths and its section documents stay inside this module and the engine.
export function epubRendererFactory(catalogId: string): ReaderRendererFactory {
  return () => new EpubRenderer(catalogId);
}

class EpubRenderer implements ReaderRenderer {
  private book?: EpubBook;
  /** The view the book shows in: one of the two, by the view mode. */
  private pages?: PagedView;
  private scroll?: ScrolledView;
  private get rendition(): BookView | undefined {
    return this.pages ?? this.scroll;
  }
  private disposed = false;
  private host?: HTMLElement;
  private request?: AbortController;
  private navigationAbort = new AbortController();
  private onPageTurnsChanged?: (availability: ReaderPageTurnAvailability) => void;
  private onContentDocument?: (document: Document) => void;
  private onSelectionChanged?: (selection: ReaderSelection | null) => void;
  private selectionActive = false;
  private scanIds = 0;
  private pointerScan?: { id: number; ranges: Range[] };
  private clearPointerPaint?: () => void;
  private noteHighlights: readonly ReaderNote[] = [];
  private notePaint = new Map<Document, { active: boolean; clear: () => void }>();
  /** The selection painter of each displayed section document. */
  private selectionPaint = new Map<Document, () => void>();

  setNoteHighlights(notes: readonly ReaderNote[]): void {
    if (this.disposed) return;
    this.clearNoteHighlights();
    this.noteHighlights = notes;
    this.registerContentDocuments();
  }

  private clearNoteHighlights() {
    for (const pending of this.notePaint.values()) {
      pending.active = false;
      pending.clear();
    }
    this.notePaint.clear();
  }

  private paintNotes(contents: SectionFrame) {
    const { document, sectionIndex } = contents;
    if (!document || sectionIndex === undefined || this.notePaint.has(document)) return;
    const section = this.book?.section(sectionIndex);
    if (!section?.href) return;
    const notes = this.noteHighlights.filter(
      (note) =>
        note.locator.spineIndex === sectionIndex &&
        note.locator.sectionKey === sectionKey(section.href!),
    );
    if (!notes.length) return;
    const pending = { active: true, clear: () => {} };
    this.notePaint.set(document, pending);
    void this.bookmarkSection(sectionIndex).then((original) => {
      if (!pending.active || this.disposed) return;
      try {
        const resolve = noteHighlightResolver(document);
        pending.clear = paintNoteHighlights(
          document,
          notes.map((note) => ({
            id: note.id,
            ranges: original?.contentKey === note.locator.contentKey ? resolve(note) : [],
          })),
        );
      } catch {
        // Unresolvable passages stay editable/removable in Notes.
      }
    });
  }
  /** The selection listeners of each displayed section document. */
  private selectionWatches = new Map<Document, SelectionWatch>();
  private lookupTriggers = defaultLookupTriggers;

  setLookupTriggers(settings: LookupTriggerPreferences): void {
    if (JSON.stringify(settings) === JSON.stringify(this.lookupTriggers)) return;
    this.lookupTriggers = { ...settings };
    for (const watch of this.selectionWatches.values()) watch.setSettings(this.lookupTriggers);
  }
  private onLocationChanged?: (locator: ReaderLocator) => void;
  private onProgressChanged?: (progress: ReaderBookProgress) => void;
  private onContentsChanged?: (entries: ReaderContentsEntry[]) => void;
  private contents: ReaderContentsEntry[] = [];
  private progressCounts?: BookProgressCounts;
  /** The prepared content URL, which names the source version being read. */
  private contentUrl?: string;
  private progressRevision = 0;
  private destinations = new Map<string, string>();
  /** Each image-only section that shares a spread, and the section beside it. */
  private imageSpreads = new Map<number, number>();
  /** Sections of text that follow a lone image page on its spread. */
  private textPartners = new Set<number>();
  /** The anchors of contents entries in each spine section, "" for its start, with their labels. */
  private headingTargets = new Map<EpubSection, Map<string, string[]>>();
  /** Each heading image's content shift, measured once from the archive by path. */
  private inkShifts = new Map<string, Promise<InkShift | undefined>>();
  /** The contents entry of the last successful jump, current until the next settled turn. */
  private jumpedEntryId?: string;
  private forwardArrow: "ArrowLeft" | "ArrowRight" = "ArrowRight";
  /** The book's own page progression and forward arrow, which a chosen writing mode replaces. */
  private bookDirection: "ltr" | "rtl" = "ltr";
  private bookForwardArrow: "ArrowLeft" | "ArrowRight" = "ArrowRight";
  /** The paginated horizontal section last laid out sets itself right to left. */
  private sectionRtl = false;
  /** Fixed-layout pages keep their own writing mode. */
  private fixedLayout = false;
  private blurBoundary?: ImageBlurBoundary;
  private imageBlur = new ImageBlurSession(
    () => this.refreshImageBlur(),
    () => this.ready && !this.disposed && !this.turnPending,
  );
  private furigana = new FuriganaSession(
    () => this.refreshFurigana(),
    () => this.ready && !this.disposed && !this.turnPending,
  );

  private furiganaDocument(document: Document, index: number) {
    this.furigana.apply(
      document,
      index,
      this.presentation.hideFurigana,
      this.presentation.furiganaStyle,
    );
  }

  private refreshFurigana() {
    for (const { document, index } of this.book?.sections() ?? [])
      if (document) this.furiganaDocument(document, index);
    for (const contents of this.rendition?.getContents() ?? [])
      this.furiganaDocument(contents.document, contents.sectionIndex);
  }

  getImageBlurBoundary() {
    return this.fixedLayout
      ? ("fixed-layout" as const)
      : this.blurBoundary
        ? ("available" as const)
        : ("unavailable" as const);
  }

  private blurDocument(document: Document, spineIndex: number) {
    this.imageBlur.apply(
      document,
      spineIndex,
      this.presentation.blurImage,
      this.presentation.blurMode,
      this.blurBoundary,
    );
  }

  private refreshImageBlur() {
    if (!this.book || !this.rendition || this.disposed) return;
    for (const { document, index } of this.book.sections())
      if (document) this.blurDocument(document, index);
    for (const contents of this.rendition.getContents())
      this.blurDocument(contents.document, contents.sectionIndex);
  }
  private lastSpineIndex = 0;
  private firstSpineIndex = -1;
  private linearSections = 0;
  private presentation = normalizePresentation(undefined);
  /** Whether the rendition scrolls through the book rather than turning pages. */
  private continuous = false;
  /** Whether a continuous book scrolls through one chapter at a time. */
  private chapterView = false;
  private requestedVn = false;
  private vnStarts?: Promise<ChapterStart[]>;
  private foundVnStarts?: ChapterStart[];
  /** The text counted in each section, which its own scrolled view guesses lengths from. */
  private sectionText?: { characters: number[]; imagePages: Set<number> };
  private vnBlockCache = new WeakMap<Document, VnBlock[]>();
  private vnReveal = new VnReveal(() => {
    void this.refreshPageTurns();
  });
  private get vnView() {
    return this.presentation.viewMode === "vn";
  }
  private blocks(document: Document): VnBlock[] {
    let blocks = this.vnBlockCache.get(document);
    if (!blocks) {
      blocks = vnBlocks(document);
      this.vnBlockCache.set(document, blocks);
    }
    return blocks;
  }
  revealVnText(): void {
    this.vnReveal.finish();
  }
  private updateVnReveal(): void {
    const start = this.shownChapter === undefined ? undefined : this.chapters[this.shownChapter];
    const document =
      start && this.rendition && sectionContents(this.rendition, start.spineIndex)?.document;
    if (!this.vnView || !document || !start || !this.host) {
      this.vnShownGroup = undefined;
      this.vnReveal.clear();
      return;
    }
    const revealing = this.vnReveal.revealing;
    const end = this.chapters[(this.shownChapter ?? 0) + 1];
    const blocks = this.blocks(document);
    const elements = blocks
      .slice(
        start.blockIndex ?? 0,
        end?.spineIndex === start.spineIndex ? end.blockIndex : undefined,
      )
      .map((block) => block.element);
    this.vnShownGroup = elements.length ? { document, elements } : undefined;
    this.keepSelectionInGroup(document);
    // A selection made in the group before belongs to it, not to the one now shown.
    this.clampSelectionToGroup(document);
    this.vnReveal.start(
      `${start.spineIndex}:${start.blockIndex ?? 0}`,
      elements,
      this.presentation.vnTextSpeed,
      this.host.ownerDocument,
    );
    // The Reader's click and Space follow the reveal at once.
    if (this.vnReveal.revealing !== revealing) void this.refreshPageTurns();
  }
  /** The blocks VN view shows, as the reveal last started on them. */
  private vnShownGroup?: { document: Document; elements: Element[] };
  private groupSelectionDocuments = new WeakSet<Document>();
  /**
   * In VN view a selection stays within the group shown: a selection handle dragged past the
   * group's end would otherwise take in the text hidden around it, which the reader cannot see.
   */
  private keepSelectionInGroup(document: Document): void {
    if (this.groupSelectionDocuments.has(document)) return;
    this.groupSelectionDocuments.add(document);
    document.addEventListener("selectionchange", () => this.clampSelectionToGroup(document));
  }

  /** Trims the book's selection to the VN group shown, and clears one wholly outside it. */
  private clampSelectionToGroup(document: Document): void {
    const group = this.vnShownGroup;
    if (!this.vnView || group?.document !== document) return;
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const first = group.elements[0];
    const last = group.elements.at(-1);
    if (!first?.isConnected || !last?.isConnected) return;
    const range = selection.getRangeAt(0);
    const groupStart = document.createRange();
    groupStart.setStartBefore(first);
    const groupEnd = document.createRange();
    groupEnd.setStartAfter(last);
    const startsBefore = range.compareBoundaryPoints(Range.START_TO_START, groupStart) < 0;
    const endsAfter = range.compareBoundaryPoints(Range.END_TO_END, groupEnd) > 0;
    if (!startsBefore && !endsAfter) return;
    const kept = range.cloneRange();
    if (startsBefore) kept.setStart(groupStart.startContainer, groupStart.startOffset);
    if (endsAfter) kept.setEnd(groupEnd.startContainer, groupEnd.startOffset);
    if (kept.collapsed || !kept.toString().trim()) {
      selection.removeAllRanges();
      return;
    }
    // Keep the end the reader drags as the selection's focus.
    const backward =
      selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
    if (backward)
      selection.setBaseAndExtent(
        kept.endContainer,
        kept.endOffset,
        kept.startContainer,
        kept.startOffset,
      );
    else
      selection.setBaseAndExtent(
        kept.startContainer,
        kept.startOffset,
        kept.endContainer,
        kept.endOffset,
      );
  }
  /** Where the book's chapters begin, found once per book, and once found. */
  private chapterStarts?: Promise<ChapterStart[]>;
  /** The book-wide pass over every section's text, once per book. */
  private measures?: Promise<SectionMeasures | undefined>;
  private showBook = () => {};
  /** Settles once the book shows, or is disposed. */
  private shown = new Promise<void>((resolve) => (this.showBook = resolve));
  /** The VN groups of each section, found by that pass, and the paragraphs they group. */
  private vnGroupsRead?: { paragraphs: unknown; starts: Map<number, ChapterStart[]> };
  private foundChapterStarts?: ChapterStart[];
  private chapters: ChapterStart[] = [];
  /**
   * Whether `chapters` holds only the chapters around the section a chapter view showed
   * before the whole book's were found, and whether chapters come before those.
   */
  private chaptersLocal = false;
  private chaptersBefore = false;
  /** The chapter a chapter view shows, as an index into its chapter starts. */
  private shownChapter?: number;
  /** Sections collapsed outside the shown chapter, and how much of each is clipped before it. */
  private collapsedViews = new WeakSet<Element>();
  private layoutWatchers = new Set<(layingOut: boolean) => void>();
  private clippedStarts = new WeakMap<Element, number>();
  /** Section views kept from scrolling themselves while a chapter view clips them. */
  private pinnedViews = new WeakSet<Element>();
  /** A continuous book's reading area and its size, until it resizes. */
  private areaSize?: { element: HTMLElement; clientWidth: number; clientHeight: number };
  private areaObserver?: { element: HTMLElement; observer: ResizeObserver };
  /**
   * Whether the book is vertical: declared in its package, or found in its first section of
   * text. A continuous book scrolls along one axis for all its sections.
   */
  private bookVertical = false;
  /** The book's axis is known: declared, read from its first text section, or fixed pages. */
  private bookAxisRead = false;
  /** The read of the book's axis from its first text section, while it runs and after. */
  private bookAxisReading: Promise<void> | undefined;
  /** Counts presentation changes, so one waiting for the axis read yields to a later one. */
  private presentationRequests = 0;
  /** A continuous turn has scrolled and waits for its sections to settle before it publishes. */
  private scrolledTurn = false;
  /** The last published reading point, which a scroll keeping it in view does not change. */
  private published?: { spineIndex: number; progress: number };
  /** Runs the book's own links as the Reader's jumps; without it the adapter follows them. */
  private linkHandler?: (destination: string) => void;
  /**
   * A restored place and what was published for it, once it is. Before the image pages are
   * paired, the place shows on a spread of its section alone; pairing them shows it again
   * from here, not from that spread's first text, while the reader has not moved on.
   */
  private restoredPlace?: {
    anchor: ReflowAnchor;
    published?: { spineIndex: number; progress: number };
  };
  private scrollContainer?: HTMLElement;
  private scrollTimer?: ReturnType<typeof setTimeout>;
  /** The reader scrolled the book since its reading point was last published. */
  private readerScrolled = false;
  /** Listeners of the Reader's own scrollbar, and the sizes that change its extent. */
  private scrollWatchers = new Set<() => void>();
  private scrollExtent?: ResizeObserver;
  /** The book's font-weight and text-indent rules for each section document, in cascade order. */
  private styleRules = new WeakMap<Document, StyleRule[]>();
  /** Each of the book's stylesheets, read and parsed once, by archive path. */
  private stylesheets = new Map<string, Promise<Stylesheet | undefined>>();
  /** The point kept across consecutive presentation changes, until the next turn or jump. */
  private reflowAnchor?: ReflowAnchor;
  /** The first character of the last settled page, which a change of host size keeps. */
  private settledAnchor?: ReflowAnchor;
  /** The latest presentation requested while a host reflow was laying the book out. */
  private skippedPresentation?: ReaderPresentation;
  /** The host size the book was last laid out and positioned for. */
  private anchoredSize?: { width: number; height: number };
  private hostObserver?: ResizeObserver;
  private hostSizeTimer?: ReturnType<typeof setTimeout>;
  private ready = false;
  private turnPending = false;
  private ownWorkValue = false;
  private layoutWaiters: Array<() => void> = [];
  /**
   * The adapter is moving the book on its own, not for the Reader: following the reading
   * area's new size, pairing image pages once they are known, or showing a continuous book
   * again in its found axis. It holds `turnPending` as well.
   */
  private get ownWork(): boolean {
    return this.ownWorkValue;
  }
  private set ownWork(value: boolean) {
    this.ownWorkValue = value;
    if (!value) this.wakeLayoutWaiters();
  }
  private wakeLayoutWaiters(): void {
    if (this.ownWorkValue && !this.disposed) return;
    const waiters = this.layoutWaiters;
    this.layoutWaiters = [];
    for (const wake of waiters) wake();
  }
  /**
   * The adapter's own work, such as the reflow after the reading area changes size, is not
   * the Reader's to wait for. A jump or turn asked for meanwhile waits for it to end rather
   * than failing as if its destination were broken; one asked for during another
   * navigation is still refused.
   */
  private async layoutSettled(): Promise<void> {
    while (this.ownWork && !this.disposed)
      await new Promise<void>((wake) => this.layoutWaiters.push(wake));
  }
  private locationRevision = 0;
  private onRelocated = () => {
    void this.refreshPageTurns();
  };

  constructor(private readonly catalogId: string) {}

  async mount(
    host: HTMLElement,
    signal: AbortSignal,
    onPageTurnsChanged: (availability: ReaderPageTurnAvailability) => void,
    onContentDocument?: (document: Document) => void,
    onContentsChanged?: (entries: ReaderContentsEntry[]) => void,
    position?: ReaderPositionBinding,
    onProgressChanged?: (progress: ReaderBookProgress) => void,
    presentation?: ReaderPresentation,
    onSelectionChanged?: (selection: ReaderSelection | null) => void,
  ): Promise<ReaderMountResult> {
    this.host = host;
    this.onSelectionChanged = onSelectionChanged;
    this.requestedVn = presentation?.viewMode === "vn";
    this.presentation = normalizePresentation(presentation);
    this.onPageTurnsChanged = onPageTurnsChanged;
    this.onContentDocument = onContentDocument;
    this.onLocationChanged = position?.onLocationChanged;
    this.onProgressChanged = onProgressChanged;
    this.onContentsChanged = onContentsChanged;
    onPageTurnsChanged(unavailable);
    const access = await prepareReaderContent(this.catalogId);
    if (signal.aborted || this.disposed) return "error";
    if (access.status !== "ready") {
      switch (access.status) {
        case "missing":
        case "unknown":
          return "missing";
        case "unreadable":
        case "invalid":
        case "tooLarge":
          return access.status;
        default:
          return "error";
      }
    }

    this.contentUrl = access.url;
    const request = new AbortController();
    this.request = request;
    signal.addEventListener("abort", () => request.abort(), { once: true });
    if (signal.aborted) request.abort();

    let book: EpubBook | undefined;
    try {
      // Only this exact URL is requested: it lists the archive's entries, which are then read
      // under it as the book asks for them.
      const zip = await openNativeArchive(access.url, request.signal);
      if (signal.aborted || this.disposed) return "error";
      const opened = await EpubBook.open(zip, i18n().t("reader.unreadableChapter"));
      book = opened;
      if (signal.aborted || this.disposed) return "error";
      this.book = book;
      // Navigation values stay in this adapter; React receives session-local IDs only.
      const navigation = await book.navigation();
      if (signal.aborted || this.disposed) return "error";
      const fromNavigation = await this.normalizeContents(navigation.toc, book, navigation);
      let contents = fromNavigation.entries;
      const { navPath, ncxPath } = book.contents;
      if ((fromNavigation.leadsNowhere || !this.destinations.size) && navPath && ncxPath) {
        // An EPUB 3 navigation document that is missing, unreadable or names a file the book
        // lacks, as an editor's unfinished placeholder does, leaves the book's EPUB 2 NCX to
        // list the contents when that leads to more places.
        const { toc } = await book.navigation(ncxPath);
        if (signal.aborted || this.disposed) return "error";
        const destinations = this.destinations;
        this.destinations = new Map();
        const listed = await this.normalizeContents(toc, book, navigation, ncxPath);
        if (this.destinations.size > destinations.size) contents = listed.entries;
        else this.destinations = destinations;
      }
      this.contents = contents;
      const collectLabels = (entries: ReaderContentsEntry[]) => {
        for (const entry of entries) {
          this.searchLabels.set(entry.id, entry.label);
          collectLabels(entry.children);
        }
      };
      collectLabels(contents);
      if (signal.aborted || this.disposed) return "error";
      for (const [entryId, destination] of this.destinations) {
        const target = book.section(destination);
        if (!target) continue;
        const anchors = this.headingTargets.get(target) ?? new Map<string, string[]>();
        this.headingTargets.set(target, anchors);
        const fragment = destination.split("#")[1] ?? "";
        const label = this.searchLabels.get(entryId);
        anchors.set(fragment, [...(anchors.get(fragment) ?? []), ...(label ? [label] : [])]);
      }
      // One native reading serves this check, the counts and the image pairs.
      await this.readNativeMeasures(book, access.url);
      if (signal.aborted || this.disposed) return "error";
      await book.check(signal, this.nativelyRead(book));
      if (signal.aborted || this.disposed) return "error";
      this.blurBoundary = this.destinations.size ? spineTocBoundary(book, navigation) : undefined;
      onContentsChanged?.(contents);

      const initial = await firstDisplayableSection(book, signal);
      for (const { linear, index } of book.sections()) {
        if (!linear) continue;
        if (this.firstSpineIndex < 0) this.firstSpineIndex = index;
        this.lastSpineIndex = index;
        this.linearSections++;
      }
      if (signal.aborted || this.disposed) return "error";
      if (!initial) throw new Error("No readable section");

      const declared = declaredWritingMode(book);
      // A declared vertical mode; a declared horizontal one only decides the axis below.
      const writingMode = declared === "horizontal-tb" ? null : declared;
      this.bookDirection = book.contents.direction === "rtl" ? "rtl" : "ltr";
      this.bookForwardArrow =
        writingMode === "vertical-rl" || this.bookDirection === "rtl" ? "ArrowLeft" : "ArrowRight";
      this.fixedLayout = book.fixedLayout;
      this.presentation = this.normalize(presentation);
      this.continuous = this.presentation.viewMode !== "paginated";
      this.chapterView = this.presentation.viewMode === "semi-continuous" || this.vnView;
      // Continuous view scrolls the whole book along one axis: the package's declared mode's,
      // else its first text section's, read once, when no writing mode is chosen. Paged
      // views turn each section on its own axis and read nothing for it.
      this.bookVertical = !!writingMode;
      this.bookAxisRead = !!declared || this.fixedLayout;
      if (this.continuous && this.presentation.writingMode === undefined)
        await this.readBookAxis(book, host, signal);
      if (signal.aborted || this.disposed) return "error";
      if (writingMode) {
        // The mode shows on <html>, which a section's axis is read from, even where the book
        // sets it on <body> alone.
        book.onSection((document) => {
          document.documentElement.style.writingMode = writingMode;
        });
      }
      // Each section is styled before it is laid out, so it opens on the right page, once the
      // book's font-weight and text-indent rules are read.
      const styleSection = (document: Document, section: EpubSection) => {
        const headingImages = this.fixedLayout
          ? []
          : applyHeadingCentering(document, this.headingTargets.get(section));
        if (!this.fixedLayout) applyBookImageLayout(document);
        else fillFixedSvgPage(document);
        // A touch flashes no box over what it touched: Android draws one over the paragraph
        // a tap reads on from, and keeps it for a whole long press.
        document.documentElement.style.setProperty("-webkit-tap-highlight-color", "transparent");
        applyPresentation(document, this.sectionPresentation());
        this.blurDocument(document, section.index);
        this.furiganaDocument(document, section.index);
        this.styleSectionDocument(document, section.index);
        return Promise.all([
          this.collectStyleRules(opened, document, section.url).then((rules) => {
            if (this.disposed) return;
            this.styleRules.set(document, rules);
            applyBookStyles(document, rules, this.sectionPresentation());
          }),
          this.centerHeadingInk(opened, headingImages, section.url),
        ]);
      };
      book.onSection((document, section) => {
        // On the phone the font files are fetched once, before the first section asks.
        const pair = this.sectionPresentation().fontPair;
        const fonts = pair ? keepFontFiles(fontPairFaces(pair)) : undefined;
        return fonts
          ? fonts.then(() => styleSection(document, section))
          : styleSection(document, section);
      });

      // Pairs known before the first page is drawn never draw it twice.
      if (!this.continuous && !this.fixedLayout && this.allNativelyRead(book)) {
        const measures = await this.bookMeasures(book);
        if (measures) await this.pairMeasuredPages(book, measures);
      }
      if (signal.aborted || this.disposed) return "error";
      const rendition = this.render(book, host);
      const saved = normalizeReaderLocator(await position?.initial.catch(() => null));
      if (signal.aborted || this.disposed) return "error";
      // A missing, stale, or unresolvable position quietly opens the authored start.
      if (!saved || !(await this.restore(rendition, book, saved))) {
        if (signal.aborted || this.disposed) return "error";
        const index = book.section(initial)?.index;
        await rendition.display(initial);
        if (this.continuous && index !== undefined) await this.showSectionStart(rendition, index);
      }
      if (signal.aborted || this.disposed) return "error";
      this.registerContentDocuments();
      if (signal.aborted || this.disposed) return "error";
      await this.refreshPageTurns();
      this.ready = true;
      this.scroll?.rest();
      this.showBook();
      this.updateVnReveal();
      await this.refreshPageTurns();
      this.observeHost(host);
      this.keepSectionText(book);
      // The book-wide count runs after the first page is visible and never blocks a turn.
      if (onProgressChanged || onContentsChanged) void this.countProgress(book);
      return "ready";
    } catch (error) {
      if (!this.disposed) {
        this.dispose();
        book = undefined;
      }
      return error instanceof EpubResourceLimit
        ? "tooLarge"
        : error instanceof InvalidEpubDocument
          ? "invalid"
          : "error";
    } finally {
      // The book may still have been opening when the Reader closed it.
      if (this.disposed) {
        book?.dispose();
        host.replaceChildren();
      }
    }
  }

  /** Make a section just loaded ready to be measured: its links, style, fonts and capitals. */
  private async prepareSection(contents: SectionFrame): Promise<void> {
    const follow = (path: string) => this.followInBook(path);
    contents.followLink = follow;
    followBookLinks(contents.document, follow);
    this.restyleIfStale(contents, false);
    await waitForReaderFonts(contents.document, this.sectionPresentation());
    if (!this.disposed) this.fitDropCaps(contents);
  }

  /** Show the book in the view its view mode asks for. */
  private render(book: EpubBook, host: HTMLElement): BookView {
    this.sectionRtl = false;
    this.applyHostHeight();
    this.applyHostInset();
    const rendition = this.continuous
      ? this.renderScroll(book, host)
      : this.renderPages(book, host);
    rendition.hooks.content.register((contents) =>
      this.disposed ? undefined : this.prepareSection(contents),
    );
    rendition.on("relocated", this.onRelocated);
    rendition.on("rendered", this.onRendered);
    return rendition;
  }

  private renderPages(book: EpubBook, host: HTMLElement): PagedView {
    const pages = new PagedView(
      host,
      book,
      {
        fixed: this.fixedLayout,
        spread: this.presentation.pageLayout
          ? this.presentation.pageLayout === "double"
          : book.contents.spread !== "none",
        axis: this.displayedMode() === "vertical" ? "vertical" : "horizontal",
        direction: this.bookDirection,
        gap: () => this.pageGap(),
        chosen: () => !!this.presentation.pageLayout,
        partner: (index) => this.imagePartner(index),
        textPartner: (index) => this.textPartners.has(index),
        follow: (document) => {
          const rtl = followBodyDirection(document);
          if (rtl === this.sectionRtl) return;
          this.sectionRtl = rtl;
          this.followWritingMode(false);
        },
        follows: (document) => followBodyDirection(document) === this.sectionRtl,
        axisChanged: () => this.applyPageLayout(),
      },
      // A phone has less memory for sections out of sight.
      !isAndroid,
    );
    this.pages = pages;
    this.applyPageLayout();
    pages.sizePages();
    this.followWritingMode();
    return pages;
  }

  private renderScroll(book: EpubBook, host: HTMLElement): ScrolledView {
    const scroll = new ScrolledView(
      host,
      book,
      {
        axis: this.scrollsHorizontally() ? "horizontal" : "vertical",
        direction: this.bookDirection,
        needed: () => this.chapterSections(this.shownChapter),
        ahead: () =>
          this.shownChapter === undefined
            ? []
            : [
                ...this.chapterSections(this.shownChapter + 1),
                ...this.chapterSections(this.shownChapter - 1),
              ],
        hidden: (element) => this.collapsedViews.has(element),
        clipped: (element) => this.clippedStart(element),
        sized: () => {
          if (this.chapterView && !this.disposed) this.applyChapterBounds();
        },
        lengthChanged: () => this.notifyScroll(),
        arrived: () => {
          if (this.ready && !this.disposed) this.onScroll();
        },
        opened: () => this.ready,
        released: () => this.registerContentDocuments(),
      },
      // A phone has less memory for sections out of sight.
      !isAndroid,
    );
    this.scroll = scroll;
    // Counted already, when the view is rendered again.
    const text = this.sectionText;
    if (text) scroll.estimate(text.characters, text.imagePages);
    this.followWritingMode();
    this.scrollContainer = scroll.container;
    scroll.container.addEventListener("scroll", this.onScroll, { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      this.scrollExtent = new ResizeObserver(this.notifyScroll);
      this.scrollExtent.observe(scroll.container);
    }
    return scroll;
  }

  /**
   * The sections laid out while a chapter view shows a chapter: all of them, so that its
   * scroll length is exact, or where it begins and ends when it has very many.
   */
  private chapterSections(chapter: number | undefined): SectionRange[] {
    const start = this.chapterView && chapter !== undefined ? this.chapters[chapter] : undefined;
    if (!start) return [];
    const from = start.spineIndex;
    // A VN group never crosses a section.
    if (this.vnView) return [[from, from]];
    const next = this.chapters[chapter! + 1];
    // One that ends where a section starts shows nothing of that section.
    const to = !next
      ? this.lastSpineIndex
      : next.anchorId === undefined
        ? Math.max(from, next.spineIndex - 1)
        : next.spineIndex;
    return to - from < WHOLE_CHAPTER_SECTIONS
      ? [[from, to]]
      : [
          [from, from],
          [to, to],
        ];
  }

  /** Show the book again in the current view mode, its sections with the presentation they have. */
  private renderAgain(book: EpubBook, host: HTMLElement): BookView {
    const previous = this.rendition;
    previous?.off("relocated", this.onRelocated);
    previous?.off("rendered", this.onRendered);
    this.vnReveal.clear();
    this.releaseScrolling();
    this.shownChapter = undefined;
    this.pages = undefined;
    this.scroll = undefined;
    try {
      previous?.destroy();
    } finally {
      host.replaceChildren();
    }
    const rendition = this.render(book, host);
    this.restyleSections(book, rendition);
    return rendition;
  }

  /**
   * What the real-engine suite reads of the displayed book: each displayed section, in reading
   * order, and how far the pages are scrolled.
   */
  inspect(): {
    sections: Array<{
      index: number;
      /** The section's box in the scrolling element, which its frame can be larger than. */
      view: HTMLElement;
      frame: HTMLIFrameElement;
      document: Document;
    }>;
    scroll: [number, number];
  } {
    const { container, views } = this.rendition ?? {};
    return {
      sections: (views?.all() ?? []).flatMap(({ section, element, iframe, contents }) =>
        iframe && contents?.document && iframe.style.visibility !== "hidden"
          ? [{ index: section.index, view: element, frame: iframe, document: contents.document }]
          : [],
      ),
      scroll: this.pages?.scroll ?? [container?.scrollLeft ?? 0, container?.scrollTop ?? 0],
    };
  }

  async advancePage(): Promise<void> {
    await this.turnPage("advance");
  }

  async retreatPage(): Promise<void> {
    await this.turnPage("retreat");
  }

  private bookmarkSections = new Map<
    number,
    Promise<{ contentKey: string; text: string } | null>
  >();

  private searchRevision = 0;
  private imageRevision = 0;
  private imageDestinations = new Map<
    string,
    { spineIndex: number; ordinal: number; base: string; element: Element; signal: AbortSignal }
  >();
  private imageUrls = new Set<string>();
  private imageCatalog: ReaderImages | null = null;
  private imageLoads = new Set<AbortController>();
  private imageReads = 0;
  /** Thumbnails already made, by their place in the book, newest last, within THUMBNAIL_CACHE_BYTES. */
  private thumbnails = new Map<string, { blob: Blob; width: number; height: number }>();
  private thumbnailBytes = 0;

  private checkImageEntry(path: string, limit: number) {
    const entry = this.book?.entry(path);
    if (!entry || entry.size > limit) throw Error("Image entry unavailable");
  }

  /** The archive path of the one picture an `img`, or a drawing that only frames it, shows. */
  private picturePath(element: Element, base: string): string | undefined {
    if (element.localName === "img")
      return imageArchivePath(element.getAttribute("src") ?? "", base);
    const [image, ...others] = element.querySelectorAll("image");
    if (!image || others.length || element.querySelector(SVG_DRAWING)) return undefined;
    const href = image.getAttribute("href") ?? image.getAttribute("xlink:href") ?? "";
    return imageArchivePath(href, base);
  }

  /** A small raster file's size in pixels; undefined for a larger or unknown one. */
  private async pictureSize(path: string) {
    const entry = this.book?.entry(path);
    if (!entry || entry.size > MEASURED_BYTES) return undefined;
    try {
      const blob = await this.book?.blob(path);
      if (!(blob instanceof Blob)) return undefined;
      return rasterDimensions(new Uint8Array(await blob.arrayBuffer()));
    } catch {
      return undefined;
    }
  }

  async listImages(signal: AbortSignal): Promise<ReaderImages> {
    const book = this.book;
    if (!book || !this.ready || this.disposed || signal.aborted) throw Error("Images unavailable");
    // The book's images are read once; a later opening of the panel takes them over.
    if (this.imageCatalog && !this.imageCatalog.failedSections) {
      for (const destination of this.imageDestinations.values()) destination.signal = signal;
      return this.imageCatalog;
    }
    const revision = ++this.imageRevision;
    this.imageCatalog = null;
    this.imageDestinations.clear();
    const check = () => {
      if (this.disposed || signal.aborted || revision !== this.imageRevision)
        throw Error("Images cancelled");
    };
    const sections = book.sections();
    const result: ReaderImages = { items: [], truncated: false, failedSections: 0 };
    // What a picture is depends on how often the whole book shows it, so every place is found
    // before any is listed.
    const places: {
      item: Omit<ReaderImage, "id">;
      path?: string;
      at: { spineIndex: number; ordinal: number; base: string; element: Element };
    }[] = [];
    const uses = new Map<string, number>();
    let bytes = 0;
    for (const [spineIndex, section] of sections.entries()) {
      check();
      if (!section.linear || !section.url) continue;
      if (spineIndex >= 2000) {
        result.truncated = true;
        break;
      }
      try {
        this.checkImageEntry(section.url, IMAGE_DOCUMENT_BYTES);
        const document = await book.document(section.url);
        check();
        if (!document?.documentElement) throw Error("Image section unavailable");
        bytes += new XMLSerializer().serializeToString(document.documentElement).length;
        if (bytes > 32_000_000) {
          result.truncated = true;
          break;
        }
        for (const [ordinal, element] of imageElements(document).entries()) {
          const path = this.picturePath(element, section.url);
          if (path) uses.set(path, (uses.get(path) ?? 0) + 1);
          // The chapter is the last contents entry at or before the image: one in its own
          // section whose anchor precedes it, else the last in the nearest earlier section.
          let label = i18n().t("reader.section", { number: spineIndex + 1 });
          let labelSection = -1;
          for (const [entryId, destination] of this.destinations) {
            const index = book.section(destination)?.index ?? -1;
            if (index < 0 || index > spineIndex || index < labelSection) continue;
            if (index === spineIndex) {
              const fragment = destination.split("#")[1];
              let anchor: Element | null = null;
              try {
                if (fragment) anchor = document.getElementById(decodeURIComponent(fragment));
              } catch {
                /* An invalid authored fragment keeps the earlier label. */
              }
              if (
                fragment &&
                !(
                  anchor &&
                  (anchor === element ||
                    !!(anchor.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING))
                )
              )
                continue;
            }
            label = this.searchLabels.get(entryId) ?? label;
            labelSection = index;
          }
          places.push({
            item: { alt: imageAlt(element), label, section: spineIndex + 1 },
            path,
            at: { spineIndex, ordinal, base: section.url, element },
          });
        }
      } catch {
        check();
        result.failedSections++;
      }
      await nextTask();
    }
    // Each small file is read once, in a few requests.
    const measured = [...uses.keys()];
    book.prefetch(measured.filter((path) => (book.entry(path)?.size ?? 0) <= MEASURED_BYTES));
    const sizes = new Map(
      await Promise.all(
        measured.map(async (path) => [path, await this.pictureSize(path)] as const),
      ),
    );
    check();
    const listed = new Set<string>();
    const count = { main: 0, minor: 0 };
    for (const { item, path, at } of places) {
      const size = path ? sizes.get(path) : undefined;
      if (size && isSpacer(size) && at.element.localName === "img") continue;
      const minor =
        !!path && (listed.has(path) || (!!size && isMinorImage(size, uses.get(path) ?? 1)));
      if (path) listed.add(path);
      const kind = minor ? "minor" : "main";
      if (count[kind] === IMAGE_LIMIT) {
        if (minor) result.minorTruncated = true;
        else result.truncated = true;
        continue;
      }
      count[kind]++;
      const id = `image-${revision}-${result.items.length}`;
      this.imageDestinations.set(id, { ...at, signal });
      result.items.push({ id, ...item, ...(minor && { minor }) });
    }
    this.imageCatalog = result;
    return result;
  }

  async imageAt(element: Element, signal: AbortSignal) {
    const contents = this.rendition
      ?.getContents()
      ?.find((item) => item.document === element.ownerDocument);
    if (!contents || contents.sectionIndex === undefined) return null;
    const ordinal = imageElements(element.ownerDocument).indexOf(element);
    if (ordinal < 0) return null;
    if (signal.aborted || this.disposed) throw Error("Images cancelled");
    // A direct click while the gallery is open must not invalidate its card IDs,
    // pending thumbnails or later location actions by starting another discovery.
    const cached = this.imageCatalog;
    const result =
      cached &&
      cached.items.every((item) => {
        const destination = this.imageDestinations.get(item.id);
        return destination && !destination.signal.aborted;
      })
        ? cached
        : await this.listImages(signal);
    if (signal.aborted || this.disposed) return null;
    const index = result.items.findIndex((item) => {
      const place = this.imageDestinations.get(item.id);
      return place?.spineIndex === contents.sectionIndex && place?.ordinal === ordinal;
    });
    return index < 0 ? null : { items: result.items, index };
  }

  async loadImage(
    id: string,
    size: "thumbnail" | "viewer",
    signal: AbortSignal,
  ): Promise<ReaderImageResource> {
    const destination = this.imageDestinations.get(id);
    if (
      !destination ||
      destination.signal.aborted ||
      this.disposed ||
      signal.aborted ||
      (size !== "thumbnail" && size !== "viewer")
    )
      throw Error("Image unavailable");
    const controller = new AbortController();
    this.imageLoads.add(controller);
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    destination.signal.addEventListener("abort", abort, { once: true });
    const check = () => {
      if (
        controller.signal.aborted ||
        this.disposed ||
        this.imageDestinations.get(id) !== destination
      )
        throw Error("Image cancelled");
    };
    let totalBytes = 0;
    const read = async (href: string, base: string): Promise<Blob> => {
      check();
      const path = imageArchivePath(href, base);
      if (!path) throw Error("Image resource unavailable");
      this.checkImageEntry(path, IMAGE_BYTES);
      const blob = await this.book?.blob(path);
      check();
      if (!(blob instanceof Blob) || (totalBytes += blob.size) > IMAGE_BYTES)
        throw Error("Image resource limit");
      return blob;
    };
    const raster = async (blob: Blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      check();
      const type = rasterType(bytes);
      if (!type) throw Error("Image format unavailable");
      return new Blob([bytes], { type });
    };
    // A drawing that only frames one picture, as books wrap their illustrations, copies
    // and saves as that picture at its own resolution.
    let framed: Blob | undefined;
    const styles = async (element: Element, base: string) => {
      const texts = await Promise.all(
        drawingSheets(element.ownerDocument).map(async (sheet) => {
          if ("text" in sheet) return sheet.text;
          const path = imageArchivePath(sheet.href, base);
          const size = path ? this.book?.entry(path)?.size : undefined;
          // A stylesheet that is missing or too long leaves the drawing without its styles.
          if (!path || !size || size > IMAGE_DOCUMENT_BYTES) return "";
          return (await this.book?.text(path).catch(() => "")) ?? "";
        }),
      );
      check();
      return drawingStyles(element, texts);
    };
    const svg = async (element: Element, base: string) => {
      const single =
        element.querySelectorAll("image").length === 1 && !element.querySelector(SVG_DRAWING);
      const embedded = async (href: string) => {
        const blob = await raster(await read(href, base));
        if (single) framed = blob;
        // A tiny SVG viewBox can wrap a huge raster. Bound that raster's decoded
        // dimensions too, while keeping its original bytes for sharp zooming.
        await renderBookImage(blob, "viewer", controller.signal);
        check();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        check();
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 8192)
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        return `data:${blob.type};base64,${btoa(binary)}`;
      };
      // A frame around one picture draws nothing the styles could change.
      return inertSvg(element, embedded, single ? undefined : await styles(element, base));
    };
    // Scrolling back to a card or opening the list again shows the thumbnail it already made.
    const key = `${destination.spineIndex}:${destination.ordinal}`;
    const kept = size === "thumbnail" ? this.thumbnails.get(key) : undefined;
    if (kept) {
      this.thumbnails.delete(key);
      this.thumbnails.set(key, kept);
      signal.removeEventListener("abort", abort);
      destination.signal.removeEventListener("abort", abort);
      this.imageLoads.delete(controller);
      const url = URL.createObjectURL(kept.blob);
      this.imageUrls.add(url);
      return { url, width: kept.width, height: kept.height, blob: kept.blob };
    }
    let reading = false;
    try {
      while (this.imageReads >= 3) {
        await new Promise<void>((resolve) => setTimeout(resolve, 16));
        check();
      }
      check();
      this.imageReads++;
      reading = true;
      let blob: Blob;
      if (destination.element.localName === "svg")
        blob = await svg(destination.element, destination.base);
      else {
        const href = destination.element.getAttribute("src") ?? "";
        const input = await read(href, destination.base);
        const prefix = await input.slice(0, 512).text();
        check();
        if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(prefix)) {
          if (input.size > IMAGE_DOCUMENT_BYTES) throw Error("Drawing limit");
          const document = new DOMParser().parseFromString(await input.text(), "image/svg+xml");
          if (document.querySelector("parsererror")) throw Error("Drawing unavailable");
          blob = await svg(document.documentElement, imageArchivePath(href, destination.base)!);
        } else blob = await raster(input);
      }
      check();
      const rendered = await renderBookImage(blob, size, controller.signal);
      check();
      if (size === "thumbnail") this.keepThumbnail(key, rendered);
      const url = URL.createObjectURL(rendered.blob);
      this.imageUrls.add(url);
      return { url, width: rendered.width, height: rendered.height, blob: framed ?? rendered.blob };
    } finally {
      if (reading) this.imageReads--;
      this.imageLoads.delete(controller);
      signal.removeEventListener("abort", abort);
      destination.signal.removeEventListener("abort", abort);
    }
  }

  private keepThumbnail(key: string, thumbnail: { blob: Blob; width: number; height: number }) {
    const earlier = this.thumbnails.get(key);
    if (earlier) this.thumbnailBytes -= earlier.blob.size;
    this.thumbnails.delete(key);
    this.thumbnails.set(key, thumbnail);
    this.thumbnailBytes += thumbnail.blob.size;
    for (const [oldest, value] of this.thumbnails) {
      if (this.thumbnailBytes <= THUMBNAIL_CACHE_BYTES) break;
      this.thumbnails.delete(oldest);
      this.thumbnailBytes -= value.blob.size;
    }
  }

  releaseImage(url: string): void {
    if (this.imageUrls.delete(url)) URL.revokeObjectURL(url);
  }

  async goToImage(id: string, signal: AbortSignal): Promise<boolean> {
    if (this.ownWork) await this.layoutSettled();
    const destination = this.imageDestinations.get(id);
    const book = this.book;
    const rendition = this.rendition;
    const valid = () =>
      !this.disposed &&
      !signal.aborted &&
      !!destination &&
      !destination.signal.aborted &&
      this.imageDestinations.get(id) === destination;
    if (!book || !rendition || !this.ready || !valid() || this.turnPending) return false;
    this.turnPending = true;
    this.invalidateSelection();
    this.onPageTurnsChanged?.(unavailable);
    try {
      const section = book.section(destination!.spineIndex);
      if (!section?.href) return false;
      await rendition.display(section.index);
      if (!valid()) return false;
      if (this.continuous) await this.scrollSettled();
      if (!valid()) return false;
      const contents = sectionContents(rendition, destination!.spineIndex);
      const image = contents && imageElements(contents.document)[destination!.ordinal];
      if (!contents || !image) return false;
      this.jumpedEntryId = undefined;
      this.reflowAnchor = undefined;
      if (this.continuous) await this.scrollToPoint(contents, image, valid);
      else {
        const range = contents.document.createRange();
        range.selectNode(image);
        range.collapse(true);
        await this.displayPoint(contents, range, valid);
      }
      if (!valid()) return false;
      await this.refreshPageTurns();
      await this.publishLocation(valid);
      return valid();
    } catch {
      return false;
    } finally {
      this.turnPending = false;
      if (!this.disposed) await this.refreshPageTurns();
      if (!this.disposed) await this.applySkippedPresentation();
    }
  }
  /** The sections native code found a query nowhere in, which a search need not read. */
  private async sectionsWithout(
    book: EpubBook,
    query: string,
    searched: Array<{ spineIndex: number; url: string }>,
  ): Promise<Set<number>> {
    if (!this.contentUrl) return new Set();
    const asked = searched.flatMap(({ spineIndex, url }) => {
      const entry = book.entry(url)?.number;
      return entry === undefined ? [] : [{ spineIndex, entry }];
    });
    const found = await findNativeSections(
      this.contentUrl,
      query,
      asked.map(({ entry }) => entry),
    );
    return new Set(asked.flatMap(({ spineIndex }, at) => (found[at] === false ? spineIndex : [])));
  }

  private releaseSearch?: () => void;
  private searchDestinations = new Map<
    string,
    { spineIndex: number; offset: number; text: string; signal: AbortSignal }
  >();

  async searchBook(
    value: string,
    scope: ReaderSearchScope,
    signal: AbortSignal,
  ): Promise<ReaderSearchResults> {
    const revision = ++this.searchRevision;
    this.releaseSearch?.();
    this.searchDestinations.clear();
    const query = searchQuery(value);
    const book = this.book;
    const valid = () => !this.disposed && !signal.aborted && this.searchRevision === revision;
    const check = () => {
      if (!valid()) throw Error("Search cancelled");
    };
    if (
      !book ||
      !this.ready ||
      !query ||
      [...query].length > SEARCH_QUERY_LIMIT ||
      (scope !== "book" && scope !== "chapter")
    )
      throw Error("Search unavailable");
    check();
    const abort = () => {
      if (this.searchRevision === revision) this.searchDestinations.clear();
    };
    signal.addEventListener("abort", abort, { once: true });
    this.releaseSearch = () => signal.removeEventListener("abort", abort);
    let start: ChapterStart | undefined;
    let end: ChapterStart | undefined;
    if (scope === "chapter") {
      // Snapshot the real chapter at submission, including multiple anchors in one section.
      if (this.turnPending) throw Error("Navigation pending");
      const place = await this.displayedLocator();
      check();
      const chapters = await this.sectionChapterList(book);
      check();
      const contents =
        place && this.rendition && sectionContents(this.rendition, place.locator.spineIndex);
      const point = contents && place && pointAtProgress(contents.document, place.locator.progress);
      const index =
        contents && point
          ? chapterAt(chapters, place!.locator.spineIndex, contents.document, point)
          : undefined;
      if (index === undefined) throw Error("Chapter unavailable");
      start = chapters[index];
      end = chapters[index + 1];
    }
    const sections = book.sections();
    const results: ReaderSearchResults = { matches: [], truncated: false };
    // Each contents destination's section, found once for the whole search.
    const destinationSections = new Map<string, number>();
    const destinationSection = (destination: string) => {
      let index = destinationSections.get(destination);
      if (index === undefined) {
        index = book.section(destination)?.index ?? -1;
        destinationSections.set(destination, index);
      }
      return index;
    };
    let totalText = 0;
    const searched = sections.flatMap(({ linear, url }, spineIndex) =>
      linear &&
      url &&
      (!start || spineIndex >= start.spineIndex) &&
      (!end || spineIndex <= end.spineIndex)
        ? [{ spineIndex, url }]
        : [],
    );
    try {
      const empty = await this.sectionsWithout(book, query, searched);
      for (const { spineIndex, url } of searched) {
        if (empty.has(spineIndex)) continue;
        check();
        // Read original archive documents, with no appearance rules or resource rewrites.
        const document = await book.document(url);
        check();
        if (!document?.body) throw Error("Section unavailable");
        const mapped = searchText(document);
        totalText += mapped.text.length;
        if (totalText > 32_000_000) throw Error("Book search text limit");
        const from = start?.spineIndex === spineIndex ? mapped.anchorOffset(start.anchorId) : 0;
        const to =
          end?.spineIndex === spineIndex ? mapped.anchorOffset(end.anchorId) : mapped.text.length;
        // The contents entries at or before this section, with their anchors' offsets in it,
        // found once for all of the section's matches rather than again for each.
        let labelPlaces:
          Array<{ entryId: string; index: number; anchorOffset: number }> | undefined;
        const sectionLabelPlaces = () => {
          const places: NonNullable<typeof labelPlaces> = [];
          for (const [entryId, destination] of this.destinations) {
            const index = destinationSection(destination);
            if (index < 0 || index > spineIndex) continue;
            const fragment = destination.split("#")[1];
            let anchorOffset = 0;
            try {
              if (fragment && index === spineIndex)
                anchorOffset = mapped.anchorOffset(decodeURIComponent(fragment));
            } catch {
              continue;
            }
            places.push({ entryId, index, anchorOffset });
          }
          return places;
        };
        for (const match of literalMatches(mapped.text.slice(from, to), query)) {
          if (results.matches.length === SEARCH_LIMIT) {
            results.truncated = true;
            return results;
          }
          const offset = from + match.index;
          const id = `search-${revision}-${results.matches.length}`;
          this.searchDestinations.set(id, { spineIndex, offset, text: match[0], signal });
          // Only authored labels and section ordinals cross the boundary, never hrefs.
          let label = i18n().t("reader.section", { number: spineIndex + 1 });
          let labelSection = -1;
          let labelOffset = -1;
          labelPlaces ??= sectionLabelPlaces();
          for (const { entryId, index, anchorOffset } of labelPlaces) {
            if (index < labelSection) continue;
            if (index === spineIndex && anchorOffset > offset) continue;
            if (index === labelSection && anchorOffset < labelOffset) continue;
            label = this.searchLabels.get(entryId) ?? label;
            labelSection = index;
            labelOffset = anchorOffset;
          }
          results.matches.push({
            id,
            label,
            section: spineIndex + 1,
            ...matchExcerpt(mapped.text, offset, match[0].length),
          });
        }
        // Give input/query cancellation a turn between archive sections.
        await nextTask();
      }
      check();
      return results;
    } catch (error) {
      if (this.searchRevision === revision) this.searchDestinations.clear();
      throw error;
    }
  }

  locatorOffset(locator: ReaderLocator): { current: number; total: number } | undefined {
    const counts = this.progressCounts;
    if (!counts) return undefined;
    const current = fractionOffset(counts, locator.spineIndex, locator.progress);
    return current === undefined ? undefined : { current, total: counts.total };
  }

  private searchLabels = new Map<string, string>();
  private searchMatch?: { range: Range; clear: () => void; timer: ReturnType<typeof setTimeout> };

  /** Mark a search jump's match on its page for a moment, so the eye finds it there. */
  private markSearchMatch(document: Document, range: Range): void {
    this.clearSearchMatch();
    const clear = paintSearchMatch(document, textRanges(range), SEARCH_MATCH_MS);
    const timer = setTimeout(() => this.clearSearchMatch(), SEARCH_MATCH_MS);
    this.searchMatch = { range, clear, timer };
  }

  private clearSearchMatch(): void {
    if (!this.searchMatch) return;
    clearTimeout(this.searchMatch.timer);
    this.searchMatch.clear();
    this.searchMatch = undefined;
  }

  searchMatchRect(): ReaderRect | null {
    const range = this.searchMatch?.range;
    const frame = range?.startContainer.ownerDocument?.defaultView?.frameElement;
    if (!range || !frame?.isConnected) return null;
    return readerRangeRect(range, frame, this.host);
  }

  async goToSearchResult(id: string, signal: AbortSignal): Promise<boolean> {
    if (this.ownWork) await this.layoutSettled();
    const destination = this.searchDestinations.get(id);
    const rendition = this.rendition;
    const book = this.book;
    const valid = () =>
      !this.disposed &&
      !signal.aborted &&
      !!destination &&
      !destination.signal.aborted &&
      this.searchDestinations.get(id) === destination;
    if (!destination || !rendition || !book || !this.ready || !valid() || this.turnPending)
      return false;
    this.turnPending = true;
    this.invalidateSelection();
    this.onPageTurnsChanged?.(unavailable);
    try {
      const section = book.section(destination.spineIndex);
      if (!section?.href || !section.url) return false;
      const original = searchText(await book.document(section.url));
      if (
        !valid() ||
        original.text.slice(destination.offset, destination.offset + destination.text.length) !==
          destination.text
      )
        return false;
      await rendition.display(section.index);
      if (!valid()) return false;
      if (this.continuous) await this.scrollSettled();
      if (!valid()) return false;
      const contents = sectionContents(rendition, destination.spineIndex);
      const mapped = contents && searchText(contents.document);
      const point = mapped?.point(destination.offset);
      if (
        !contents ||
        !point ||
        mapped?.text.slice(destination.offset, destination.offset + destination.text.length) !==
          destination.text
      )
        return false;
      this.jumpedEntryId = undefined;
      this.reflowAnchor = undefined;
      await this.displayPoint(contents, point, valid);
      if (!valid()) return false;
      await this.refreshPageTurns();
      if (!valid()) return false;
      await this.publishLocation(valid);
      if (!valid()) return false;
      const last = mapped?.point(destination.offset + destination.text.length - 1);
      if (last) {
        const match = point.cloneRange();
        match.setEnd(last.startContainer, last.startOffset + 1);
        this.markSearchMatch(contents.document, match);
      }
      return true;
    } catch {
      return false;
    } finally {
      this.turnPending = false;
      if (!this.disposed) await this.refreshPageTurns();
      if (!this.disposed) await this.applySkippedPresentation();
    }
  }

  private bookmarkSection(index: number) {
    const saved = this.bookmarkSections.get(index);
    if (saved) return saved;
    const book = this.book;
    const section = book?.section(index);
    const result = (async () => {
      if (!book || !section?.url || this.disposed) return null;
      try {
        // Original archive document, unaffected by injected appearance or iframe/blob URLs.
        const document = await book.document(section.url);
        if (this.disposed || !document?.documentElement) return null;
        const source = new XMLSerializer().serializeToString(document.documentElement);
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
        if (this.disposed) return null;
        return {
          contentKey: [...new Uint8Array(digest)]
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join(""),
          text: readableText(document)
            .replace(/\s+/gu, " ")
            .replace(/\p{Cc}/gu, "")
            .trim(),
        };
      } catch {
        return null;
      }
    })();
    this.bookmarkSections.set(index, result);
    // A failed read is retryable.
    void result.then((value) => {
      if (!value) this.bookmarkSections.delete(index);
    });
    return result;
  }

  async captureBookmark(): Promise<ReaderBookmarkPlace | null> {
    if (!this.ready || this.disposed || this.turnPending) return null;
    const point = await this.displayedLocator();
    if (!point || this.disposed) return null;
    const section = await this.bookmarkSection(point.locator.spineIndex);
    if (!section || this.disposed || this.turnPending || !point.locator.sectionKey) return null;
    // The excerpt starts at the page's first displayed character, else at the text fraction.
    const pageStart = point.pageStart;
    const shown =
      pageStart?.spineIndex === point.locator.spineIndex
        ? readableText(pageStart.document)
            .slice(readableText(pageStart.document, pageStart).length)
            .replace(/\s+/gu, " ")
            .replace(/\p{Cc}/gu, "")
            .trim()
        : "";
    const text = [...(shown || section.text)];
    const start = shown ? 0 : Math.floor(point.locator.progress * text.length);
    return {
      locator: {
        ...point.locator,
        sectionKey: point.locator.sectionKey,
        contentKey: section.contentKey,
      },
      excerpt: text
        .slice(start, start + 160)
        .join("")
        .trim(),
    };
  }

  async captureNote(): Promise<NotePassage | null> {
    if (!this.ready || this.disposed || this.turnPending || !this.rendition || !this.book)
      return null;
    const displayed = this.rendition.getContents();
    for (const contents of displayed) {
      const document = contents.document;
      const selection = document?.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed || contents.sectionIndex === undefined)
        continue;
      const range = selection.getRangeAt(0).cloneRange();
      if (!document.body?.contains(range.commonAncestorContainer)) continue;
      const passage = notePassage(range);
      const progress = textProgress(document, range.startContainer, range.startOffset);
      const section = this.book.section(contents.sectionIndex);
      if (!passage || progress === null || !section?.href) return null;
      const revision = this.locationRevision;
      const original = await this.bookmarkSection(contents.sectionIndex);
      const current = document.getSelection();
      const currentRange = current?.rangeCount ? current.getRangeAt(0) : null;
      if (
        !original ||
        this.disposed ||
        this.turnPending ||
        revision !== this.locationRevision ||
        !currentRange ||
        current?.isCollapsed ||
        currentRange.startContainer !== range.startContainer ||
        currentRange.startOffset !== range.startOffset ||
        currentRange.endContainer !== range.endContainer ||
        currentRange.endOffset !== range.endOffset ||
        notePassage(currentRange) !== passage ||
        !(this.rendition?.getContents() ?? []).some((item) => item.document === document)
      )
        return null;
      return {
        passage,
        locator: {
          spineIndex: contents.sectionIndex,
          sectionKey: sectionKey(section.href),
          progress,
          contentKey: original.contentKey,
        },
      };
    }
    return null;
  }

  async goToBookmark(value: ReaderBookmarkLocator): Promise<boolean> {
    if (this.ownWork) await this.layoutSettled();
    const locator = normalizeBookmarkLocator(value);
    const rendition = this.rendition;
    const book = this.book;
    if (!locator || !rendition || !book || !this.ready || this.disposed || this.turnPending)
      return false;
    this.turnPending = true;
    this.onPageTurnsChanged?.(unavailable);
    try {
      const section = book.section(locator.spineIndex);
      if (!section?.href || sectionKey(section.href) !== locator.sectionKey) return false;
      const original = await this.bookmarkSection(locator.spineIndex);
      if (!original || original.contentKey !== locator.contentKey || this.disposed) return false;
      this.jumpedEntryId = undefined;
      this.reflowAnchor = undefined;
      if (!(await this.restore(rendition, book, locator, true)) || this.disposed) return false;
      await this.refreshPageTurns();
      await this.publishLocation();
      return !this.disposed;
    } catch {
      return false;
    } finally {
      this.turnPending = false;
      if (!this.disposed) await this.refreshPageTurns();
      if (!this.disposed) await this.applySkippedPresentation();
    }
  }

  async goToOffset(offset: number): Promise<boolean> {
    const counts = this.progressCounts;
    return this.goToLocator(counts && offsetLocator(counts, offset));
  }

  async goToPosition(value: ReaderLocator): Promise<boolean> {
    return this.goToLocator(normalizeReaderLocator(value));
  }

  private async goToLocator(locator: ReaderLocator | null | undefined): Promise<boolean> {
    if (this.ownWork) await this.layoutSettled();
    const rendition = this.rendition;
    const book = this.book;
    if (!locator || !rendition || !book || !this.ready || this.disposed || this.turnPending)
      return false;
    this.turnPending = true;
    this.onPageTurnsChanged?.(unavailable);
    try {
      this.jumpedEntryId = undefined;
      this.reflowAnchor = undefined;
      if (!(await this.restore(rendition, book, locator)) || this.disposed) return false;
      await this.refreshPageTurns();
      await this.publishLocation();
      return !this.disposed;
    } catch {
      return false;
    } finally {
      this.turnPending = false;
      if (!this.disposed) await this.refreshPageTurns();
      if (!this.disposed) await this.applySkippedPresentation();
    }
  }

  async goToContentsEntry(entryId: string): Promise<boolean> {
    const destination = this.destinations.get(entryId);
    return destination ? this.goToDestination(destination, entryId) : false;
  }

  setLinkHandler(handler: ((destination: string) => void) | undefined): void {
    this.linkHandler = handler;
  }

  goToLink(destination: string): Promise<boolean> {
    return this.goToDestination(destination);
  }

  /**
   * A link to another place in the book jumps there as a contents entry does, so that a chapter
   * or VN view, showing only part of the book, shows the part that holds it.
   */
  private followInBook(path: string): void {
    const destination = this.book?.relative(path);
    if (!destination) return;
    if (this.linkHandler) this.linkHandler(destination);
    else void this.goToDestination(destination);
  }

  private async goToDestination(destination: string, entryId?: string): Promise<boolean> {
    if (this.ownWork) await this.layoutSettled();
    const rendition = this.rendition;
    if (!rendition || this.disposed || this.turnPending) return false;
    this.turnPending = true;
    this.jumpedEntryId = undefined;
    this.reflowAnchor = undefined;
    this.onPageTurnsChanged?.(unavailable);
    try {
      const section = this.book?.section(destination);
      if (!section) return false;
      // A continuous book shows every section already and scrolls to the fragment itself.
      await rendition.display(this.continuous ? destination.split("#")[0] : destination);
      if (this.disposed) return false;
      if (this.continuous) await this.scrollSettled();
      if (this.disposed) return false;
      const fragment = destination.split("#")[1];
      if (fragment) {
        const id = decodeURIComponent(fragment);
        const shown = rendition.getContents();
        // A continuous book shows several sections, which can share IDs.
        const contents =
          shown.find(
            (item) => item.sectionIndex === section.index && item.document?.getElementById(id),
          ) ?? shown.find((item) => item.document?.getElementById(id));
        const anchor = contents?.document.getElementById(id);
        if (contents && anchor) {
          const range = contents.document.createRange();
          range.selectNodeContents(anchor);
          range.collapse(true);
          if (this.continuous && !anchor.textContent?.trim())
            await this.scrollToPoint(contents, anchor);
          else await this.displayPoint(contents, range);
        } else if (this.continuous && section.index !== undefined) {
          // A fragment the section lacks opens the section's start, where the count puts it.
          if (!(await this.showSectionStart(rendition, section.index))) return false;
        }
        if (this.disposed) return false;
      } else if (this.continuous && section.index !== undefined) {
        if (!(await this.showSectionStart(rendition, section.index)) || this.disposed) return false;
      }
      await this.refreshPageTurns();
      // The chosen entry stays current even when another entry shares its position.
      this.jumpedEntryId = entryId;
      await this.publishLocation();
      return true;
    } catch {
      return false;
    } finally {
      this.turnPending = false;
      if (!this.disposed) await this.refreshPageTurns();
      if (!this.disposed) await this.applySkippedPresentation();
    }
  }

  async setPresentation(presentation: ReaderPresentation): Promise<void> {
    const rendition = this.rendition;
    const book = this.book;
    this.requestedVn = presentation.viewMode === "vn";
    const next = this.normalize(presentation);
    if (!rendition || !book || !this.ready || this.disposed) return;
    const request = ++this.presentationRequests;
    if (next.viewMode !== "paginated" && next.writingMode === undefined && this.host) {
      await this.readBookAxis(book, this.host);
      // A change made during the read is newer: it is the one applied.
      if (this.disposed || request !== this.presentationRequests) return;
    }
    // A host reflow is the adapter's own work, so the hook cannot wait for it. The
    // latest choice made meanwhile is applied when it ends.
    if (this.turnPending) {
      this.skippedPresentation = presentation;
      return;
    }
    this.skippedPresentation = undefined;
    if (sameLayout(next, this.presentation)) {
      if (sameStyle(next, this.presentation)) {
        await this.refreshPageTurns();
        return;
      }
      // A blur or recoloring changes no layout, so the book stays where it is and
      // publishes nothing.
      this.presentation = next;
      this.restyleSections(book, rendition);
      this.registerContentDocuments();
      this.updateVnReveal();
      await this.refreshPageTurns();
      return;
    }
    this.turnPending = true;
    this.invalidateSelection();
    this.onPageTurnsChanged?.(unavailable);
    try {
      // Repeated changes return to the same point rather than to each reflowed page's
      // first character, which would creep backwards with every larger size or spacing.
      // While a resize settles, the last settled point is the one to keep.
      const anchor =
        this.reflowAnchor ??
        (this.reflowPending() ? this.settledAnchor : undefined) ??
        (await this.displayedAnchor());
      if (this.disposed) return;
      const marginChanged = next.sideMargin !== this.presentation.sideMargin;
      const heightChanged = next.maxHeight !== this.presentation.maxHeight;
      const widthChanged = next.maxWidth !== this.presentation.maxWidth;
      const pagesChanged = next.pageLayout !== this.presentation.pageLayout;
      const modeChanged = next.writingMode !== this.presentation.writingMode;
      const viewChanged = next.viewMode !== this.presentation.viewMode;
      const groupsChanged = next.vnParagraphs !== this.presentation.vnParagraphs;
      // Continuous and chapter views share one view.
      const engineChanged =
        (next.viewMode === "paginated") !== (this.presentation.viewMode === "paginated");
      // A new writing mode or view renders the section afresh; read which one is
      // shown first.
      const shownIndex =
        modeChanged || engineChanged
          ? (anchor?.spineIndex ?? rendition.currentLocation()?.start.index)
          : undefined;
      if (this.disposed) return;
      if (next.vnParagraphs !== this.presentation.vnParagraphs) {
        this.vnStarts = undefined;
        this.foundVnStarts = undefined;
      }
      this.vnReveal.clear();
      // Only what is in view is laid out again at once.
      if (!engineChanged && !modeChanged) this.scroll?.discard();
      this.presentation = next;
      this.continuous = next.viewMode !== "paginated";
      this.chapterView = next.viewMode === "semi-continuous" || this.vnView;
      // A VN group is measured again after any reflow, as its size and centering change.
      if (viewChanged || groupsChanged || this.vnView) {
        // The chapter is found again at the reading point; until then the book shows whole.
        this.shownChapter = undefined;
        this.applyChapterBounds();
      }
      const fonts = next.fontPair ? keepFontFiles(fontPairFaces(next.fontPair)) : undefined;
      if (fonts) {
        await fonts;
        if (this.disposed) return;
      }
      const displayed = this.restyleSections(book, rendition);
      this.registerContentDocuments();
      await Promise.all(displayed.map((contents) => waitForReaderFonts(contents.document, next)));
      if (this.disposed) return;
      for (const contents of displayed) this.fitDropCaps(contents);
      // Every section shown now names this pair's files: those of a pair left are let go.
      releaseFontFiles(next.fontPair ? fontPairFaces(next.fontPair) : "");
      const host = this.host;
      // A maximum text width makes the host as wide as its pages and their margins, so
      // margins, pages shown and the writing mode can move it too.
      const hostWidth = host?.style.getPropertyValue("--reader-max-width");
      this.applyHostHeight();
      const hostMoved = !!host && host.style.getPropertyValue("--reader-max-width") !== hostWidth;
      // Images fit the reading area the host now has, not the one they were styled for.
      for (const contents of displayed)
        this.styleSectionDocument(contents.document, contents.sectionIndex);
      if (engineChanged && host) {
        const shown = this.renderAgain(book, host);
        if (shownIndex !== undefined) {
          await shown.display(shownIndex);
          if (this.disposed) return;
        }
        if (!anchor && this.continuous && shownIndex !== undefined)
          await this.showSectionStart(shown, shownIndex);
        if (this.disposed) return;
      } else if (modeChanged) {
        // A section takes its axis from its root's writing mode as it is laid out first, so
        // show the section again, in the new page direction.
        rendition.clear();
        // A continuous book leaving or entering the vertical mode is measured again, without
        // or with its side inset and scrolling along its new axis, before its sections show.
        const insetChanged = this.applyHostInset();
        const axisChanged = this.followScrollAxis();
        if (insetChanged || axisChanged || heightChanged || hostMoved) this.layOutAgain();
        this.followWritingMode();
        if (shownIndex !== undefined) {
          await rendition.display(shownIndex);
          if (this.disposed) return;
        }
      } else {
        // Horizontal pages take their margins from the gap between their columns, and a
        // continuous vertical book from the host's sides. A max height resizes the host.
        if (marginChanged || heightChanged || widthChanged || pagesChanged) {
          this.applyPageLayout();
          this.applyHostInset();
          this.layOutAgain();
          await this.matchImageSpread();
          if (this.disposed) return;
        }
        // Pages are counted again at once, before the text reports its new size.
        if (this.scroll) this.scroll.measureAgain();
        else for (const contents of displayed) contents.resizeCheck();
      }
      // The book already follows the host's new height, so its observer has nothing to do.
      if ((heightChanged || widthChanged || pagesChanged || hostMoved) && host)
        this.anchoredSize = hostSize(host);
      if (anchor) await this.displayAnchor(this.rendition ?? rendition, book, anchor);
      if (this.disposed) return;
      if (this.chapterView && this.shownChapter === undefined) await this.showReadingChapter();
      if (this.disposed) return;
      await this.refreshPageTurns();
      await this.publishLocation();
    } finally {
      this.turnPending = false;
      if (!this.disposed) await this.refreshPageTurns();
    }
    await this.applySkippedPresentation();
  }

  /** Apply the latest presentation requested while the book was being laid out. */
  private async applySkippedPresentation(): Promise<void> {
    const skipped = this.skippedPresentation;
    this.skippedPresentation = undefined;
    if (skipped && !this.disposed) await this.setPresentation(skipped);
  }

  /**
   * Style every section loaded so far, whose markup is shown again when revisited, and
   * every displayed one, with the current presentation. Returns the displayed sections.
   */
  private restyleSections(book: EpubBook, rendition: BookView): SectionFrame[] {
    const shown = this.sectionPresentation();
    for (const { document, index } of book.sections()) {
      if (!document) continue;
      this.blurDocument(document, index);
      applyPresentation(document, shown);
      this.furiganaDocument(document, index);
      this.styleSectionDocument(document, index);
      applyBookStyles(document, this.styleRules.get(document), shown);
    }
    // Sections laid out ahead are laid out again, in the new style.
    this.pages?.discardKept();
    const displayed = rendition.getContents();
    for (const contents of displayed) this.restyleContents(book, contents, shown);
    return displayed;
  }

  /** Set a displayed section's dropped capitals over whole lines, once its fonts are in. */
  private fitDropCaps(contents: SectionFrame): void {
    if (!this.fixedLayout)
      fitDropCaps(contents.document, this.sectionPresentation().lineHeight !== undefined);
  }

  private restyleContents(
    book: EpubBook,
    contents: SectionFrame,
    shown: NormalizedPresentation,
  ): void {
    applyPresentation(contents.document, shown);
    this.furiganaDocument(contents.document, contents.sectionIndex);
    this.blurDocument(contents.document, contents.sectionIndex);
    this.styleSectionDocument(contents.document, contents.sectionIndex);
    // A displayed document is serialized from its section's, which holds the rules.
    const own = book.section(contents.sectionIndex)?.document;
    const rules = this.styleRules.get(contents.document) ?? (own && this.styleRules.get(own));
    applyBookStyles(contents.document, rules, shown);
  }

  /**
   * A section's markup is read as its frame starts loading, which can be before a presentation
   * change that it finishes loading after. It would keep the old presentation, so it is styled
   * again as it shows and measured again, unless the caller measures it next. Its images are
   * sized again for the displayed document, whose side padding the section's own document
   * lacks; only a changed presentation restyles it whole.
   */
  private restyleIfStale(contents: SectionFrame | undefined, measure = true): void {
    const book = this.book;
    const root = contents?.document?.documentElement;
    if (!book || !contents || !root || this.disposed) return;
    const shown = this.sectionPresentation();
    const imageStyle = contents.document.querySelector(`style[${CONTINUOUS_IMAGE_STYLE}]`);
    const previousImageRule = imageStyle?.textContent;
    const previousPageRule = contents.document.querySelector(
      "style[data-komori-page-image-width]",
    )?.textContent;
    const previousFitRule = contents.document.querySelector(
      "style[data-komori-page-image-fit]",
    )?.textContent;
    this.styleSectionDocument(contents.document, contents.sectionIndex);
    const stale = root.getAttribute(PRESENTATION_ATTRIBUTE) !== presentationKey(shown);
    if (
      !stale &&
      previousImageRule ===
        contents.document.querySelector(`style[${CONTINUOUS_IMAGE_STYLE}]`)?.textContent &&
      previousPageRule ===
        contents.document.querySelector("style[data-komori-page-image-width]")?.textContent &&
      previousFitRule ===
        contents.document.querySelector("style[data-komori-page-image-fit]")?.textContent
    )
      return;
    if (stale) {
      this.restyleContents(book, contents, shown);
      this.fitDropCaps(contents);
    }
    if (measure) contents.resizeCheck();
  }

  /** Size a section's images and show VN's pointer for the current presentation. */
  private styleSectionDocument(document: Document, index?: number): void {
    this.sizeContinuousImages(document, index);
    applyVnCursor(document, this.vnView && !this.fixedLayout);
  }

  /**
   * A continuous book's reading area, its size read once until it resizes. Each section
   * reads it as it is styled, and reading it just after another section was resized would
   * lay the whole book out again.
   */
  private readingArea(element: HTMLElement): { clientWidth: number; clientHeight: number } {
    if (this.areaSize?.element === element) return this.areaSize;
    const measure = () =>
      (this.areaSize = {
        element,
        clientWidth: element.clientWidth,
        clientHeight: element.clientHeight,
      });
    if (typeof ResizeObserver === "undefined") return element;
    if (this.areaObserver?.element !== element) {
      this.areaObserver?.observer.disconnect();
      // The observer reports a resize after layout, when reading the size costs nothing.
      const observer = new ResizeObserver(() => {
        if (this.areaSize?.element === element) measure();
      });
      observer.observe(element);
      this.areaObserver = { element, observer };
    }
    return measure();
  }

  /** A continuous section may be many screens tall, but its images fit one reading area. */
  private sizeContinuousImages(document: Document, index?: number): void {
    const element = this.scrollContainer ?? this.rendition?.container ?? this.host;
    const area = element && (this.continuous ? this.readingArea(element) : element);
    applyContinuousImageSizing(
      document,
      this.continuous && !this.fixedLayout ? area?.clientWidth : undefined,
      this.continuous && !this.fixedLayout ? area?.clientHeight : undefined,
    );
    // Images fit inside the chosen margins of a horizontal page, not the page's whole width.
    const pages = this.pages;
    const layout = pages?.layout;
    const width =
      layout &&
      !this.fixedLayout &&
      pages.settings.axis === "horizontal" &&
      this.presentation.sideMargin !== undefined
        ? pageInnerWidth(layout)
        : undefined;
    if (!this.fixedLayout) {
      const horizontal = !document.documentElement.style.writingMode.startsWith("vertical");
      // An image page with no partner, such as the cover, is alone on its spread, so it
      // centers on the whole spread rather than on its first page beside a blank one.
      const alone =
        index !== undefined &&
        index >= 0 &&
        this.presentation.pageLayout === "double" &&
        pages?.settings.axis === "horizontal" &&
        pages.layout.divisor === 2 &&
        this.imagePartner(index) === undefined;
      fitBookImagePage(
        document,
        horizontal
          ? this.continuous
            ? area?.clientWidth
            : ((alone ? layout?.delta : layout?.pageWidth) ?? area?.clientWidth)
          : !this.continuous
            ? area?.clientWidth
            : undefined,
        !this.continuous ? layout?.height : horizontal ? area?.clientHeight : undefined,
        !this.continuous,
        // Semi-continuous view clears two em before a chapter's first section.
        this.continuous && this.chapterView && !this.vnView
          ? 2 * (this.presentation.fontSize ?? readerFontSize.default)
          : 0,
      );
    }
    let style = document.querySelector("style[data-komori-page-image-width]");
    if (!width || width <= 0) {
      style?.remove();
      return;
    }
    const rule = `:root body img, :root body svg { max-width: ${width}px !important; }`;
    if (style?.textContent === rule) return;
    if (!style) {
      style = document.createElementNS(XHTML_NAMESPACE, "style");
      style.setAttribute("data-komori-page-image-width", "");
      (document.head ?? document.documentElement).append(style);
    }
    style.textContent = rule;
  }

  /**
   * How each section is styled. A continuous book scrolls along one axis, so every
   * section's root takes the book's mode, and a vertical book's left and right margins lie
   * at the reading area's sides rather than at each section's ends.
   */
  private sectionPresentation(): NormalizedPresentation {
    const shown =
      this.continuous && this.presentation.writingMode === undefined
        ? {
            ...this.presentation,
            rootWritingMode: this.bookVertical ? ("vertical" as const) : ("horizontal" as const),
          }
        : this.presentation;
    return this.scrollsHorizontally() ? { ...shown, sideMargin: undefined } : shown;
  }

  /** The chosen writing mode, or the vertical mode a continuous vertical book keeps. */
  private displayedMode(): ReaderWritingMode | undefined {
    return (
      this.presentation.writingMode ??
      (this.continuous && this.bookVertical ? "vertical" : undefined)
    );
  }

  /** Whether the book scrolls horizontally, as a continuous vertical book does. */
  private scrollsHorizontally(): boolean {
    return this.continuous && this.displayedMode() === "vertical";
  }

  /**
   * A continuous vertical book keeps its margin on the left and right of the reading
   * area, where its text scrolls in and out, up to a quarter of its width. The automatic
   * margin is the one at the sides of a vertical page. The Reader's stylesheet pads
   * the host by the inset. Returns whether the inset changed.
   */
  private applyHostInset(): boolean {
    const style = this.host?.style;
    if (!style) return false;
    this.areaSize = undefined;
    const margin = this.presentation.sideMargin ?? VERTICAL_PAGE_MARGIN;
    const inset = this.scrollsHorizontally() ? `${margin}px` : "";
    if (style.getPropertyValue(SIDE_INSET) === inset) return false;
    if (inset) style.setProperty(SIDE_INSET, inset);
    else style.removeProperty(SIDE_INSET);
    return true;
  }

  /**
   * A chosen max height caps the host's height, which the Reader's stylesheet centers in
   * the reading area, so its pages or columns are laid out no taller than it.
   */
  private applyHostHeight(): void {
    const style = this.host?.style;
    if (!style) return;
    // The reading area is measured again after the host changes, before its observer reports it.
    this.areaSize = undefined;
    const { maxHeight } = this.presentation;
    const width = this.presentation.maxWidth;
    const { gap, pages } = this.pageColumns();
    if (width === undefined) style.removeProperty("--reader-max-width");
    else style.setProperty("--reader-max-width", `${(width + gap) * pages}px`);
    const height = maxHeight === undefined ? "" : `${maxHeight}px`;
    if (style.getPropertyValue(MAX_HEIGHT) === height) return;
    if (height) style.setProperty(MAX_HEIGHT, height);
    else style.removeProperty(MAX_HEIGHT);
  }

  /** The reading area's width, each page's margins, and how many pages it shows side by side. */
  private pageColumns(): { availableWidth: number; gap: number; pages: 1 | 2 } {
    const width = this.presentation.maxWidth;
    // Each page is its text and its margins.
    const gap = 2 * (this.presentation.sideMargin ?? 20);
    const availableWidth = this.host?.parentElement?.clientWidth || this.pages?.area.width || 800;
    const pages =
      !this.continuous &&
      this.displayedMode() !== "vertical" &&
      this.presentation.pageLayout === "double" &&
      availableWidth >= MIN_SPREAD_WIDTH &&
      (width === undefined || (width + gap) * 2 >= MIN_SPREAD_WIDTH)
        ? 2
        : 1;
    return { availableWidth, gap, pages };
  }

  /** The width each page's text takes now: the max width, unless the reading area is narrower. */
  readingTextWidth(): number | null {
    if (!this.host?.parentElement?.clientWidth) return null;
    const { availableWidth, gap, pages } = this.pageColumns();
    const fits = Math.floor(availableWidth / pages - gap);
    return Math.max(0, Math.min(this.presentation.maxWidth ?? fits, fits));
  }

  /** Show two pages or one, as the reader chose, without changing the page being read. */
  private applyPageLayout(): void {
    const pages = this.pages;
    if (!pages || !this.presentation.pageLayout) return;
    pages.layout.spread =
      this.presentation.pageLayout === "double" && pages.settings.axis !== "vertical";
    this.applyHostHeight();
  }

  /** Lay the book out again at the host's size. */
  private layOutAgain(): void {
    this.areaSize = undefined;
    this.rendition?.updateLayout();
  }

  /** Show the page holding a reflow's reading point, which later reflows keep too. */
  private async displayAnchor(rendition: BookView, book: EpubBook, anchor: ReflowAnchor) {
    this.reflowAnchor = anchor;
    // A continuous book may have its target beyond the loaded viewport after a
    // view change or reflow. Bring that section on screen before aligning its
    // saved character; otherwise an unloaded iframe silently leaves the old point.
    if (this.continuous && book.section(anchor.spineIndex)) {
      if (!this.scroll?.views.all().some((view) => view.section.index === anchor.spineIndex))
        await rendition.display(anchor.spineIndex);
      if (this.disposed || !(await this.showSectionStart(rendition, anchor.spineIndex))) return;
    }
    const contents = sectionContents(rendition, anchor.spineIndex);
    const point =
      contents &&
      (anchorPoint(contents, anchor) ?? pointAtProgress(contents.document, anchor.progress));
    if (contents && point) {
      await this.displayPoint(contents, point);
    }
  }

  /** Follow the host's size once it settles, such as after the Reader's sidebar is pinned. */
  private observeHost(host: HTMLElement): void {
    this.anchoredSize = hostSize(host);
    void this.displayedAnchor().then((anchor) => {
      this.settledAnchor ??= anchor;
    });
    if (typeof ResizeObserver === "undefined") return;
    this.hostObserver = new ResizeObserver(() => {
      if (this.readerScrolled) this.settleScrollNow();
      this.scheduleHostSize();
    });
    this.hostObserver.observe(host);
    // A fitted single page may keep its size while its container becomes large
    // enough for a spread again. Follow the container as well as the host.
    if (host.parentElement) this.hostObserver.observe(host.parentElement);
  }

  private scheduleHostSize(): void {
    clearTimeout(this.hostSizeTimer);
    this.hostSizeTimer = setTimeout(() => void this.followHostSize(), HOST_SIZE_SETTLE_MS);
  }

  /** The host's size changed since the book was last laid out for it. */
  private reflowPending(): boolean {
    const host = this.host;
    const anchored = this.anchoredSize;
    if (!host || !anchored) return false;
    const size = hostSize(host);
    return size.width !== anchored.width || size.height !== anchored.height;
  }

  /**
   * When the host's size changes, by a window resize or by the Reader's own layout, lay the
   * book out at the new size and show the page holding the last settled page's first
   * character, like a presentation change. That point is kept from before the change.
   */
  private async followHostSize(): Promise<void> {
    const rendition = this.rendition;
    const book = this.book;
    const host = this.host;
    const anchored = this.anchoredSize;
    if (!rendition || !book || !host || !anchored || !this.ready || this.disposed) return;
    this.applyHostHeight();
    if (!this.reflowPending()) return;
    if (this.turnPending) {
      this.scheduleHostSize();
      return;
    }
    this.invalidateSelection();
    this.turnPending = true;
    this.ownWork = true;
    this.onPageTurnsChanged?.(unavailable);
    this.notifyLayout(true);
    try {
      const anchor = this.reflowAnchor ?? this.settledAnchor;
      this.anchoredSize = hostSize(host);
      this.restyleSections(book, rendition);
      this.layOutAgain();
      await this.matchImageSpread();
      if (this.disposed) return;
      if (anchor) await this.displayAnchor(rendition, book, anchor);
      if (this.disposed) return;
      await this.refreshPageTurns();
      await this.publishLocation();
    } finally {
      this.turnPending = false;
      this.ownWork = false;
      this.notifyLayout(false);
      if (!this.disposed) await this.refreshPageTurns();
    }
    await this.applySkippedPresentation();
  }

  /**
   * The book's font-weight and text-indent rules that apply to a section document, from
   * its stylesheets and style elements in document order. A stylesheet that cannot be
   * read adds none.
   */
  private async collectStyleRules(
    book: EpubBook,
    document: Document,
    sectionUrl?: string,
  ): Promise<StyleRule[]> {
    const sources = Array.from(document.querySelectorAll("link, style")).filter(
      (element) =>
        !element.hasAttribute(FONT_WEIGHT_STYLE) &&
        !element.hasAttribute(PARAGRAPH_INDENT_STYLE) &&
        !element.hasAttribute(LINE_HEIGHT_ATTRIBUTE) &&
        !element.hasAttribute(SIDE_MARGIN_STYLE) &&
        !element.hasAttribute(CENTER_IMAGES_STYLE) &&
        !element.hasAttribute(CENTER_HEADINGS_STYLE),
    );
    // A link counts as a stylesheet that imports the linked one.
    const roots = sources.map((element): Stylesheet => {
      if (element.localName === "style")
        return ownStylesheet(element.textContent ?? "", sectionUrl);
      const href = element.getAttribute("href");
      const rel = element.getAttribute("rel")?.toLowerCase().split(/\s+/) ?? [];
      const path = href && sectionUrl ? archivePath(href, sectionUrl) : undefined;
      if (!path || !rel.includes("stylesheet")) return { imports: [], rules: [] };
      return { imports: [{ path, media: "" }], rules: [] };
    });
    // Every stylesheet the section reaches is read first; reading one never waits on
    // another's imports, so stylesheets that import each other cannot wait on each other.
    const sheets = new Map<string, Stylesheet | undefined>();
    const load = async (imports: readonly string[]): Promise<void> => {
      await Promise.all(
        imports.map(async (path) => {
          if (sheets.has(path)) return;
          sheets.set(path, undefined);
          const sheet = await this.stylesheetAt(book, path);
          sheets.set(path, sheet);
          if (sheet) await load(sheet.imports.map((entry) => entry.path));
        }),
      );
    };
    await load(roots.flatMap((root) => root.imports.map((entry) => entry.path)));
    // One cycle set for the collection holds the stylesheets being expanded: one that
    // imports itself, directly or not, adds nothing the second time. A stylesheet imported
    // twice comes at both places, so stylesheets that each import the next twice would grow
    // without end: past the depth and the budget, the rest of the book's CSS adds nothing.
    const expanding = new Set<string>();
    let budget = MAX_STYLE_EXPANSION;
    const expand = (sheet: Stylesheet, depth: number): StyleRule[] => {
      const rules: StyleRule[] = [];
      for (const { path, media } of sheet.imports) {
        if (budget <= 0) return rules;
        for (const rule of expandAt(path, depth + 1))
          rules.push(
            media ? { ...rule, conditions: [`@media ${media}`, ...rule.conditions] } : rule,
          );
      }
      const own = sheet.rules.slice(0, Math.max(0, budget));
      budget -= own.length;
      for (const rule of own) rules.push(rule);
      return rules;
    };
    const expandAt = (path: string, depth: number): StyleRule[] => {
      const sheet = sheets.get(path);
      if (!sheet || expanding.has(path) || depth > MAX_IMPORT_DEPTH || budget <= 0) return [];
      budget -= 1;
      expanding.add(path);
      try {
        return expand(sheet, depth);
      } finally {
        expanding.delete(path);
      }
    };
    return roots.flatMap((root) => expand(root, 0));
  }

  /**
   * Centers the drawn content of heading images that leave blank space on one side,
   * measured from the archive before the section is laid out. An image that cannot be
   * read or measured keeps its content where it is.
   */
  private async centerHeadingInk(
    book: EpubBook,
    images: readonly Element[],
    sectionUrl: string | undefined,
  ): Promise<void> {
    await Promise.all(
      images.map(async (image) => {
        const src = image.getAttribute("src");
        const path = src && sectionUrl ? archivePath(src, sectionUrl) : undefined;
        if (!path) return;
        let shift = this.inkShifts.get(path);
        if (!shift) {
          shift = book
            .blob(path)
            .then(imageInkShift)
            .catch(() => undefined);
          this.inkShifts.set(path, shift);
        }
        const measured = await shift;
        if (measured && !this.disposed) applyInkShift(image, measured);
      }),
    );
  }

  /** One of the book's stylesheets, read and parsed once from the archive. */
  private stylesheetAt(book: EpubBook, path: string): Promise<Stylesheet | undefined> {
    let sheet = this.stylesheets.get(path);
    if (!sheet) {
      sheet = book
        .text(path)
        .then((text) => ownStylesheet(text, path))
        .catch(() => undefined);
      this.stylesheets.set(path, sheet);
    }
    return sheet;
  }

  /** A continuous book scrolls along the axis of its displayed mode. Whether it changed. */
  private followScrollAxis(): boolean {
    const axis = this.scrollsHorizontally() ? "horizontal" : "vertical";
    if (!this.scroll || this.scroll.settings.axis === axis) return false;
    this.scroll.updateAxis(axis);
    return true;
  }

  /**
   * Reads the book's axis from its first text section, once, unless it is already known.
   * Every caller meanwhile waits for the same read.
   */
  private readBookAxis(book: EpubBook, host: HTMLElement, signal?: AbortSignal): Promise<void> {
    if (this.bookAxisRead) return this.bookAxisReading ?? Promise.resolve();
    this.bookAxisRead = true;
    this.bookAxisReading = firstTextSectionVertical(
      book,
      host,
      signal ?? new AbortController().signal,
    ).then(
      (vertical) => {
        this.bookVertical = vertical;
      },
      () => undefined,
    );
    return this.bookAxisReading;
  }

  /**
   * The page progression and forward arrow of the displayed writing mode: a chosen
   * horizontal mode reads left to right, a chosen vertical one right to left, and
   * otherwise the book's own apply. A paginated section that sets itself right to left
   * is read right to left in either horizontal mode, as its columns run. Pages are laid
   * out again, unless the view is about to lay the section out and place it itself.
   */
  private followWritingMode(relayout = true): void {
    const mode = this.displayedMode();
    const rtl = this.sectionRtl && mode !== "vertical";
    this.forwardArrow = rtl
      ? "ArrowLeft"
      : mode === "horizontal"
        ? "ArrowRight"
        : mode === "vertical"
          ? "ArrowLeft"
          : this.bookForwardArrow;
    const direction = rtl
      ? "rtl"
      : mode === "horizontal"
        ? "ltr"
        : mode === "vertical"
          ? "rtl"
          : this.bookDirection;
    if (this.rendition?.settings.direction === direction) return;
    this.scroll?.direction(direction);
    this.pages?.direction(direction, relayout);
  }

  /** The section that shares a spread with an image-only section, in the current layout. */
  private imagePartner(index: number): number | undefined {
    const { pages } = this;
    if (!pages || this.fixedLayout || this.presentation.pageLayout !== "double") return undefined;
    if (pages.settings.axis === "vertical" || pages.layout.divisor < 2) return undefined;
    return this.imageSpreads.get(index);
  }

  /**
   * Show image pages paired or alone as the layout now has them, after the spread
   * changes or the pairs are found. Only a page that has to change is shown again.
   */
  private async matchImageSpread(): Promise<void> {
    const { pages } = this;
    if (!pages || !this.imageSpreads.size || this.fixedLayout || this.disposed) return;
    const views = pages.views.all();
    const first = views[0]?.section.index;
    if (first === undefined) return;
    const partner = this.imagePartner(first);
    const expected = partner === undefined ? [first] : [first, partner].sort((a, b) => a - b);
    const shown = views.map((view) => view.section.index).sort((a, b) => a - b);
    // A section of text shown on its own is as it should be.
    if (partner === undefined && views.length === 1) return;
    if (expected.length === shown.length && expected.every((index, i) => index === shown[i]))
      return;
    if (!this.book?.section(expected[0])) return;
    pages.clear();
    await pages.display(expected[0]);
  }

  private releaseScrolling(): void {
    this.scrollContainer?.removeEventListener("scroll", this.onScroll);
    this.scrollContainer = undefined;
    this.scrollExtent?.disconnect();
    this.scrollExtent = undefined;
    this.areaObserver?.observer.disconnect();
    this.areaObserver = undefined;
    this.areaSize = undefined;
    clearTimeout(this.scrollTimer);
    this.scrollTimer = undefined;
    this.notifyScroll();
  }

  private notifyScroll = () => {
    for (const listener of this.scrollWatchers) listener();
  };

  watchLayout(listener: (layingOut: boolean) => void): () => void {
    this.layoutWatchers.add(listener);
    return () => this.layoutWatchers.delete(listener);
  }

  private notifyLayout(layingOut: boolean): void {
    for (const listener of this.layoutWatchers) listener(layingOut);
  }

  watchScroll(listener: () => void): () => void {
    this.scrollWatchers.add(listener);
    return () => this.scrollWatchers.delete(listener);
  }

  scrollMetrics(): ReaderScrollMetrics | null {
    if (!this.continuous || !this.ready || this.disposed) return null;
    const { scroll } = this;
    const container = scroll?.container;
    if (!container) return null;
    if (scroll.settings.axis !== "horizontal")
      return {
        axis: "vertical",
        reversed: false,
        position: container.scrollTop,
        length: Math.max(0, container.scrollHeight - container.clientHeight),
        visible: container.clientHeight,
      };
    return {
      axis: "horizontal",
      reversed: this.scroll?.settings.direction === "rtl",
      // A right-to-left book scrolls from 0 to negative offsets.
      position: Math.abs(container.scrollLeft),
      length: Math.max(0, container.scrollWidth - container.clientWidth),
      visible: container.clientWidth,
    };
  }

  scrollToPosition(position: number): void {
    const metrics = this.scrollMetrics();
    const container = this.rendition?.container;
    if (!metrics || !container || this.turnPending) return;
    if (!Number.isFinite(position)) return;
    const target = Math.min(metrics.length, Math.max(0, position));
    this.readerScrolled = true;
    if (metrics.axis === "vertical") container.scrollTop = target;
    else container.scrollLeft = metrics.reversed ? -target : target;
  }

  private onScroll = () => {
    this.notifyScroll();
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = undefined;
      void this.settleScroll();
    }, SCROLL_SETTLE_MS);
  };

  settlePosition(): void {
    if (this.reflowPending()) return;
    // A continuous turn still settling has scrolled already: the book closes where it shows.
    if (this.scrolledTurn && this.ready && !this.disposed) {
      const settled = this.continuousPosition();
      if (settled) this.publishScroll(settled);
      return;
    }
    this.settleScrollNow();
  }

  /**
   * Publishes a scroll that has not settled yet where it is now, as when the host's size
   * starts to change while the reader is scrolling: the reflow keeps the settled reading
   * point, which must not be the one from before that scroll. The Reader's own scrolls, as while a book opens, keep the point they are placing.
   */
  private settleScrollNow(): void {
    if (this.scrollTimer === undefined || !this.continuous || !this.ready || this.disposed) return;
    if (this.turnPending) return;
    const settled = this.continuousPosition();
    if (settled) this.publishScroll(settled);
  }

  /** Publishes a continuous place at once, as the settle would; that settle then finds it published. */
  private publishScroll(settled: DisplayedPosition): void {
    if (
      this.published?.spineIndex === settled.locator.spineIndex &&
      this.published.progress === settled.locator.progress
    )
      return;
    this.jumpedEntryId = undefined;
    this.reflowAnchor = undefined;
    this.readerScrolled = false;
    this.progressRevision++;
    this.settledAnchor = anchorAt(settled);
    this.published = { spineIndex: settled.locator.spineIndex, progress: settled.locator.progress };
    this.onLocationChanged?.(settled.locator);
    this.publishProgress(settled);
  }

  /**
   * Once a continuous book stops scrolling, its first character in view is the reading
   * point: it is published like a turn's, unless it is the one already published, as
   * when it stays in view while a section around it takes its length. A navigation publishes its
   * own point.
   */
  private async settleScroll(): Promise<void> {
    const rendition = this.rendition;
    const book = this.book;
    if (!rendition || !book || !this.continuous || !this.ready || this.disposed) return;
    if (this.turnPending) return;
    // Until the host's size is followed, the view is where the last layout left it,
    // and the reading point is the one kept from before, which that reflow publishes.
    if (this.reflowPending()) return;
    const settled = this.continuousPosition();
    const kept =
      settled &&
      this.published?.spineIndex === settled.locator.spineIndex &&
      this.published.progress === settled.locator.progress;
    if (settled && !kept) {
      this.jumpedEntryId = undefined;
      this.reflowAnchor = undefined;
      await this.publishLocation();
    }
    await this.refreshPageTurns();
  }

  scrollBy(distance: number): boolean {
    if (!this.continuous || !this.ready || this.disposed) return true;
    if (this.turnPending || !Number.isFinite(distance)) return true;
    // Reading on at a chapter's end, or back at its start, turns to the next chapter.
    if (distance && this.atChapterEdge(distance > 0 ? "advance" : "retreat")) return false;
    this.readerScrolled = true;
    this.scrollReading(distance);
    return true;
  }

  chapterEdge(direction: "advance" | "retreat"): boolean {
    if (!this.continuous || !this.ready || this.disposed) return false;
    if (this.turnPending) return false;
    return this.atChapterEdge(direction);
  }

  /** Scroll a continuous book by a distance along its reading order. */
  private scrollReading(distance: number): void {
    const { scroll } = this;
    const container = scroll?.container;
    if (!container || !distance) return;
    if (scroll.settings.axis !== "horizontal") container.scrollTop += distance;
    else if (this.scroll?.settings.direction === "rtl") container.scrollLeft -= distance;
    else container.scrollLeft += distance;
  }

  /** Wait for the sections around the reading area to be laid out after a scroll. */
  private async scrollSettled(): Promise<void> {
    // A section that never finishes loading must not hold the Reader.
    await settledWithin(this.scroll?.settle());
  }

  /**
   * Scroll a continuous book so a point of a displayed section begins the reading area,
   * again once the sections around it are laid out, which can move it.
   */
  private async scrollToPoint(
    contents: SectionFrame,
    point: Range | Element,
    valid: () => boolean = () => !this.disposed,
  ): Promise<void> {
    if (!valid()) return;
    if (this.chapterView) {
      await this.showChapterOf(contents, point);
      if (!valid()) return;
      // A chapter's start shows from the start of its scroll, so a heading whose first
      // character is smaller than the rest shows whole.
      if (this.atChapterStart(contents, point)) {
        this.scrollToChapterEdge("start");
        await this.scrollSettled();
        if (!valid()) return;
        this.applyChapterBounds();
        this.scrollToChapterEdge("start");
        return;
      }
    }
    this.alignPoint(contents, point);
    for (let pass = 0; pass < 2; pass++) {
      await this.scrollSettled();
      if (!valid()) return;
      if (this.chapterView) this.applyChapterBounds();
      if (this.alignPoint(contents, point) < 1) return;
    }
  }

  /** Scroll so the point's line begins the reading area; the distance scrolled. */
  private alignPoint(contents: SectionFrame, point: Range | Element): number {
    const container = this.rendition?.container;
    const frame = contents.document.defaultView?.frameElement;
    const box =
      frame &&
      ((point as Element).nodeType === Node.ELEMENT_NODE
        ? (point as Element).getBoundingClientRect()
        : pointRect(point as Range));
    if (!container || !frame || !box) return 0;
    const span = this.blockSpan();
    const [start] = span(pageBox(frame.getBoundingClientRect(), box));
    const distance = start - span(container.getBoundingClientRect())[0];
    this.scrollReading(distance);
    return Math.abs(distance);
  }

  /** Scroll a continuous book to the start of a displayed section. */
  private async showSectionStart(rendition: BookView, spineIndex: number): Promise<boolean> {
    // The section loads once it is in view, and may move as those before it do.
    for (let pass = 0; pass < 3; pass++) {
      const { scroll } = this;
      const container = scroll?.container;
      const view = scroll?.views.all().find((item) => item.section.index === spineIndex);
      if (container && view) {
        const span = this.blockSpan();
        this.scrollReading(
          span(view.element.getBoundingClientRect())[0] -
            span(container.getBoundingClientRect())[0],
        );
        await this.scrollSettled();
      }
      const contents = sectionContents(rendition, spineIndex);
      const body = contents?.document.body;
      if (contents && body) {
        const start = contents.document.createRange();
        start.selectNodeContents(body);
        start.collapse(true);
        await this.scrollToPoint(contents, start);
        return true;
      }
      if (!view || this.disposed) return false;
    }
    return false;
  }

  /**
   * A rectangle's extent along a continuous book's reading order, in viewport pixels:
   * down for horizontal text, and leftwards for vertical text read right to left.
   */
  private blockSpan(): BlockSpan {
    const { axis, direction } = this.scroll?.settings ?? {};
    const rtl = direction === "rtl";
    if (axis !== "horizontal") return (rect) => [rect.top, rect.bottom];
    return rtl ? (rect) => [-rect.right, -rect.left] : (rect) => [rect.left, rect.right];
  }

  /**
   * The reading point of a continuous book: its first character (or image) at least
   * half in view, in reading order across the displayed sections, and the point just
   * after its last one. With nothing in view, the first character after it. A chapter
   * view shows nothing outside its chapter, even where its reading area goes beyond it.
   */
  private continuousPosition(): DisplayedPosition | undefined {
    const { scroll } = this;
    const container = scroll?.container;
    let views = (scroll?.views.all() ?? []).filter(
      (view) => !this.collapsedViews.has(view.element),
    );
    if (!container || !views.length) return undefined;
    const span = this.blockSpan();
    let area = span(container.getBoundingClientRect());
    if (this.chapterView && this.shownChapter !== undefined) {
      const first = views[0].element;
      const last = views[views.length - 1].element;
      area = [
        Math.max(area[0], span(first.getBoundingClientRect())[0] + this.clippedStart(first)),
        Math.min(area[1], span(last.getBoundingClientRect())[1]),
      ];
    }
    const [from] = area;
    views = views.slice(
      firstIndex(views, (view) => span(view.element.getBoundingClientRect())[1] > from),
    );
    let pageStart: PagePoint | undefined;
    let pageEnd: PagePoint | undefined;
    for (const view of views) {
      const document = view.contents?.document;
      const frame = document?.defaultView?.frameElement;
      if (!document?.body || !frame) {
        // The text in view is unknown until the sections there load.
        const [start, end] = span(view.element.getBoundingClientRect());
        if (pageStart && start >= area[1]) break;
        if (end > start) return undefined;
        continue;
      }
      const [, end] = span(frame.getBoundingClientRect());
      if (end <= area[0]) continue;
      const found = viewportEdges(document, frame.getBoundingClientRect(), area, span);
      const spineIndex = view.section.index;
      if (found.first && !pageStart) pageStart = { spineIndex, document, ...found.first };
      if (found.last) pageEnd = { spineIndex, document, ...found.last };
      if (found.beyond) break;
    }
    if (!pageStart) return undefined;
    const section = this.book?.section(pageStart.spineIndex);
    if (!section?.href) return undefined;
    const progress =
      continuousTextProgress(pageStart.document, pageStart.node, pageStart.offset) ?? 0;
    return {
      locator: {
        spineIndex: pageStart.spineIndex,
        sectionKey: sectionKey(section.href),
        progress: Math.min(1, Math.max(0, progress)),
      },
      atEnd: this.continuousEdges().atEnd,
      pageStart,
      pageEnd,
    };
  }

  /**
   * Whether a continuous book shows its first section's start, or its last one's end: in
   * a chapter view, whether it shows its first chapter's start or its last chapter's end.
   */
  private continuousEdges(): { atStart: boolean; atEnd: boolean } {
    if (this.chapterView && this.shownChapter !== undefined) {
      const { atStart, atEnd } = this.scrollEdges();
      return {
        atStart: atStart && this.shownChapter === 0 && !this.chaptersBefore,
        atEnd: atEnd && this.shownChapter === this.chapters.length - 1,
      };
    }
    const { scroll } = this;
    const container = scroll?.container;
    const views = scroll?.views.displayed() ?? [];
    const first = views[0];
    const last = views.at(-1);
    if (!container || !first || !last) return { atStart: true, atEnd: true };
    const span = this.blockSpan();
    const area = span(container.getBoundingClientRect());
    return {
      atStart:
        !first.section.prev() && span(first.element.getBoundingClientRect())[0] >= area[0] - 1,
      atEnd: !last.section.next() && span(last.element.getBoundingClientRect())[1] <= area[1] + 1,
    };
  }

  /** Whether a continuous book is scrolled to its start or its end. */
  private scrollEdges(): { atStart: boolean; atEnd: boolean } {
    const { scroll } = this;
    const container = scroll?.container;
    if (!container) return { atStart: true, atEnd: true };
    const horizontal = scroll.settings.axis === "horizontal";
    // A right-to-left book scrolls from 0 to negative offsets.
    const position = horizontal ? Math.abs(container.scrollLeft) : container.scrollTop;
    const length = horizontal
      ? container.scrollWidth - container.clientWidth
      : container.scrollHeight - container.clientHeight;
    return { atStart: position <= 1, atEnd: position >= length - 1 };
  }

  /** Scroll a continuous book to its start or its end. */
  private scrollToChapterEdge(edge: "start" | "end"): void {
    const { scroll } = this;
    const container = scroll?.container;
    if (!container) return;
    if (scroll.settings.axis !== "horizontal") {
      container.scrollTop = edge === "start" ? 0 : container.scrollHeight - container.clientHeight;
      return;
    }
    const length = container.scrollWidth - container.clientWidth;
    const rtl = this.scroll?.settings.direction === "rtl";
    container.scrollLeft = edge === "start" ? 0 : rtl ? -length : length;
  }

  /**
   * Whether a chapter view is scrolled to its chapter's end, reading on, or its start,
   * reading back, and another chapter follows or precedes it.
   */
  private atChapterEdge(direction: "advance" | "retreat"): boolean {
    const shown = this.shownChapter;
    if (!this.chapterView || shown === undefined || this.chaptersLocal) return false;
    const { atStart, atEnd } = this.scrollEdges();
    return direction === "advance"
      ? atEnd && shown + 1 < this.chapters.length
      : atStart && shown > 0;
  }

  /**
   * Where a chapter view's chapters begin, in reading order: at the book's start and at
   * each navigable contents destination in a linear section, as in book progress. A
   * missing anchor begins its chapter at its section's start. Starts with no counted text
   * between them share one chapter, which begins at the first of them, and a start with
   * no counted text after it begins none. Without destinations, each linear section with
   * counted text begins a chapter. The text is read from each section's document.
   */
  private async findChapterStarts(book: EpubBook): Promise<ChapterStart[]> {
    const sections = book.sections();
    const fragments = this.chapterFragments(book);
    // The book-wide count reads every section once for both.
    const measures = await this.bookMeasures(book);
    if (this.disposed) return [];
    if (!measures) throw new Error("The book's sections were not read");
    const candidates: Array<ChapterStart & { offset: number; raw: number }> = [];
    let total = 0;
    for (const [index, section] of sections.entries()) {
      if (!section.linear) continue;
      if (!candidates.length) candidates.push({ spineIndex: index, offset: 0, raw: -1 });
      const measured = measures.sections[index];
      // An unreadable section was measured with no text and no anchors.
      if (!measured) continue;
      const length = measured.length.characters;
      if (!fragments.size && length > 0)
        candidates.push({ spineIndex: index, offset: total, raw: 0 });
      for (const fragment of fragments.get(index) ?? []) {
        const anchor = measured.anchors.get(fragment);
        if (!anchor) continue;
        candidates.push({
          spineIndex: index,
          anchorId: anchor.id,
          offset: total + Math.min(anchor.units.characters, length),
          raw: anchor.raw,
        });
      }
      total += length;
    }
    candidates.sort((a, b) => a.offset - b.offset || a.spineIndex - b.spineIndex || a.raw - b.raw);
    const starts: ChapterStart[] = [];
    let previous: number | undefined;
    for (const { spineIndex, anchorId, offset } of candidates) {
      if (previous !== undefined && (offset === previous || offset >= total)) continue;
      previous = offset;
      starts.push(anchorId === undefined ? { spineIndex } : { spineIndex, anchorId });
    }
    return starts;
  }

  /** VN groups restart at section boundaries and authored chapter destinations. */
  private async findVnStarts(book: EpubBook): Promise<ChapterStart[]> {
    const sections = book.sections();
    // The book-wide count reads every section once, and finds each one's groups as it does.
    await this.bookMeasures(book);
    const read = this.vnGroupsRead;
    const shared =
      read && read.paragraphs === this.presentation.vnParagraphs ? read.starts : undefined;
    const starts: ChapterStart[] = [];
    for (const [spineIndex, section] of sections.entries()) {
      if (this.disposed) return [];
      if (!section.linear) continue;
      // Preflight bounds book bytes; derived navigation is capped on its own. Past the cap a
      // section shows whole, as one too large to group does, with the same notice.
      if (starts.length >= VN_GROUP_LIMIT) {
        starts.push({ spineIndex });
        continue;
      }
      let found = shared?.get(spineIndex);
      if (!found) {
        const document = await this.sectionDocument(book, section);
        if (this.disposed) return [];
        found = this.vnSectionStarts(book, section, spineIndex, document);
      }
      starts.push(...(starts.length + found.length > VN_GROUP_LIMIT ? [{ spineIndex }] : found));
    }
    return starts;
  }

  /** A linear section's VN groups, or the section as one group when it has none to show. */
  private vnSectionStarts(
    book: EpubBook,
    section: EpubSection,
    spineIndex: number,
    document: Document | undefined,
  ): ChapterStart[] {
    const blocks = document ? this.blocks(document) : [];
    const anchors = document
      ? [...this.destinations.values()].flatMap((destination) => {
          if (book.section(destination) !== section) return [];
          const fragment = destination.split("#")[1] ?? "";
          let id = fragment;
          try {
            id = decodeURIComponent(fragment);
          } catch {
            // A malformed escape is looked up as written.
          }
          const anchor = id ? document.getElementById(id) : null;
          return anchor ? [anchor] : [];
        })
      : [];
    const groups = vnGroupStarts(blocks, this.presentation.vnParagraphs, anchors);
    return groups.length
      ? groups.map((blockIndex) => ({ spineIndex, blockIndex }))
      : [{ spineIndex }];
  }

  /** A spine section's document: the one shown, or one read for it; none if unreadable. */
  private async sectionDocument(
    book: EpubBook,
    section: EpubSection,
  ): Promise<Document | undefined> {
    if (section.document?.body) return section.document;
    return book.document(section.url).catch(() => undefined);
  }

  /** The fragments of the contents destinations in each linear section, by spine index. */
  private chapterFragments(book: EpubBook): Map<number, Set<string>> {
    const fragments = new Map<number, Set<string>>();
    for (const destination of this.destinations.values()) {
      const section = book.section(destination);
      if (!section?.linear) continue;
      const { index } = section;
      if (!fragments.has(index)) fragments.set(index, new Set());
      fragments.get(index)?.add(destination.split("#")[1] ?? "");
    }
    return fragments;
  }

  /**
   * Where the chapters of semi-continuous view begin, found once per book in the
   * background. A search that fails is made again when next asked for.
   */
  private sectionChapterList(book: EpubBook): Promise<ChapterStart[]> {
    if (!this.chapterStarts) {
      const found = this.findChapterStarts(book);
      this.chapterStarts = found;
      found.then(
        (starts) => {
          if (this.chapterStarts === found) this.foundChapterStarts = starts;
        },
        () => {
          if (this.chapterStarts === found) this.chapterStarts = undefined;
        },
      );
    }
    return this.chapterStarts;
  }

  /** Where the chapters of the chapter view shown begin, found once per book. */
  private chapterList(book: EpubBook): Promise<ChapterStart[]> {
    if (!this.vnView) return this.sectionChapterList(book);
    if (!this.vnStarts) {
      const found = this.findVnStarts(book);
      this.vnStarts = found;
      found.then(
        (starts) => {
          if (this.vnStarts === found) this.foundVnStarts = starts;
        },
        () => {
          if (this.vnStarts === found) this.vnStarts = undefined;
        },
      );
    }
    return this.vnStarts;
  }

  /** The chapter view's chapter starts, once the whole book's have been found. */
  private foundChapters(): ChapterStart[] | undefined {
    return this.vnView ? this.foundVnStarts : this.foundChapterStarts;
  }

  /**
   * The chapters around a linear section, found from it and the sections next to it, so a
   * chapter view shows before the whole book is read: in semi-continuous view, the chapter
   * starts of the last section at or before it that a chapter starts in, and of the first
   * one after it; in VN view, the section's groups and the next section's first. Sections
   * between those are taken to hold text, as nearly all do. In semi-continuous view a
   * section outside the linear reading order, as a note a link leads to, takes those of the
   * linear section before it (or the first one), as the whole book's chapters place it: a
   * long book's opening cannot wait for those, which are read only once it shows. Undefined
   * for a section outside the linear reading order in VN view, or a book without one.
   */
  private async localChapters(
    book: EpubBook,
    spineIndex: number,
  ): Promise<{ starts: ChapterStart[]; before: boolean } | undefined> {
    const sections = book.sections();
    const linear = [...sections.keys()].filter((index) => sections[index].linear);
    const own = !!sections[spineIndex]?.linear;
    if (!sections[spineIndex] || !linear.length || (!own && this.vnView)) return undefined;
    let position = linear.indexOf(spineIndex);
    if (!own) {
      position = 0;
      for (const [at, index] of linear.entries()) if (index < spineIndex) position = at;
    }
    const documents = new Map<number, Document | undefined>();
    const read = async (index: number) => {
      if (!documents.has(index))
        documents.set(index, await this.sectionDocument(book, sections[index]));
      return documents.get(index);
    };
    if (this.vnView) {
      const own = this.vnSectionStarts(
        book,
        sections[spineIndex],
        spineIndex,
        await read(spineIndex),
      );
      const after = linear[position + 1];
      const next =
        after === undefined
          ? []
          : this.vnSectionStarts(book, sections[after], after, await read(after)).slice(0, 1);
      return this.disposed ? undefined : { starts: [...own, ...next], before: position > 0 };
    }
    const fragments = this.chapterFragments(book);
    const length = async (index: number) => {
      const document = await read(index);
      return document?.body ? countUnits(readableText(document), "characters") : 0;
    };
    // Chapters start in sections with destinations or, without any, in those with text.
    const startsIn = async (index: number) =>
      fragments.size ? fragments.has(index) : (await length(index)) > 0;
    let first = position;
    while (first > 0 && !(await startsIn(linear[first]))) first--;
    let after = position + 1;
    while (after < linear.length && !(await startsIn(linear[after]))) after++;
    if (this.disposed) return undefined;
    const candidates: Array<ChapterStart & { offset: number; raw: number }> = [];
    if (first === 0) candidates.push({ spineIndex: linear[0], offset: 0, raw: -1 });
    let total = 0;
    for (const index of after < linear.length ? [linear[first], linear[after]] : [linear[first]]) {
      const document = await read(index);
      const counted = await length(index);
      if (document?.body && !fragments.size && counted > 0)
        candidates.push({ spineIndex: index, offset: total, raw: 0 });
      for (const fragment of document?.body ? (fragments.get(index) ?? []) : []) {
        const anchor = anchorPosition(document!, fragment);
        candidates.push({
          spineIndex: index,
          anchorId: anchor.id,
          offset: total + Math.min(anchor.units.characters, counted),
          raw: anchor.raw,
        });
      }
      total += counted + 1;
    }
    if (this.disposed) return undefined;
    candidates.sort((a, b) => a.offset - b.offset || a.spineIndex - b.spineIndex || a.raw - b.raw);
    const starts: ChapterStart[] = [];
    let previous: number | undefined;
    for (const { spineIndex: index, anchorId, offset } of candidates) {
      if (offset === previous) continue;
      previous = offset;
      starts.push(anchorId === undefined ? { spineIndex: index } : { spineIndex: index, anchorId });
    }
    return { starts, before: first > 0 };
  }

  /**
   * Take the whole book's chapters in place of those found around the section a chapter
   * view opened at, keeping the chapter shown and, in semi-continuous view, the text in
   * view in its place.
   */
  private adoptChapters(starts: ChapterStart[] | undefined): void {
    if (!starts || !this.chaptersLocal || this.disposed || !this.chapterView) return;
    if (starts !== this.foundChapters()) return;
    const same = (a?: ChapterStart, b?: ChapterStart) =>
      !!a &&
      !!b &&
      a.spineIndex === b.spineIndex &&
      a.anchorId === b.anchorId &&
      a.blockIndex === b.blockIndex;
    const shown = this.shownChapter;
    const start = shown === undefined ? undefined : this.chapters[shown];
    const end = shown === undefined ? undefined : this.chapters[shown + 1];
    let index = starts.findIndex((candidate) => same(candidate, start));
    const kept = index >= 0 && (end ? same(starts[index + 1], end) : index === starts.length - 1);
    if (index < 0 && start)
      index = Math.max(
        0,
        firstIndex(starts, (candidate) => candidate.spineIndex > start.spineIndex) - 1,
      );
    // The whole book's chapter can begin or end elsewhere, as where a picture with its own
    // contents entry comes just before it. In semi-continuous view, the first character in
    // view and where its section begins, while the chapter is still laid out as it was.
    const reading =
      kept || shown === undefined || this.vnView ? undefined : this.continuousPosition()?.pageStart;
    const span = this.blockSpan();
    const element =
      reading &&
      this.scroll?.views.all().find((view) => view.section.index === reading.spineIndex)?.element;
    const before = element && span(element.getBoundingClientRect())[0];
    if (reading) {
      const point = reading.document.createRange();
      point.setStart(reading.node, reading.offset);
      point.collapse(true);
      index = chapterAt(starts, reading.spineIndex, reading.document, point) ?? index;
    }
    this.chapters = starts;
    this.chaptersLocal = false;
    this.chaptersBefore = false;
    if (shown !== undefined) this.shownChapter = Math.max(0, index);
    if (!kept && shown !== undefined) {
      this.applyChapterBounds();
      // The text in view keeps its place.
      if (element && before !== undefined)
        this.scrollReading(span(element.getBoundingClientRect())[0] - before);
      this.scroll?.rest();
    }
    void this.refreshPageTurns();
  }

  /** Show the chapter holding a point of a displayed section, in a chapter view. */
  private async showChapterOf(contents: SectionFrame, point: Range | Element): Promise<void> {
    const book = this.book;
    if (!book || contents.sectionIndex === undefined) return;
    // The chapters around the section show first; the whole book's follow once found.
    // A book read quickly opens with all its chapters; a long one, with those around it.
    if (!this.foundChapters() && !this.ready && this.measuresKnown())
      await settledWithin(this.chapterList(book), LOCAL_CHAPTERS_AFTER_MS);
    if (this.disposed) return;
    let chapters = this.foundChapters();
    let local: { starts: ChapterStart[]; before: boolean } | undefined;
    if (!chapters) {
      local = await this.localChapters(book, contents.sectionIndex);
      chapters = this.foundChapters() ?? local?.starts ?? (await this.chapterList(book));
    }
    if (this.disposed || !this.chapterView) return;
    this.chaptersLocal = chapters === local?.starts;
    this.chaptersBefore = this.chaptersLocal && !!local?.before;
    if (this.chaptersLocal)
      void this.chapterList(book).then(
        (starts) => this.adoptChapters(starts),
        () => undefined,
      );
    this.chapters = chapters;
    this.vnReveal.clear();
    this.shownChapter = chapterAt(this.chapters, contents.sectionIndex, contents.document, point);
    this.applyChapterBounds();
    // The Reader scrolls to the point itself.
  }

  /** Show the chapter of the first character in view and keep that character in view. */
  private async showReadingChapter(): Promise<void> {
    const rendition = this.rendition;
    const start = this.continuousPosition()?.pageStart;
    const contents = rendition && start && sectionContents(rendition, start.spineIndex);
    if (!start || !contents || contents.document !== start.document) return;
    const point = start.document.createRange();
    point.setStart(start.node, start.offset);
    point.collapse(true);
    await this.scrollToPoint(contents, point);
  }

  /**
   * Show only the chapter a chapter view shows: collapse the sections outside it, and clip
   * the sections it begins or ends within at the contents destinations there. Without a
   * shown chapter, every section shows whole.
   */
  private applyChapterBounds(): void {
    const views = this.scroll?.views.all() ?? [];
    // Measure every clip before changing any.
    const clips = views.map((view) => this.chapterClip(view));
    views.forEach((view, index) => this.setClip(view.element, clips[index]));
    // A VN group's text is masked before it first paints, never shown whole for a moment.
    if (this.vnView && this.ready) this.updateVnReveal();
  }

  /**
   * How a section shows in the shown chapter: not at all, or from a distance along the
   * reading order to another. A section where the chapter begins or ends at an anchor
   * stays collapsed until it is rendered and the anchor can be measured.
   */
  private chapterClip(view: ScrolledSection): ChapterClip | undefined {
    const shown = this.shownChapter;
    const start = shown === undefined ? undefined : this.chapters[shown];
    if (!this.chapterView || shown === undefined || !start) return undefined;
    const end = this.chapters[shown + 1];
    const index = view.section.index;
    if (index < start.spineIndex || (end && index > end.spineIndex)) return "collapsed";
    // A VN group never crosses a section, even where the next one begins after some space.
    if (this.vnView && index !== start.spineIndex) return "collapsed";
    const sliced =
      index === start.spineIndex && (start.anchorId !== undefined || start.blockIndex !== undefined)
        ? this.sliceOffset(view, start)
        : 0;
    // Furigana standing out before a VN group's first line show with it.
    const ink = typeof sliced === "number" ? this.vnInkStart(view, start) : undefined;
    const from = ink === undefined || typeof sliced !== "number" ? sliced : Math.min(sliced, ink);
    const to =
      end && index === end.spineIndex
        ? end.anchorId === undefined && end.blockIndex === undefined
          ? 0
          : (this.vnGroupEnd(view, start, end) ?? this.sliceOffset(view, end))
        : (this.vnGroupEnd(view, start, end) ?? Infinity);
    if (typeof from !== "number" || typeof to !== "number" || to <= from) return "collapsed";
    return {
      from,
      to,
      lead: this.vnView
        ? this.vnLead(view, from, to)
        : index === start.spineIndex
          ? (this.presentation.fontSize ?? readerFontSize.default) * 2
          : 0,
      across: this.vnAcross(view, start, end),
    };
  }

  /**
   * How far a VN group narrower than the reading area moves across the reading order so
   * that it shows centered there too: horizontally in horizontal text, vertically in
   * vertical text. Its lines keep their authored alignment to one another, and a group as
   * wide as the area barely moves. Zero outside VN or before the section is rendered.
   */
  private vnAcross(
    view: ScrolledSection,
    start: ChapterStart,
    end: ChapterStart | undefined,
  ): number {
    const document = view.contents?.document;
    const frame = document?.defaultView?.frameElement;
    const container = this.rendition?.container;
    if (
      !this.vnView ||
      start.blockIndex === undefined ||
      start.spineIndex !== view.section.index ||
      !document ||
      !frame ||
      !container
    )
      return 0;
    const blocks = this.blocks(document);
    const last =
      end?.spineIndex === start.spineIndex && end.blockIndex !== undefined
        ? end.blockIndex
        : blocks.length;
    const across = this.acrossSpan();
    const range = document.createRange();
    let low = Infinity;
    let high = -Infinity;
    for (const block of blocks.slice(start.blockIndex, last)) {
      range.selectNodeContents(block.element);
      for (const box of range.getClientRects()) {
        if (!box.width && !box.height) continue;
        const [boxStart, boxEnd] = across(box);
        low = Math.min(low, boxStart);
        high = Math.max(high, boxEnd);
      }
    }
    if (!(high > low)) return 0;
    // Where the frame starts before the move already made, so measuring again keeps it.
    const frameStart = across(frame.getBoundingClientRect())[0] - this.acrossMove(view.element);
    const [areaStart, areaEnd] = across(container.getBoundingClientRect());
    const move = Math.round((areaStart + areaEnd) / 2 - frameStart - (low + high) / 2);
    return Math.abs(move) < 2 ? 0 : move;
  }

  /** A box's extent across the reading order: horizontal for horizontal text. */
  private acrossSpan(): BlockSpan {
    return this.rendition?.settings?.axis === "horizontal"
      ? (rect) => [rect.top, rect.bottom]
      : (rect) => [rect.left, rect.right];
  }

  /** The style property a VN group moves across the reading order with. */
  private acrossProperty(): "margin-top" | "margin-left" {
    return this.rendition?.settings?.axis === "horizontal" ? "margin-top" : "margin-left";
  }

  /** How far a section was moved across the reading order to center its VN group. */
  private acrossMove(element: HTMLElement): number {
    return parseFloat(element.style.getPropertyValue(this.acrossProperty())) || 0;
  }

  /**
   * Where a VN group's first block's text, ruby and images begin along the reading order,
   * never before the section's start. Undefined outside VN or before it is rendered.
   */
  private vnInkStart(view: ScrolledSection, start: ChapterStart): number | undefined {
    const document = view.contents?.document;
    const frame = document?.defaultView?.frameElement;
    if (!this.vnView || start.blockIndex === undefined || !document || !frame) return undefined;
    const first = this.blocks(document)[start.blockIndex];
    if (!first) return undefined;
    const range = document.createRange();
    range.selectNodeContents(first.element);
    const origin = frame.getBoundingClientRect();
    const span = this.blockSpan();
    const starts = [...range.getClientRects()]
      .filter((box) => box.width || box.height)
      .map((box) => span(pageBox(origin, box))[0] - span(origin)[0]);
    return starts.length ? Math.max(0, Math.floor(Math.min(...starts))) : undefined;
  }

  /**
   * Where a VN group's last block ends along the reading order, so that blank paragraphs
   * and margins after it, and the next group's ruby, never show with it. Undefined outside
   * VN or before the section is rendered.
   */
  private vnGroupEnd(
    view: ScrolledSection,
    start: ChapterStart,
    end: ChapterStart | undefined,
  ): number | undefined {
    const document = view.contents?.document;
    const frame = document?.defaultView?.frameElement;
    if (
      !this.vnView ||
      start.blockIndex === undefined ||
      start.spineIndex !== view.section.index ||
      !document ||
      !frame
    )
      return undefined;
    const blocks = this.blocks(document);
    const last =
      blocks[(end?.spineIndex === start.spineIndex ? end.blockIndex! : blocks.length) - 1];
    if (!last) return undefined;
    const range = document.createRange();
    range.selectNodeContents(last.element);
    let text: Node | null = null;
    const walker = document.createTreeWalker(last.element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) text = node;
    if (text) range.setEnd(text, (text as Text).data.length);
    const origin = frame.getBoundingClientRect();
    const span = this.blockSpan();
    const ends = [...range.getClientRects()]
      .filter((box) => box.width || box.height)
      .map((box) => span(pageBox(origin, box))[1] - span(origin)[0]);
    return ends.length ? Math.ceil(Math.max(...ends)) : undefined;
  }

  /**
   * How far a VN group shorter than the reading area begins along the reading order, so
   * that it shows centered: vertically in horizontal text, horizontally in vertical text.
   */
  private vnLead(view: ScrolledSection, from: number, to: number): number {
    const frame = view.contents?.document?.defaultView?.frameElement;
    const container = this.rendition?.container;
    if (!this.vnView || !frame || !container) return 0;
    const span = this.blockSpan();
    const [start, end] = span(frame.getBoundingClientRect());
    const [areaStart, areaEnd] = span(container.getBoundingClientRect());
    const shown = Math.min(to, end - start) - from;
    return Math.max(0, Math.floor((areaEnd - areaStart - shown) / 2));
  }

  /**
   * Collapse a section to nothing along the reading order, or clip what lies before and
   * after its part of the chapter. The part before lies beyond the scroll's start, where
   * it cannot be reached, or under a clip path once a VN lead centers the part; the part
   * after is cut off by the section's own overflow.
   */
  private setClip(element: HTMLElement, clip: ChapterClip | undefined): void {
    const horizontal = this.rendition?.settings?.axis === "horizontal";
    const rtl = this.scroll?.settings.direction === "rtl";
    const extent = horizontal ? "max-width" : "max-height";
    const margin = horizontal ? (rtl ? "margin-right" : "margin-left") : "margin-top";
    const values = new Map<string, string>();
    if (clip === "collapsed") values.set(extent, "0px");
    else if (clip) {
      const offset = clip.lead - clip.from;
      if (offset) values.set(margin, `${offset}px`);
      // A lead brings what is clipped before the chapter/group back into view; hide it there.
      if (clip.lead > 0 && clip.from > 0)
        values.set(
          "clip-path",
          horizontal
            ? rtl
              ? `inset(0px ${clip.from}px 0px 0px)`
              : `inset(0px 0px 0px ${clip.from}px)`
            : `inset(${clip.from}px 0px 0px 0px)`,
        );
      if (Number.isFinite(clip.to)) values.set(extent, `${clip.to}px`);
      if (clip.across) values.set(this.acrossProperty(), `${clip.across}px`);
    }
    for (const property of CHAPTER_CLIP_PROPERTIES) {
      const value = values.get(property) ?? "";
      if (element.style.getPropertyValue(property) === value) continue;
      if (value) element.style.setProperty(property, value, "important");
      else element.style.removeProperty(property);
    }
    if (clip === "collapsed") this.collapsedViews.add(element);
    else this.collapsedViews.delete(element);
    // A section's view never scrolls itself, but a selection handle dragged past its clip
    // scrolls it, bringing text outside the chapter or VN group into view and selecting it.
    if (clip && !this.pinnedViews.has(element)) {
      this.pinnedViews.add(element);
      element.addEventListener(
        "scroll",
        () => {
          const clipped = CHAPTER_CLIP_PROPERTIES.some((property) =>
            element.style.getPropertyValue(property),
          );
          if (clipped && (element.scrollLeft || element.scrollTop)) element.scrollTo(0, 0);
        },
        { passive: true },
      );
    }
    if (clip && clip !== "collapsed" && clip.from > 0) this.clippedStarts.set(element, clip.from);
    else this.clippedStarts.delete(element);
  }

  /** How much of a section is clipped before the shown chapter. */
  private clippedStart(element: Element): number {
    return this.clippedStarts.get(element) ?? 0;
  }

  /**
   * How far along the reading order a rendered section's element with an ID begins: at
   * its first character or, without text, its element box, as contents jumps align it,
   * or at its own box where that begins first, as a heading's line does when its first
   * character is smaller than the rest. Null when the section has no such element;
   * undefined until the section is rendered.
   */
  private sliceOffset(view: ScrolledSection, start: ChapterStart): number | null | undefined {
    const document = view.contents?.document;
    const frame = document?.defaultView?.frameElement;
    if (!document?.body || !frame) return undefined;
    const anchor = sliceAnchor(start, document, this.blocks(document));
    if (!anchor) return null;
    const point = document.createRange();
    point.selectNodeContents(anchor);
    point.collapse(true);
    const origin = frame.getBoundingClientRect();
    const span = this.blockSpan();
    // A heading's ruby can stand outside both its base character and block box.
    const ruby = Array.from(anchor.querySelectorAll("rt"), (element) =>
      element.getBoundingClientRect(),
    );
    const starts = [pointRect(point), anchor.getBoundingClientRect(), ...ruby]
      .filter((box) => box && (box.width || box.height))
      .map((box) => span(pageBox(origin, box!))[0] - span(origin)[0]);
    return starts.length ? Math.max(0, Math.min(...starts)) : 0;
  }

  /** Whether a point of a displayed section begins the shown chapter, with no text before it. */
  private atChapterStart(contents: SectionFrame, point: Range | Element): boolean {
    const start = this.shownChapter === undefined ? undefined : this.chapters[this.shownChapter];
    const document = contents.document;
    if (!start || start.spineIndex !== contents.sectionIndex || !document.body) return false;
    const before = document.createRange();
    const anchor = sliceAnchor(start, document, this.blocks(document));
    if (anchor?.parentNode) before.setStartBefore(anchor);
    else before.setStart(document.body, 0);
    try {
      if ((point as Element).nodeType === Node.ELEMENT_NODE) before.setEndBefore(point as Element);
      else before.setEnd((point as Range).startContainer, (point as Range).startOffset);
    } catch {
      return false;
    }
    return !before.toString().trim();
  }

  /**
   * A presentation this book can take: fixed-layout pages keep their typography, writing
   * mode, text orientation, paragraph margins, furigana, unblurred images, colors and
   * spreads, and turn one at a time.
   */
  private normalize(presentation?: ReaderPresentation): NormalizedPresentation {
    const next = normalizePresentation(presentation);
    return this.fixedLayout
      ? {
          ...next,
          fontPair: undefined,
          fontFamilyGroup1: undefined,
          fontFamilyGroup2: undefined,
          fontSize: undefined,
          lineHeight: undefined,
          fontWeight: undefined,
          paragraphIndent: undefined,
          paragraphMargin: undefined,
          // A fixed page keeps its own geometry: a margin would pad and shift its scaled page.
          sideMargin: undefined,
          letterSpacing: undefined,
          wordSpacing: undefined,
          writingMode: undefined,
          textOrientation: undefined,
          textJustification: false,
          prettyTextWrap: false,
          hideFurigana: false,
          furiganaStyle: "hide",
          blurImage: false,
          blurMode: "all",
          textColor: undefined,
          selectionColor: undefined,
          highlightColor: undefined,
          pageLayout: undefined,
          viewMode: "paginated",
          centerImages: false,
        }
      : next;
  }

  /**
   * The gap between horizontal columns, half of it on each outer side, so every page has the
   * chosen margin on its left and right, including both pages of a spread. Without a chosen
   * margin, a maximum text width keeps 20px on each side, and otherwise the automatic gap, a
   * twelfth of the width, applies. Vertical sections keep it too, because their gap is the
   * space above and below each page; their left and right margins are styled in each section
   * instead. Many vertical books say so only in their CSS, so the axis is the one found for
   * the displayed section. A margin never takes more than a quarter of a page, so at least
   * half of it keeps text.
   */
  private pageGap(): number | undefined {
    const margin = this.presentation.sideMargin;
    const { pages } = this;
    if (pages?.settings.axis === "vertical") return undefined;
    if (margin === undefined) return this.presentation.maxWidth === undefined ? undefined : 40;
    const width = pages?.area.width ?? this.host?.clientWidth ?? 0;
    const across = pages?.layout.spread && width >= MIN_SPREAD_WIDTH ? 2 : 1;
    return 2 * Math.min(margin, Math.floor(width / across / 4));
  }

  /** The first displayed character, kept as a reading point across a reflow. */
  private async displayedAnchor(): Promise<ReflowAnchor | undefined> {
    const settled = await this.displayedLocator();
    return settled && anchorAt(settled);
  }

  /**
   * The contents entries of navigation items whose links are relative to `base`, with each
   * destination recorded, and whether an entry names a document the book cannot open.
   */
  private async normalizeContents(
    items: NavigationEntry[],
    book: EpubBook,
    navigation: EpubNavigation,
    base = navigationBase(book),
  ): Promise<{ entries: ReaderContentsEntry[]; leadsNowhere: boolean }> {
    // Entries whose document is not in the spine, resolved once the tree is built.
    const offSpine: Array<{ entry: ReaderContentsEntry; path: string }> = [];
    const normalize = (nodes: NavigationEntry[], trail: string): ReaderContentsEntry[] =>
      nodes.flatMap(({ label, href, subitems }, index) => {
        const id = `${trail}${index}`;
        // An entry without a label, such as a part titled with an ideographic space, shows
        // its own entries in its place.
        if (!label.trim()) return normalize(subitems, `${id}.`);
        const entry: ReaderContentsEntry = { id, label, navigable: false, children: [] };
        const target = resolveNavHref(href, base);
        if (target !== null) {
          entry.navigable = true;
          if (book.section(target)) this.destinations.set(id, target);
          else if (book.section(href)) this.destinations.set(id, href);
          else offSpine.push({ entry, path: target.split("#")[0] });
        }
        entry.children = normalize(subitems, `${id}.`);
        return [entry];
      });
    const entries = normalize(items, "toc.");
    let leadsNowhere = false;
    if (offSpine.length) {
      // A converter can drop a book's own cover page from the spine and add its own cover
      // page in its place, leaving the contents pointing at the dropped page. An image-only
      // page outside the spine therefore opens the declared cover page. Only
      // spine documents are shown, so any other entry outside the spine is not navigable.
      const cover = spineCoverPage(book, navigation);
      for (const { entry, path } of offSpine) {
        if (cover && (await imageOnlyPage(book, path))) this.destinations.set(entry.id, cover);
        else {
          entry.navigable = false;
          leadsNowhere = true;
        }
      }
    }
    return { entries, leadsNowhere };
  }

  private async turnPage(direction: "advance" | "retreat"): Promise<void> {
    if (this.ownWork) await this.layoutSettled();
    const rendition = this.rendition;
    if (!rendition || this.disposed || this.turnPending) return;
    this.turnPending = true;
    this.jumpedEntryId = undefined;
    this.reflowAnchor = undefined;
    try {
      if (this.continuous) {
        if (this.chaptersLocal && this.book) {
          // A turn past the chapter shown waits for the whole book's chapters.
          const { atStart, atEnd } = this.scrollEdges();
          if (direction === "advance" ? atEnd : atStart) {
            this.adoptChapters(await this.chapterList(this.book).catch(() => undefined));
            if (this.disposed) return;
          }
        }
        if (this.atChapterEdge(direction)) {
          // A chapter view shows the next chapter from its start, or the previous one
          // from its end, once its sections have loaded.
          const chapter = (this.shownChapter ?? 0) + (direction === "advance" ? 1 : -1);
          await settledWithin(this.scroll?.prepare(this.chapterSections(chapter)));
          if (this.disposed) return;
          this.shownChapter = chapter;
          this.applyChapterBounds();
          this.scrollToChapterEdge(direction === "advance" ? "start" : "end");
          if (direction === "retreat") {
            // A very long chapter's last sections take their real length only now.
            await this.scrollSettled();
            if (this.disposed) return;
            this.scrollToChapterEdge("end");
          }
        } else {
          // A continuous book moves by most of the reading area, keeping a little in view.
          const container = this.rendition?.container;
          const extent = this.scrollsHorizontally()
            ? (container?.clientWidth ?? 0)
            : (container?.clientHeight ?? 0);
          const distance = Math.round(extent * CONTINUOUS_PAGE);
          this.scrollReading(direction === "advance" ? distance : -distance);
        }
        this.scrolledTurn = true;
        try {
          await this.scrollSettled();
        } finally {
          this.scrolledTurn = false;
        }
        if (this.disposed) return;
        await this.refreshPageTurns();
        await this.publishLocation();
        return;
      }
      if (direction === "advance") await this.pages?.next();
      else await this.pages?.prev();
      if (!this.disposed) await this.refreshPageTurns();
      await this.publishLocation();
    } finally {
      this.turnPending = false;
      if (!this.disposed) await this.applySkippedPresentation();
    }
  }

  private async restore(
    rendition: BookView,
    book: EpubBook,
    locator: ReaderLocator,
    strict = false,
  ) {
    const section = book.section(locator.spineIndex);
    if (!section?.href) return false;
    // After a relink, the same spine position may hold a different section.
    if (locator.sectionKey && locator.sectionKey !== sectionKey(section.href)) return false;
    try {
      await rendition.display(locator.spineIndex);
      if (this.disposed) return false;
      if (this.continuous && !(await this.showSectionStart(rendition, locator.spineIndex)))
        return false;
      const contents = sectionContents(rendition, locator.spineIndex);
      const point =
        contents && locator.progress > 0 && pointAtProgress(contents.document, locator.progress);
      // Resume retains its authored-start fallback. A bookmark must resolve its point.
      if (strict && (!contents || (locator.progress > 0 && !point))) return false;
      if (point) await this.displayPoint(contents, point);
      this.restoredPlace = {
        anchor: { spineIndex: locator.spineIndex, progress: locator.progress },
      };
      return !this.disposed;
    } catch {
      return false;
    }
  }

  /** Show the page of the displayed section that contains a text point. */
  private async displayPoint(
    contents: SectionFrame,
    point: Range,
    valid: () => boolean = () => !this.disposed,
  ): Promise<void> {
    if (!valid()) return;
    const { pages } = this;
    if (!pages) {
      await this.scrollToPoint(contents, point, valid);
      return;
    }
    const frame = pages.getContents().find((shown) => shown.document === contents.document);
    if (this.fixedLayout || !frame) {
      await pages.display(contents.sectionIndex);
      return;
    }
    const box = pointRect(point);
    if (box) pages.showBox(frame, new DOMRect(box.left, box.top, box.width, box.height));
  }

  /** Report the first displayed text position as a locator and as book progress. */
  private async publishLocation(valid: () => boolean = () => !this.disposed): Promise<void> {
    const revision = ++this.progressRevision;
    const settled = await this.displayedLocator();
    if (!settled || !valid()) return;
    this.updateVnReveal();
    await this.refreshPageTurns();
    this.readerScrolled = false;
    this.settledAnchor = anchorAt(settled);
    this.published = { spineIndex: settled.locator.spineIndex, progress: settled.locator.progress };
    if (this.restoredPlace && !this.restoredPlace.published)
      this.restoredPlace.published = this.published;
    this.onLocationChanged?.(settled.locator);
    if (revision === this.progressRevision) this.publishProgress(settled);
  }

  private publishProgress({ locator, atEnd, pageStart, pageEnd }: DisplayedPosition): void {
    const counts = this.progressCounts;
    if (!counts || this.disposed) return;
    // Without a resolvable page start, estimate from the locator's own text fraction.
    const current =
      (pageStart && this.bookOffset(counts, pageStart)) ??
      fractionOffset(counts, locator.spineIndex, locator.progress);
    if (current === undefined) return;
    // The final page reports the whole book; otherwise count the text before the page.
    const start = atEnd ? counts.total : current;
    const endOffset = pageEnd && this.bookOffset(counts, pageEnd);
    const end = atEnd ? counts.total : Math.max(start, endOffset ?? start);
    // A chapter that begins anywhere on the displayed page is the current one, so a
    // heading mid-page starts its chapter at 0.
    const starts = counts.chapterStarts;
    // A chapter view's chapter is the one it shows, including text-less pages at its end,
    // such as illustrations before the next chapter's start.
    const shown = this.shownChapterOffset(counts);
    let chapter = 0;
    while (
      chapter + 1 < starts.length &&
      (shown === undefined
        ? starts[chapter + 1] <= start || starts[chapter + 1] < end
        : starts[chapter + 1] <= shown)
    )
      chapter++;
    // A heading with nothing counted, such as an image, can be the last content of the
    // page before its chapter's text. Its chapter then starts at the page's end.
    if (
      !atEnd &&
      shown === undefined &&
      pageEnd &&
      starts[chapter + 1] === end &&
      this.headingDisplayed(counts, end, pageEnd)
    )
      chapter++;
    const chapterEnd = starts[chapter + 1] ?? counts.total;
    const chapterTotal = chapterEnd - starts[chapter];
    // Like the book, a chapter reports its whole length once its last unit is displayed.
    const chapterCurrent =
      atEnd || end >= chapterEnd
        ? chapterTotal
        : Math.min(chapterTotal, Math.max(0, start - starts[chapter]));
    const entryId =
      this.jumpedEntryId ??
      chapterEntryId(counts.chapterEntries, starts[chapter], locator.spineIndex);
    this.onProgressChanged?.({
      unit: counts.unit,
      current: start,
      total: counts.total,
      chapter: { current: chapterCurrent, total: chapterTotal, ...(entryId && { entryId }) },
    });
  }

  /** The book offset where a chapter view's shown chapter begins. */
  private shownChapterOffset(counts: BookProgressCounts): number | undefined {
    const start = this.shownChapter === undefined ? undefined : this.chapters[this.shownChapter];
    const rendition = this.rendition;
    if (!this.chapterView || !start || !rendition) return undefined;
    const document = sectionContents(rendition, start.spineIndex)?.document;
    const anchor = document ? sliceAnchor(start, document, this.blocks(document)) : null;
    if (!document || !anchor) return counts.before[start.spineIndex];
    return this.bookOffset(counts, {
      spineIndex: start.spineIndex,
      document,
      node: anchor,
      offset: 0,
    });
  }

  /** Whether the heading of a contents entry starting at a book offset is displayed. */
  private headingDisplayed(counts: BookProgressCounts, offset: number, pageEnd: PagePoint) {
    const host = this.host;
    return (
      !!host &&
      counts.chapterEntries.some(
        (entry) =>
          entry.offset === offset &&
          entry.spineIndex === pageEnd.spineIndex &&
          !!entry.anchorId &&
          anchorDisplayed(host, pageEnd.document, entry.anchorId),
      )
    );
  }

  /**
   * The book offset of a displayed point. The displayed document can differ slightly
   * from the counted one, so its units scale to the counted section, and a point with
   * nothing counted before or after it maps exactly to the section's start or end.
   */
  private bookOffset(counts: BookProgressCounts, point: PagePoint): number | undefined {
    const before = counts.before[point.spineIndex];
    if (before === undefined) return undefined;
    const length = counts.lengths[point.spineIndex] ?? 0;
    const rendered = readableUnits(point.document, counts.unit);
    const prior = readableUnitsBefore(point.document, point, counts.unit);
    const local =
      prior >= rendered ? length : prior <= 0 ? 0 : Math.round((prior / rendered) * length);
    return before + Math.min(length, local);
  }

  /**
   * Count the readable characters and words of every linear spine section, choose the
   * book's unit from its script, and resolve each contents destination to a chapter
   * start in that unit. Each section is parsed from the in-memory archive, independent
   * of the rendition, and the count yields between sections so turns stay responsive.
   */
  /**
   * Consecutive image-only sections share spreads two by two, in reading order. A cover
   * stays alone: the first page of the reading order, which a book whose declared cover
   * lies outside it opens on in its place, and the cover page the book declares. An image
   * page left over shares its spread with the section of text right after it, a new
   * chapter's included, rather than a blank page.
   */
  private pairImagePages(
    sections: Array<{ linear?: boolean }>,
    imagePages: Set<number>,
    coverIndex: number,
    textPages: Set<number>,
  ): void {
    const linear = [...sections.keys()].filter((index) => sections[index].linear);
    this.imageSpreads = new Map();
    this.textPartners = new Set();
    let waiting: number | undefined;
    for (const index of linear) {
      if (imagePages.has(index) && index !== linear[0] && index !== coverIndex) {
        if (waiting === undefined) waiting = index;
        else {
          this.imageSpreads.set(waiting, index).set(index, waiting);
          waiting = undefined;
        }
        continue;
      }
      if (waiting !== undefined && textPages.has(index)) {
        this.imageSpreads.set(waiting, index).set(index, waiting);
        this.textPartners.add(index);
      }
      waiting = undefined;
    }
    void this.matchShownImageSpread();
  }

  /** Pair or separate the shown image pages once the pairs are known, between navigations. */
  private async matchShownImageSpread(): Promise<void> {
    const rendition = this.rendition;
    if (!rendition || !this.pages || !this.ready || this.disposed || this.turnPending) return;
    this.turnPending = true;
    this.ownWork = true;
    try {
      const restored = this.restoredPlace;
      const anchor =
        restored && (!restored.published || restored.published === this.published)
          ? restored.anchor
          : await this.displayedAnchor();
      if (this.disposed) return;
      const before = this.pages?.views.all().map((view) => view.section.index);
      await this.matchImageSpread();
      if (this.disposed) return;
      const after = this.pages?.views.all().map((view) => view.section.index);
      if (before?.join() === after?.join()) return;
      // A text section shown again beside its image page keeps the page being read.
      if (anchor && this.book) await this.displayAnchor(rendition, this.book, anchor);
      if (this.disposed) return;
      await this.publishLocation();
    } finally {
      this.turnPending = false;
      this.ownWork = false;
      if (!this.disposed) await this.refreshPageTurns();
    }
    await this.applySkippedPresentation();
  }

  /** Each linear section as native code read it, by spine index, with the IDs asked for in it. */
  private nativeMeasures: Array<{ ids: string[]; measure?: NativeSectionMeasure } | undefined> = [];

  /** Have native code measure the linear sections, all in one request, as the book opens. */
  private async readNativeMeasures(book: EpubBook, contentUrl: string): Promise<void> {
    const { sections, anchors } = this.measureTargets(book);
    const asked: Array<{ index: number; entry: number; ids: string[] }> = [];
    for (const [index, section] of sections.entries()) {
      if (!section.linear) continue;
      const entry = book.entry(section.url)?.number;
      if (entry === undefined) continue;
      const ids = new Set([...(anchors.get(index) ?? [])].map(anchorId).filter(Boolean));
      asked.push({ index, entry, ids: [...ids] });
    }
    if (!asked.length) return;
    const found = await measureNativeSections(
      contentUrl,
      asked.map(({ entry, ids }) => ({ entry, ids })),
    );
    for (const [at, { index, ids }] of asked.entries())
      this.nativeMeasures[index] = { ids, measure: found[at] };
  }

  /** The URLs of the sections native code read. */
  private nativelyRead(book: EpubBook): Set<string> {
    return new Set(
      book
        .sections()
        .flatMap(({ url, index }) => (this.nativeMeasures[index]?.measure ? [url] : [])),
    );
  }

  /** Whether native code read every linear section, so the book is counted at once. */
  private allNativelyRead(book: EpubBook): boolean {
    const linear = book.sections().flatMap(({ linear }, index) => (linear ? [index] : []));
    return !!linear.length && linear.every((index) => !!this.nativeMeasures[index]?.measure);
  }

  /**
   * Fetch the sections native code read once the book shows, in the few requests the opening
   * check makes for those it reads itself, so a turn, a search or a scrolled view finds them.
   */
  private keepSectionText(book: EpubBook): void {
    book.prefetch([...this.nativelyRead(book)]);
  }

  /** Pair a book's image pages once its sections are measured. */
  private async pairMeasuredPages(book: EpubBook, measures: SectionMeasures): Promise<void> {
    const cover = spineCoverPage(book, await book.navigation());
    if (this.disposed) return;
    const sections = book.sections();
    const coverIndex = cover ? (book.section(cover)?.index ?? -1) : -1;
    this.pairImagePages(sections, measures.imagePages, coverIndex, measures.textPages);
  }

  /** Read every linear section for its counted text, page kind and anchors, between turns. */
  private async measureSections(
    book: EpubBook,
    sections: EpubSection[],
    anchors: Map<number, Set<string>>,
    signal: AbortSignal,
    visit?: (index: number, document: Document) => void,
  ): Promise<SectionMeasures | undefined> {
    const measures: SectionMeasures = {
      sections: [],
      imagePages: new Set(),
      textPages: new Set(),
      resolved: new Set(),
      asked: anchors,
      script: { cjk: 0, letters: 0 },
    };
    const { imagePages, textPages, resolved, script } = measures;
    for (const [index, section] of sections.entries()) {
      // A visit needs the section's document, which only the Reader's own reading has.
      const native = visit ? undefined : this.nativeMeasures[index];
      if (section.linear && native?.measure) {
        const { measure, ids } = native;
        const places = new Map<string, AnchorPosition>();
        for (const fragment of anchors.get(index) ?? []) {
          const id = anchorId(fragment);
          const place = id ? measure.anchors[ids.indexOf(id)] : undefined;
          places.set(
            fragment,
            place?.inside
              ? { units: { characters: place.characters, words: place.words }, raw: place.raw, id }
              : { units: unitCounts(""), raw: 0 },
          );
          if (!fragment || place) resolved.add(`${index}#${fragment}`);
        }
        if (measure.image) imagePages.add(index);
        else if (measure.text) textPages.add(index);
        script.cjk += measure.cjk;
        script.letters += measure.letters;
        const length = { characters: measure.characters, words: measure.words };
        measures.sections.push({ length, anchors: places });
        continue;
      }
      await nextTask();
      if (signal.aborted || this.disposed) return undefined;
      const counts = { length: unitCounts(""), anchors: new Map<string, AnchorPosition>() };
      if (section.linear) {
        try {
          const document = await book.document(section.url);
          if (document?.body) {
            visit?.(index, document);
            const text = readableText(document);
            if (showsOneImage(document)) imagePages.add(index);
            else if (text.trim()) textPages.add(index);
            counts.length = unitCounts(text);
            const letters = scriptCounts(text);
            script.cjk += letters.cjk;
            script.letters += letters.letters;
            for (const fragment of anchors.get(index) ?? []) {
              counts.anchors.set(fragment, anchorPosition(document, fragment));
              try {
                if (!fragment || document.getElementById(decodeURIComponent(fragment)))
                  resolved.add(`${index}#${fragment}`);
              } catch {
                /* Invalid fragments remain unavailable. */
              }
            }
          }
        } catch {
          // A section that cannot be read cannot be displayed either; it adds nothing.
        }
      }
      measures.sections.push(counts);
    }
    return signal.aborted || this.disposed ? undefined : measures;
  }

  /**
   * The spine's sections, and the contents destinations in contents order with their
   * anchors grouped by spine index: "" for a section start, else a fragment ID.
   */
  private measureTargets(book: EpubBook) {
    const sections = book.sections();
    const targets: Array<{ id: string; index: number; fragment: string }> = [];
    const anchors = new Map<number, Set<string>>();
    for (const [id, destination] of this.destinations) {
      const index = book.section(destination)?.index;
      if (index === undefined) continue;
      const fragment = destination.split("#")[1] ?? "";
      targets.push({ id, index, fragment });
      if (!anchors.has(index)) anchors.set(index, new Set());
      anchors.get(index)?.add(fragment);
    }
    return { sections, targets, anchors };
  }

  /**
   * Every linear section's counted text, page kind and anchors, read once per book in the
   * background for the book-wide count and the chapter views' chapters alike; a book
   * reopened unchanged is not read again. In VN view the same pass finds each section's
   * groups. A pass that ends unfinished is made again when next asked for.
   */
  private bookMeasures(book: EpubBook): Promise<SectionMeasures | undefined> {
    if (this.measures) return this.measures;
    const signal = this.navigationAbort.signal;
    const { sections, anchors } = this.measureTargets(book);
    const url = this.contentUrl;
    const known = url === undefined ? undefined : measuredBooks.get(url);
    let found: Promise<SectionMeasures | undefined>;
    if (known && known.sections.length === sections.length && measuresAnchors(known, anchors))
      found = Promise.resolve(known);
    else {
      const groups = this.vnView
        ? { paragraphs: this.presentation.vnParagraphs, starts: new Map<number, ChapterStart[]>() }
        : undefined;
      this.vnGroupsRead = groups;
      // In a long book the pass starts once the book shows, so it never slows the first page.
      const long = this.linearSections > QUICKLY_READ_SECTIONS;
      const start =
        long && (groups || !this.allNativelyRead(book)) ? this.shown : Promise.resolve();
      found = start.then(() =>
        this.measureSections(
          book,
          sections,
          anchors,
          signal,
          groups &&
            ((index, document) =>
              groups.starts.set(
                index,
                this.vnSectionStarts(book, sections[index], index, document),
              )),
        ),
      );
    }
    const measures = found.then((measured) => {
      if (!measured) {
        if (this.measures === measures) this.measures = undefined;
        return undefined;
      }
      if (url !== undefined) {
        measuredBooks.delete(url);
        measuredBooks.set(url, measured);
        for (const old of measuredBooks.keys()) {
          if (measuredBooks.size <= MEASURED_BOOKS) break;
          measuredBooks.delete(old);
        }
      }
      return measured;
    });
    this.measures = measures;
    return measures;
  }

  /**
   * Whether a chapter view waits, as it opens, for the whole book's chapters: a book of at
   * most 400 linear sections, read quickly, or one read earlier in this session.
   */
  private measuresKnown(): boolean {
    const url = this.contentUrl;
    return (
      this.linearSections <= QUICKLY_READ_SECTIONS || (url !== undefined && measuredBooks.has(url))
    );
  }

  private async countProgress(book: EpubBook): Promise<void> {
    const signal = this.navigationAbort.signal;
    const { targets } = this.measureTargets(book);
    const measures = await this.bookMeasures(book);
    if (!measures || signal.aborted || this.disposed) return;
    const { sections: measured, imagePages, resolved, script } = measures;
    await this.pairMeasuredPages(book, measures);
    if (signal.aborted || this.disposed) return;
    this.sectionText = {
      characters: measured.map((section) => section.length.characters),
      imagePages,
    };
    this.scroll?.estimate(this.sectionText.characters, imagePages);
    const unit = progressUnit(script, book.contents.language);
    const lengths = measured.map((section) => section.length[unit]);
    const before: number[] = [];
    let total = 0;
    for (const length of lengths) {
      before.push(total);
      total += length;
    }
    // An empty book keeps reading without progress numbers.
    if (!total) {
      const unavailable = (entries: ReaderContentsEntry[]): ReaderContentsEntry[] =>
        entries.map((entry) => ({
          ...entry,
          location: null,
          children: unavailable(entry.children),
        }));
      this.onContentsChanged?.(unavailable(this.contents));
      return;
    }
    // Destinations in unreadable or non-linear sections are skipped.
    const chapterEntries: ChapterEntry[] = targets.flatMap(({ id, index, fragment }) => {
      const anchor = measured[index].anchors.get(fragment);
      if (!anchor) return [];
      const offset = before[index] + Math.min(anchor.units[unit], lengths[index]);
      return [{ id, spineIndex: index, offset, raw: anchor.raw, anchorId: anchor.id }];
    });
    // Reading order; the stable sort keeps contents order for entries at one point.
    chapterEntries.sort(
      (a, b) => a.offset - b.offset || a.spineIndex - b.spineIndex || a.raw - b.raw,
    );
    let starts = chapterEntries.map((entry) => entry.offset);
    // Without usable contents, each linear section with counted text is a chapter.
    if (!starts.length) starts = before.filter((_, index) => lengths[index] > 0);
    // Contents order need not follow the spine; text before the first entry is a chapter too.
    const chapterStarts = [...new Set([0, ...starts])]
      .filter((start) => start < total)
      .sort((a, b) => a - b);
    this.progressCounts = { unit, before, lengths, total, chapterStarts, chapterEntries };
    const locations = new Map(
      chapterEntries
        .filter((entry) => {
          const target = targets.find((target) => target.id === entry.id);
          return target && resolved.has(`${target.index}#${target.fragment}`);
        })
        .map((entry) => [entry.id, entry.offset]),
    );
    const withLocations = (entries: ReaderContentsEntry[]): ReaderContentsEntry[] =>
      entries.map((entry) => {
        const current = locations.get(entry.id);
        return {
          ...entry,
          location: current === undefined ? null : { current, total, unit },
          children: withLocations(entry.children),
        };
      });
    this.onContentsChanged?.(withLocations(this.contents));
    // A turn that settles meanwhile publishes a newer value and wins.
    const revision = ++this.progressRevision;
    const settled = await this.displayedLocator();
    if (settled && revision === this.progressRevision) this.publishProgress(settled);
    if (!this.disposed) await this.refreshPageTurns();
  }

  /** The first displayed text position as a renderer-neutral locator. */
  private async displayedLocator(): Promise<DisplayedPosition | undefined> {
    const rendition = this.rendition;
    const book = this.book;
    if (!rendition || !book || this.disposed) return undefined;
    if (this.continuous) return this.continuousPosition();
    const location = this.pages?.currentLocation();
    if (!location) return undefined;
    const { start, end } = location;
    const href = start.href ?? book.section(start.index)?.href;
    if (!href) return undefined;
    const { page, total } = start.displayed;
    let progress = total > 1 ? (page - 1) / total : 0;
    const pageStart = pagePoint(rendition, this.host, start, "start");
    if (pageStart) {
      progress = textProgress(pageStart.document, pageStart.node, pageStart.offset) ?? progress;
    }
    return {
      locator: {
        spineIndex: start.index,
        sectionKey: sectionKey(href),
        progress: Math.min(1, Math.max(0, progress)),
      },
      atEnd: atBookEnd(location, this.lastSpineIndex),
      pageStart,
      pageEnd: pagePoint(rendition, this.host, end, "end"),
    };
  }

  private async refreshPageTurns(): Promise<void> {
    const rendition = this.rendition;
    if (!rendition || this.disposed) return;
    const revision = ++this.locationRevision;
    if (this.continuous) {
      const { atStart, atEnd } = this.continuousEdges();
      this.onPageTurnsChanged?.({
        canAdvance: !atEnd,
        canRetreat: !atStart,
        forwardArrow: this.forwardArrow,
        ...(this.vnView && {
          vnRevealing: this.vnReveal.revealing,
          ...(!this.vnReveal.supported
            ? { vnNotice: "instant-text" as const }
            : this.shownChapter !== undefined &&
                this.chapters[this.shownChapter]?.blockIndex === undefined
              ? { vnNotice: "whole-section" as const }
              : {}),
        }),
        scrollAxis: this.rendition?.settings?.axis === "horizontal" ? "horizontal" : "vertical",
      });
      return;
    }
    const location = this.pages?.currentLocation();
    if (revision !== this.locationRevision) return;
    this.onPageTurnsChanged?.({
      canAdvance: !!location && !atBookEnd(location, this.lastSpineIndex),
      canRetreat: !!location && !location.atStart,
      forwardArrow: this.forwardArrow,
      ...this.paginatedChapterEdges(location),
      ...(this.requestedVn && this.fixedLayout && { vnNotice: "fixed-layout" as const }),
    });
  }

  /** Use laid-out page edges, including text-less spine pages and in-section chapters. */
  private paginatedChapterEdges(
    location?: PageLocation,
  ): Pick<ReaderPageTurnAvailability, "advanceChapter" | "retreatChapter"> {
    if (!location) return {};
    const { start, end } = location;
    let advance =
      end.displayed.page >= end.displayed.total && !atBookEnd(location, this.lastSpineIndex);
    let retreat = start.index > this.firstSpineIndex && start.displayed.page === 1;
    const counts = this.progressCounts;
    const rendition = this.rendition;
    if (counts && rendition) {
      const first = pagePoint(rendition, this.host, start, "start");
      const last = pagePoint(rendition, this.host, end, "end");
      const from = first && this.bookOffset(counts, first);
      const to = last && this.bookOffset(counts, last);
      if (from !== undefined && to !== undefined) {
        let chapter = 0;
        while (
          chapter + 1 < counts.chapterStarts.length &&
          (counts.chapterStarts[chapter + 1] <= from || counts.chapterStarts[chapter + 1] < to)
        )
          chapter++;
        const next = counts.chapterStarts[chapter + 1];
        advance ||= next !== undefined && to >= next;
        retreat ||= chapter > 0 && from <= counts.chapterStarts[chapter];
      }
    }
    return { ...(advance && { advanceChapter: true }), ...(retreat && { retreatChapter: true }) };
  }

  private onRendered = (_section: unknown, view: SectionFrame | ScrolledSection) => {
    // A scrolled section is measured next, and clips the chapter then.
    this.restyleIfStale(view.contents, !!this.pages);
    this.registerContentDocuments(view.contents);
  };

  /**
   * Follow the displayed section documents: styled, watched and painted as they arrive,
   * and released once discarded. When one section has just rendered, only it is new.
   */
  private registerContentDocuments(rendered?: SectionFrame) {
    if (this.disposed || !this.rendition) return;
    const displayed = this.rendition.getContents();
    const documents = displayed.map((contents) => contents.document);
    const shown = new Set(documents);
    for (const [document, pending] of this.notePaint) {
      if (shown.has(document)) continue;
      pending.active = false;
      pending.clear();
      this.notePaint.delete(document);
    }
    for (const [document, clear] of this.selectionPaint) {
      if (shown.has(document)) continue;
      clear();
      this.selectionPaint.delete(document);
    }
    const arrived = rendered ? displayed.filter((contents) => contents === rendered) : displayed;
    for (const contents of arrived) {
      this.blurDocument(contents.document, contents.sectionIndex);
      this.furiganaDocument(contents.document, contents.sectionIndex);
    }
    this.imageBlur.watchDocuments(documents);
    this.furigana.watchDocuments(documents);
    for (const contents of arrived) {
      if (!contents.document) continue;
      this.watchSelection(contents.document);
      if (!this.selectionPaint.has(contents.document))
        this.selectionPaint.set(contents.document, paintSelection(contents.document));
      this.paintNotes(contents);
      this.onContentDocument?.(contents.document);
    }
  }

  /**
   * Report the reader's selection in a displayed section: only its text and where it shows.
   * Documents let go of stop being watched as the next one arrives.
   */
  private watchSelection(document: Document) {
    if (!this.onSelectionChanged || this.selectionWatches.has(document)) return;
    for (const [previous, cleanup] of this.selectionWatches) {
      if (previous.defaultView) continue;
      if (this.pointerScan?.ranges[0]?.startContainer.ownerDocument === previous)
        this.invalidateSelection();
      cleanup();
      this.selectionWatches.delete(previous);
    }
    this.selectionWatches.set(
      document,
      watchTextSelection(
        document,
        () => this.host,
        (selection) => {
          if (!selection) {
            this.invalidateSelection();
            return;
          }
          if (selection.scanId === undefined) this.highlightPointerMatch(null);
          if (this.vnReveal.revealing) this.vnReveal.finish();
          this.selectionActive = true;
          this.onSelectionChanged?.(selection);
        },
        (ranges) => {
          this.highlightPointerMatch(null);
          const id = ++this.scanIds;
          this.pointerScan = { id, ranges };
          return id;
        },
        this.lookupTriggers,
        // The shell drops the scan (`highlightPointerMatch(null)`) when its popup closes.
        (scanId) => this.pointerScan?.id === scanId,
      ),
    );
  }

  /** A reflow makes the reported rectangle stale, even if the browser keeps its range. */
  private invalidateSelection() {
    for (const watch of this.selectionWatches.values()) watch.cancelPending();
    this.highlightPointerMatch(null);
    if (!this.selectionActive) return;
    this.selectionActive = false;
    this.onSelectionChanged?.(null);
  }

  lookupAt(x: number, y: number): boolean {
    // The frames run on under the margins, holding text the page hides.
    const page = (this.scrollContainer ?? this.rendition?.container)?.getBoundingClientRect();
    if (page && (x < page.left || x >= page.right || y < page.top || y >= page.bottom))
      return false;
    for (const [document, watch] of this.selectionWatches) {
      const element = document.defaultView?.frameElement;
      const frame = element?.getBoundingClientRect();
      if (!frame || x < frame.left || x >= frame.right || y < frame.top || y >= frame.bottom)
        continue;
      if (!shownAt(element!, x, y)) continue;
      if (watch.scanAt(x - frame.left, y - frame.top)) return true;
    }
    return false;
  }

  vnGroupAt(x: number, y: number): boolean {
    const group = this.vnShownGroup;
    const element = this.vnView && group?.document.defaultView?.frameElement;
    if (!group || !element || !shownAt(element, x, y)) return false;
    const frame = element.getBoundingClientRect();
    // The group's box, lines and the gaps between them alike, with a finger's slop around it.
    const slop = 12;
    let box: { left: number; top: number; right: number; bottom: number } | undefined;
    for (const block of group.elements) {
      const rect = block.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      box = box
        ? {
            left: Math.min(box.left, rect.left),
            top: Math.min(box.top, rect.top),
            right: Math.max(box.right, rect.right),
            bottom: Math.max(box.bottom, rect.bottom),
          }
        : { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    }
    if (!box) return false;
    const localX = x - frame.left;
    const localY = y - frame.top;
    return (
      localX >= box.left - slop &&
      localX <= box.right + slop &&
      localY >= box.top - slop &&
      localY <= box.bottom + slop
    );
  }

  highlightPointerMatch(scanId: number | null, length = 0, offset = 0): void {
    if (scanId !== null && this.pointerScan?.id !== scanId) return;
    this.clearPointerPaint?.();
    this.clearPointerPaint = undefined;
    if (scanId === null) {
      this.pointerScan = undefined;
      return;
    }
    if (!Number.isInteger(length) || length <= 0 || length > 256) return;
    if (!Number.isInteger(offset) || offset < 0 || offset + length > 256) return;
    const ranges = this.pointerScan!.ranges;
    const document = ranges[0]?.startContainer.ownerDocument;
    if (!document?.defaultView) return;
    const matched: Range[] = [];
    let skip = offset;
    let remaining = length;
    for (const range of ranges) {
      const characters = [...range.toString()];
      const skipped = characters.slice(0, skip);
      skip -= skipped.length;
      if (skipped.length === characters.length) continue;
      const taken = characters.slice(skipped.length, skipped.length + remaining);
      const part = range.cloneRange();
      part.setStart(part.startContainer, part.startOffset + skipped.join("").length);
      part.setEnd(part.startContainer, part.startOffset + taken.join("").length);
      matched.push(part);
      remaining -= taken.length;
      if (!remaining) break;
    }
    // A response must describe a start that exists in this scan.
    if (remaining) return;
    this.clearPointerPaint = paintLookupMatch(document, matched);
  }

  dispose(): void {
    this.showBook();
    if (this.disposed) return;
    this.highlightPointerMatch(null);
    this.clearSearchMatch();
    this.clearNoteHighlights();
    this.noteHighlights = [];
    for (const clear of this.selectionPaint.values()) clear();
    this.selectionPaint.clear();
    this.disposed = true;
    this.wakeLayoutWaiters();
    this.vnReveal.dispose();
    this.ready = false;
    this.reflowAnchor = undefined;
    this.settledAnchor = undefined;
    this.pointerScan = undefined;
    this.hostObserver?.disconnect();
    clearTimeout(this.hostSizeTimer);
    this.releaseScrolling();
    this.request?.abort();
    this.request = undefined;
    this.navigationAbort.abort();
    this.destinations.clear();
    this.searchRevision++;
    this.releaseSearch?.();
    this.releaseSearch = undefined;
    this.searchDestinations.clear();
    this.searchLabels.clear();
    this.imageRevision++;
    this.imageDestinations.clear();
    this.imageCatalog = null;
    for (const controller of this.imageLoads) controller.abort();
    this.imageLoads.clear();
    for (const url of this.imageUrls) URL.revokeObjectURL(url);
    this.thumbnails.clear();
    this.thumbnailBytes = 0;
    this.imageUrls.clear();
    this.bookmarkSections.clear();
    this.imageBlur.dispose();
    this.furigana.dispose();
    this.blurBoundary = undefined;
    this.headingTargets.clear();
    this.inkShifts.clear();
    this.locationRevision++;
    this.onPageTurnsChanged = undefined;
    this.onLocationChanged = undefined;
    this.onProgressChanged = undefined;
    this.progressCounts = undefined;
    this.rendition?.off("relocated", this.onRelocated);
    this.rendition?.off("rendered", this.onRendered);
    this.onContentDocument = undefined;
    this.onSelectionChanged = undefined;
    this.selectionActive = false;
    for (const cleanup of this.selectionWatches.values()) cleanup();
    this.selectionWatches.clear();

    try {
      this.rendition?.destroy();
      this.book?.dispose();
    } finally {
      this.pages = undefined;
      this.scroll = undefined;
      this.book = undefined;
      this.host?.replaceChildren();
      this.host?.style?.removeProperty(SIDE_INSET);
      this.host?.style?.removeProperty(MAX_HEIGHT);
      this.host?.style?.removeProperty("--reader-max-width");
      this.host = undefined;
    }
  }
}

/** How long the Reader waits for continuous sections to be laid out. */
const SECTIONS_SETTLE_LIMIT_MS = 1500;

/** The first of the items a test holds for, given it holds for every item after one it holds for. */
function firstIndex<T>(items: T[], test: (item: T) => boolean): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (test(items[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** A promise's settlement, or the limit's end if it comes first. */
async function settledWithin(
  task: Promise<unknown> | undefined,
  limit = SECTIONS_SETTLE_LIMIT_MS,
): Promise<void> {
  if (!task) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      task.catch(() => undefined),
      new Promise((resolve) => (timer = setTimeout(resolve, limit))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A turn of the event loop between sections. A zero timeout is clamped to 4 ms once
 * timeouts nest, which sections read from memory never interrupt; a message is not.
 */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(undefined);
  });
}

/** Where a chapter begins: at a section's start, or at an element of it by ID. */
interface ChapterStart {
  spineIndex: number;
  blockIndex?: number;
  anchorId?: string;
}

function sliceAnchor(start: ChapterStart, document: Document, blocks?: VnBlock[]): Element | null {
  return start.blockIndex !== undefined
    ? ((blocks ?? vnBlocks(document))[start.blockIndex]?.element ?? null)
    : start.anchorId === undefined
      ? null
      : document.getElementById(start.anchorId);
}

/**
 * How a section shows in a chapter view: not at all, or from a distance along the reading
 * order to another, which is infinite for its end, with chapter clearance or VN centering
 * along the reading order (`lead`) and across it (`across`).
 */
type ChapterClip = "collapsed" | { from: number; to: number; lead: number; across: number };

/** The style properties a chapter view collapses and clips sections with. */
const CHAPTER_CLIP_PROPERTIES = [
  "max-height",
  "max-width",
  "margin-top",
  "margin-left",
  "margin-right",
  "clip-path",
] as const;

/** The chapter holding a point of a displayed section: the last one starting at or before it. */
function chapterAt(
  chapters: ChapterStart[],
  spineIndex: number,
  document: Document,
  point: Range | Element,
): number | undefined {
  let found: number | undefined;
  // Only VN starts in the point's own section are measured by its blocks.
  const blocks = chapters.some(
    (start) => start.blockIndex !== undefined && start.spineIndex === spineIndex,
  )
    ? vnBlocks(document)
    : undefined;
  for (const [index, start] of chapters.entries()) {
    if (!startsAtOrBefore(start, spineIndex, document, point, blocks)) break;
    found = index;
  }
  return found ?? (chapters.length ? 0 : undefined);
}

function startsAtOrBefore(
  start: ChapterStart,
  spineIndex: number,
  document: Document,
  point: Range | Element,
  blocks?: VnBlock[],
): boolean {
  if (start.spineIndex !== spineIndex) return start.spineIndex < spineIndex;
  const anchor = sliceAnchor(start, document, blocks);
  if (!anchor?.parentNode) return true;
  const boundary = document.createRange();
  boundary.setStartBefore(anchor);
  let node: Node | null;
  let offset: number;
  if ((point as Element).nodeType === Node.ELEMENT_NODE) {
    node = (point as Element).parentNode;
    offset = node ? (Array.prototype.indexOf.call(node.childNodes, point) as number) : 0;
  } else {
    node = (point as Range).startContainer;
    offset = (point as Range).startOffset;
  }
  try {
    if (!node || boundary.comparePoint(node, offset) >= 0) return true;
    // Blank space before the start is no content, so a section's own start, before its
    // first block, is in the section's first chapter rather than the one before it.
    const between = document.createRange();
    between.setStart(node, offset);
    between.setEndBefore(anchor);
    return (
      !between.toString().trim() &&
      !between.cloneContents().querySelector([...MEDIA_ELEMENTS].join(", "))
    );
  } catch {
    return true;
  }
}

/** A box in a section document's coordinates, placed in the Reader's viewport. */
function pageBox(
  origin: DOMRect,
  box: Pick<DOMRect, "top" | "left" | "width" | "height">,
): Pick<DOMRect, "top" | "bottom" | "left" | "right"> {
  return {
    top: origin.top + box.top,
    bottom: origin.top + box.top + box.height,
    left: origin.left + box.left,
    right: origin.left + box.left + box.width,
  };
}

/** A rectangle's start and end along a continuous book's reading order. */
type BlockSpan = (rect: Pick<DOMRect, "top" | "bottom" | "left" | "right">) => [number, number];

/**
 * The first and last characters, or images, of a displayed section document whose
 * middle lies within an extent along the reading order, and whether the document goes
 * on beyond it. With nothing in view, the first is the first character after it.
 * Whitespace and ruby annotations are passed over.
 *
 * Its blocks and the characters of a text node follow each other along the reading
 * order, so the scan starts at the body's first block that reaches the extent and finds
 * a text node's first and last characters in it by halving: a long section, or a long
 * paragraph, would otherwise be measured from its start on every scroll stop.
 */
export function viewportEdges(
  document: Document,
  origin: DOMRect,
  area: [number, number],
  span: BlockSpan,
): { first?: TextPoint; last?: TextPoint; beyond: boolean } {
  let first: TextPoint | undefined;
  let last: TextPoint | undefined;
  const extent = (rects: ArrayLike<DOMRect>): [number, number] | undefined => {
    let start = Infinity;
    let end = -Infinity;
    for (const rect of Array.from(rects)) {
      if (!rect.width && !rect.height) continue;
      const [s, e] = span({
        top: origin.top + rect.top,
        bottom: origin.top + rect.bottom,
        left: origin.left + rect.left,
        right: origin.left + rect.right,
      });
      start = Math.min(start, s);
      end = Math.max(end, e);
    }
    return start <= end ? [start, end] : undefined;
  };
  const probe = document.createRange();
  const body = document.body;
  let node: Node | null = firstBlockReaching(body, probe, extent, area[0]);
  const next = (from: Node, descend: boolean) => followingNode(body, from, descend);
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const name = element.localName;
      if (name === "rt" || name === "rp") {
        node = next(node, false);
        continue;
      }
      if (MEDIA_ELEMENTS.has(name)) {
        const box = extent([element.getBoundingClientRect()]);
        const parent = element.parentNode;
        if (box && parent) {
          const index = Array.prototype.indexOf.call(parent.childNodes, element) as number;
          const middle = (box[0] + box[1]) / 2;
          if (middle > area[1])
            return { first: first ?? { node: parent, offset: index }, last, beyond: true };
          if (middle >= area[0]) {
            first ??= { node: parent, offset: index };
            last = { node: parent, offset: index + 1 };
          }
        }
        node = next(node, false);
        continue;
      }
      node = next(node, true);
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE && (node as Text).data.trim()) {
      const text = node as Text;
      probe.selectNodeContents(text);
      const whole = extent(probe.getClientRects());
      if (whole && whole[1] > area[0]) {
        if (whole[0] >= area[1]) {
          const offset = text.data.search(/\S/);
          return { first: first ?? { node: text, offset }, last, beyond: true };
        }
        if (whole[0] >= area[0] && whole[1] <= area[1]) {
          // Every character of a text node wholly in view is in view.
          const measure = (index: number) => {
            probe.setStart(text, index);
            probe.setEnd(text, index + characterLength(text.data, index));
            return extent(probe.getClientRects())?.[0];
          };
          const end = lastCharacterBefore(text.data, measure, text.data.length);
          if (end !== undefined) {
            first ??= {
              node: text,
              offset: firstCharacterFrom(text.data, measure, () => true)?.index ?? 0,
            };
            last = { node: text, offset: end };
          }
          node = next(node, false);
          continue;
        }
        const middle = (index: number) => {
          probe.setStart(text, index);
          probe.setEnd(text, index + characterLength(text.data, index));
          const box = extent(probe.getClientRects());
          return box && (box[0] + box[1]) / 2;
        };
        const shown = firstCharacterFrom(text.data, middle, (at) => at >= area[0]);
        if (shown) {
          if (shown.middle > area[1])
            return { first: first ?? { node: text, offset: shown.index }, last, beyond: true };
          first ??= { node: text, offset: shown.index };
          const after = firstCharacterFrom(text.data, middle, (at) => at > area[1], shown.index);
          const end = lastCharacterBefore(text.data, middle, after?.index ?? text.data.length);
          last = {
            node: text,
            offset: end ?? shown.index + characterLength(text.data, shown.index),
          };
          if (after) return { first, last, beyond: true };
        }
      }
    }
    node = next(node, false);
  }
  return { first, last, beyond: false };
}

/** The length of the character at an index of a string: two for a surrogate pair. */
function characterLength(text: string, index: number): number {
  return (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
}

/** The index of the character holding an index of a string, at a surrogate pair's start. */
function characterStart(text: string, index: number): number {
  return index > 0 && (text.codePointAt(index - 1) ?? 0) > 0xffff ? index - 1 : index;
}

/**
 * The first measured character of a text, from an index, whose place along the reading
 * order passes a test that its later characters pass too, found by halving. A character
 * is measured when it is not whitespace and is rendered: `measure` answers its place.
 */
function firstCharacterFrom(
  text: string,
  measure: (index: number) => number | undefined,
  test: (place: number) => boolean,
  from = 0,
): { index: number; middle: number } | undefined {
  const measured = (start: number, limit: number) => {
    for (let index = start; index < limit; index += characterLength(text, index)) {
      if (!text.slice(index, index + characterLength(text, index)).trim()) continue;
      const middle = measure(index);
      if (middle !== undefined) return { index, middle };
    }
    return undefined;
  };
  // Every measured character before `low` fails the test; the first that passes from
  // `low` is at or after `high`, or is the first measured one at `high`.
  let low = from;
  let high = text.length;
  while (low < high) {
    const middle = Math.max(low, characterStart(text, Math.floor((low + high) / 2)));
    const found = measured(middle, high);
    if (!found) high = middle;
    else if (test(found.middle)) high = found.index;
    else low = found.index + characterLength(text, found.index);
  }
  const found = measured(low, text.length);
  return found && test(found.middle) ? found : undefined;
}

/** The index just after the last measured character of a text before a limit. */
function lastCharacterBefore(
  text: string,
  measure: (index: number) => number | undefined,
  limit: number,
): number | undefined {
  for (let index = limit; index > 0;) {
    index = characterStart(text, index - 1);
    const length = characterLength(text, index);
    if (text.slice(index, index + length).trim() && measure(index) !== undefined)
      return index + length;
  }
  return undefined;
}

/**
 * Where a scan along a section body's reading order can start without passing over
 * anything that reaches a point: the body's last child, found by halving, whose content
 * ends before it, or the body's first node. Children that render nothing are measured by
 * the next ones that do.
 */
function firstBlockReaching(
  body: HTMLElement,
  probe: Range,
  extent: (rects: ArrayLike<DOMRect>) => [number, number] | undefined,
  point: number,
): Node | null {
  const children = body.childNodes;
  if (children.length < 16 || typeof probe.getBoundingClientRect !== "function")
    return body.firstChild;
  const end = (index: number): number | undefined => {
    probe.selectNode(children[index]);
    return extent([probe.getBoundingClientRect()])?.[1];
  };
  const indexes = Array.from(children.keys());
  const reaching = firstIndex(indexes, (index) => {
    // Up to a few children that render nothing, such as whitespace between blocks.
    for (let at = index; at < Math.min(children.length, index + 8); at++) {
      const found = end(at);
      if (found !== undefined) return found > point;
    }
    return true;
  });
  // One child back, in case blocks overlap along the reading order.
  return children[Math.max(0, reaching - 1)] ?? null;
}

/** Elements displayed as one box without text of their own, such as illustrations. */
const MEDIA_ELEMENTS = new Set(["img", "svg", "image", "video"]);

/** The node after another in a body's document order, into its children or past them. */
function followingNode(body: Node, from: Node, descend: boolean): Node | null {
  if (descend && from.firstChild) return from.firstChild;
  for (let at: Node | null = from; at && at !== body; at = at.parentNode) {
    if (at.nextSibling) return at.nextSibling;
  }
  return null;
}

/** A point just before a child node, in its parent. */
function pointBefore(child: Node): TextPoint | undefined {
  const parent = child.parentNode;
  if (!parent) return undefined;
  return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, child) as number };
}

/** Whether a rendered box, in a section document's coordinates, overlaps the reading area. */
function withinArea(
  origin: DOMRect,
  area: DOMRect,
  box: Pick<DOMRect, "top" | "left" | "width" | "height">,
): boolean {
  if (!box.width && !box.height) return false;
  const top = origin.top + box.top;
  const left = origin.left + box.left;
  return (
    top < area.bottom &&
    top + box.height > area.top &&
    left < area.right &&
    left + box.width > area.left
  );
}

/**
 * The first character or image after a node, in reading order, rendered within the
 * reading area, skipping ruby annotations as the page start does.
 */
export function firstDisplayedAfter(
  host: HTMLElement,
  document: Document,
  after: Node,
): TextPoint | undefined {
  const frame = document.defaultView?.frameElement;
  const body = document.body;
  if (!frame || !body?.contains(after)) return undefined;
  const origin = frame.getBoundingClientRect();
  const area = host.getBoundingClientRect();
  const probe = document.createRange();
  const shown = (box: DOMRect | undefined) => !!box && withinArea(origin, area, box);
  for (let node = followingNode(body, after, false); node;) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const name = (node as Element).localName;
      if (MEDIA_ELEMENTS.has(name) && shown((node as Element).getBoundingClientRect()))
        return pointBefore(node);
      const descend = name !== "rt" && name !== "rp" && !MEDIA_ELEMENTS.has(name);
      node = followingNode(body, node, descend);
      continue;
    }
    const text = node as Text;
    if (node.nodeType === Node.TEXT_NODE && text.data.trim()) {
      probe.selectNodeContents(text);
      // Only a text node rendered partly within the area is searched, by halving.
      if (Array.from(probe.getClientRects?.() ?? []).some(shown)) {
        const from = displayedTextOffset(host, document, text, 0, "start");
        // Its first displayed character, past any whitespace there.
        for (let index = from ?? text.data.length; index < text.data.length;) {
          const length = characterLength(text.data, index);
          probe.setStart(text, index);
          probe.setEnd(text, index + length);
          const box = probe.getClientRects()[0];
          if (text.data.slice(index, index + length).trim() && (box?.width || box?.height)) {
            if (shown(box)) return { node: text, offset: index };
            break;
          }
          index += length;
        }
      }
    }
    node = followingNode(body, node, false);
  }
  return undefined;
}

function hostSize(host: HTMLElement): { width: number; height: number } {
  return { width: host.clientWidth, height: host.clientHeight };
}

/** A settled page's first character as a reading point. */
function anchorAt(settled: DisplayedPosition): ReflowAnchor {
  return {
    spineIndex: settled.locator.spineIndex,
    progress: settled.locator.progress,
    point: settled.pageStart,
  };
}

function sectionContents(rendition: BookView, index: number): SectionFrame | undefined {
  return rendition
    .getContents()
    .find((contents) => contents.sectionIndex === index && contents.document?.body);
}

interface BookProgressCounts {
  unit: ReaderProgressUnit;
  /** Per spine index: linear units before the section, and its own units (0 if non-linear). */
  before: number[];
  lengths: number[];
  total: number;
  /** Sorted, distinct book offsets where chapters begin; the first is always 0. */
  chapterStarts: number[];
  /** Resolved contents destinations in reading order. */
  chapterEntries: ChapterEntry[];
}

/** What a book-wide count reads from each section, which depends on its content alone. */
interface SectionMeasures {
  /** Per spine index: its counted text, and the anchors asked for in it. */
  sections: Array<{ length: UnitCounts; anchors: Map<string, AnchorPosition> }>;
  imagePages: Set<number>;
  textPages: Set<number>;
  /** Anchors found in their sections, as "index#fragment", of those asked for by spine index. */
  resolved: Set<string>;
  asked: Map<number, Set<string>>;
  script: { cjk: number; letters: number };
}

/**
 * The section measures of the last few books read in this session, by content URL. The URL
 * names the source version, so a book reopened unchanged is counted without rereading it.
 */
const MEASURED_BOOKS = 4;
const measuredBooks = new Map<string, SectionMeasures>();

/** Whether measures were taken for every anchor a count asks for. */
function measuresAnchors(measures: SectionMeasures, anchors: Map<number, Set<string>>): boolean {
  for (const [index, fragments] of anchors)
    for (const fragment of fragments) if (!measures.asked.get(index)?.has(fragment)) return false;
  return true;
}

interface ChapterEntry {
  id: string;
  spineIndex: number;
  /** Book units before the destination, and raw text before it within its section. */
  offset: number;
  raw: number;
  /** The fragment's element ID, or undefined for a section start. */
  anchorId?: string;
}

type UnitCounts = Record<ReaderProgressUnit, number>;

interface AnchorPosition {
  units: UnitCounts;
  raw: number;
  id?: string;
}

/**
 * The contents entry of the chapter starting at a book offset. Of several entries at
 * that offset, such as image-only sections or a part and its first chapter, it is the
 * last one in reading order at or before the displayed section, else the first.
 */
function chapterEntryId(
  entries: ChapterEntry[],
  start: number,
  spineIndex: number,
): string | undefined {
  const shared = entries.filter((entry) => entry.offset === start);
  let current = shared[0];
  for (const entry of shared) if (entry.spineIndex <= spineIndex) current = entry;
  return current?.id;
}

function unitCounts(text: string): UnitCounts {
  return { characters: countUnits(text, "characters"), words: countUnits(text, "words") };
}

/** Linear units before a point given as a fraction of its section's raw text. */
function fractionOffset(
  counts: BookProgressCounts,
  spineIndex: number,
  progress: number,
): number | undefined {
  const before = counts.before[spineIndex];
  if (before === undefined) return undefined;
  const length = counts.lengths[spineIndex] ?? 0;
  return Math.min(counts.total, before + Math.min(length, Math.round(progress * length)));
}

/** The linear section holding a book offset and how far into it the offset lies. */
function offsetLocator(counts: BookProgressCounts, offset: number): ReaderLocator | undefined {
  let spineIndex: number | undefined;
  counts.lengths.forEach((length, index) => {
    const before = counts.before[index];
    if (length > 0 && before !== undefined && before <= offset) spineIndex = index;
  });
  if (spineIndex === undefined) return undefined;
  const length = counts.lengths[spineIndex]!;
  const into = offset - counts.before[spineIndex]!;
  return { spineIndex, progress: Math.min(1, Math.max(0, into / length)) };
}

/** The point in a displayed section where the pages shown start or end. */
function pagePoint(
  rendition: BookView,
  host: HTMLElement | undefined,
  { index: spineIndex, cfi }: PagePlace,
  edge: "start" | "end",
): PagePoint | undefined {
  const contents = sectionContents(rendition, spineIndex);
  if (!contents) return undefined;
  try {
    const range = contents.range(cfi);
    const node = edge === "start" ? range.startContainer : range.endContainer;
    if (!contents.document.body?.contains(node)) return undefined;
    const reported = edge === "start" ? range.startOffset : range.endOffset;
    if (!host) return { spineIndex, document: contents.document, node, offset: reported };
    const offset = displayedTextOffset(host, contents.document, node, reported, edge);
    if (offset !== undefined) return { spineIndex, document: contents.document, node, offset };
    // A page holding no text of its own starts, such as an illustration after a
    // section's last paragraph, at text on an earlier page: its first displayed content,
    // such as that image, follows.
    const shown = firstDisplayedAfter(host, contents.document, node);
    return { spineIndex, document: contents.document, ...(shown ?? { node, offset: reported }) };
  } catch {
    // The section was let go or changed since the place was found.
    return undefined;
  }
}

/**
 * Pages are looked for word by word, so in text without spaces, such as Japanese, a page
 * reports the start of a text node that begins on an earlier page and the
 * end of one that continues on a later page. When the first rendered character from a
 * page-start offset (or the last before a page-end offset) lies outside the reading
 * area, the offset moves to the first displayed character (or just past the last). A
 * page start whose node has characters from it rendered outside the reading area and
 * none inside is undefined.
 *
 * A node's characters before the reading area lie on one side of it and those after it
 * on the other, so the first (or last) displayed one is found by halving: a long
 * paragraph without spaces would otherwise be measured a character at a time.
 */
export function displayedTextOffset(
  host: HTMLElement,
  document: Document,
  node: Node,
  offset: number,
  edge: "start" | "end",
): number | undefined {
  const frame = document.defaultView?.frameElement;
  if (!frame || node.nodeType !== Node.TEXT_NODE) return offset;
  const text = (node as Text).data;
  const origin = frame.getBoundingClientRect();
  const area = host.getBoundingClientRect();
  const probe = document.createRange();
  const length = (index: number) => ((text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
  // The character holding an index, at the start of a surrogate pair.
  const character = (index: number) =>
    index > 0 && (text.codePointAt(index - 1) ?? 0) > 0xffff ? index - 1 : index;
  // Whether the character at an index is rendered, and if so, within the reading area or
  // on which side of it along each axis.
  const place = (index: number): "hidden" | "inside" | { x: number; y: number } => {
    probe.setStart(node, index);
    probe.setEnd(node, index + length(index));
    const box = probe.getClientRects?.()[0];
    if (!box?.width && !box?.height) return "hidden";
    if (withinArea(origin, area, box)) return "inside";
    const top = origin.top + box.top;
    const left = origin.left + box.left;
    return {
      x: left + box.width <= area.left ? -1 : left >= area.right ? 1 : 0,
      y: top + box.height <= area.top ? -1 : top >= area.bottom ? 1 : 0,
    };
  };
  const beside = (found: ReturnType<typeof place>, side: { x: number; y: number }) =>
    typeof found === "object" &&
    ((!!side.x && found.x === side.x) || (!!side.y && found.y === side.y));
  // The first rendered character from an index before a limit, if any.
  const rendered = (from: number, limit: number) => {
    for (let index = from; index < limit; index += length(index)) {
      const found = place(index);
      if (found !== "hidden") return { index, found };
    }
    return undefined;
  };
  if (edge === "start") {
    const first = rendered(offset, text.length);
    if (!first || first.found === "inside") return offset;
    const side = first.found;
    // Every rendered character before `low` lies on the earlier side; the first one
    // from `low` that does not is at or before `high`.
    let low = first.index + length(first.index);
    let high = text.length;
    while (low < high) {
      const middle = Math.max(low, character(Math.floor((low + high) / 2)));
      const next = rendered(middle, high);
      if (!next) high = middle;
      else if (beside(next.found, side)) low = next.index + length(next.index);
      else high = next.index;
    }
    const shown = rendered(low, text.length);
    return shown?.found === "inside" ? shown.index : undefined;
  }
  let last: { index: number; found: Exclude<ReturnType<typeof place>, "hidden"> } | undefined;
  for (let index = offset; index > 0 && !last;) {
    index = character(index - 1);
    const found = place(index);
    if (found !== "hidden") last = { index, found };
  }
  if (!last || last.found === "inside") return offset;
  const side = last.found;
  // The smallest index from which every rendered character before the last one lies on
  // the later side.
  let low = 0;
  let high = last.index;
  while (low < high) {
    const middle = Math.max(low, character(Math.floor((low + high) / 2)));
    const next = rendered(middle, high);
    if (!next || beside(next.found, side)) high = middle;
    else low = next.index + length(next.index);
  }
  for (let index = low; index > 0;) {
    index = character(index - 1);
    const found = place(index);
    if (found === "hidden") continue;
    return found === "inside" ? index + length(index) : offset;
  }
  return offset;
}

/** The element ID a fragment names; a malformed escape is kept as authored. */
function anchorId(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/**
 * Units and raw text of a parsed section before an authored anchor. A section start
 * or an absent anchor is the section's start.
 */
function anchorPosition(document: Document, fragment: string): AnchorPosition {
  const id = anchorId(fragment);
  const anchor = fragment ? document.getElementById(id) : null;
  if (!anchor || !document.body?.contains(anchor)) return { units: unitCounts(""), raw: 0 };
  const before = document.createRange();
  before.setStart(document.body, 0);
  before.setEnd(anchor, 0);
  return {
    units: unitCounts(readableText(document, { node: anchor, offset: 0 })),
    raw: before.toString().length,
    id,
  };
}

/** Whether the displayed page is the final page of the book's linear reading order. */
function atBookEnd(location: PageLocation | undefined, lastSpineIndex: number): boolean {
  if (!location?.end) return false;
  const endPage = location.end.displayed?.page ?? 1;
  const total = location.end.displayed?.total ?? 1;
  return !!location.atEnd || ((location.end.index ?? 0) >= lastSpineIndex && endPage >= total);
}

function textNodes(document: Document): Text[] {
  const nodes: Text[] = [];
  if (!document.body) return nodes;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** The locator's text measure: characters of every text node in the section body. */
function textLength(document: Document): number {
  return textNodes(document).reduce((sum, node) => sum + node.data.length, 0);
}

/** Fraction of a section's text before a point: independent of layout, fonts, and window size. */
function textProgress(document: Document, node: Node, offset: number): number | null {
  const body = document.body;
  if (!body?.contains(node)) return null;
  const total = textLength(document);
  if (!total) return 0;
  const before = document.createRange();
  before.setStart(body, 0);
  before.setEnd(node, offset);
  return before.toString().length / total;
}

const TEXT_AFTER_IMAGE_AFFINITY = 0.0001;

/**
 * Text immediately after an image can have the same text count as the image. Keep a
 * small affinity within the fraction when the ordinary restore would choose that
 * image, without moving the reading point or changing image locators.
 */
function continuousTextProgress(document: Document, node: Node, offset: number): number | null {
  const progress = textProgress(document, node, offset);
  if (progress === null || node.nodeType !== Node.TEXT_NODE || offset !== 0) return progress;
  if (progress === 0) {
    const mediaBefore = Array.from(document.body.querySelectorAll("img, svg, image, video")).some(
      (media) => !!(node.compareDocumentPosition(media) & Node.DOCUMENT_POSITION_PRECEDING),
    );
    if (!mediaBefore) return progress;
  } else {
    const restored = pointAtProgress(document, progress);
    if (!restored || restored.startContainer === node) return progress;
    const candidate = restored.startContainer.childNodes[restored.startOffset];
    if (
      candidate?.nodeType !== Node.ELEMENT_NODE ||
      !MEDIA_ELEMENTS.has((candidate as Element).localName)
    )
      return progress;
  }
  const total = textLength(document);
  return total ? Math.min(1, progress + TEXT_AFTER_IMAGE_AFFINITY / total) : progress;
}

/**
 * The reading point at a section's text fraction: the character with that much text
 * before it. Where only collapsible whitespace or markup lies there, such as between
 * blocks, it is the next image or character, so an image found again from its fraction
 * is that image rather than the text after it. An image directly followed by text, as
 * in running text, has that text's fraction and yields to it.
 */
function pointAtProgress(document: Document, progress: number): Range | null {
  const nodes = textNodes(document);
  if (!document.body || !nodes.length) return null;
  const measured = progress * nodes.reduce((sum, node) => sum + node.data.length, 0);
  // A small fractional marker says the reading point is the text just after an
  // image at this count; an exact count still resolves to the image itself.
  const afterImage =
    measured - Math.floor(measured) > TEXT_AFTER_IMAGE_AFFINITY / 2 &&
    measured - Math.floor(measured) < TEXT_AFTER_IMAGE_AFFINITY * 1.5;
  let remaining = afterImage ? Math.floor(measured) : Math.round(measured);
  // The earliest place with that much text before it, which can be a node's end.
  let index = 0;
  while (
    index < nodes.length - 1 &&
    (remaining > nodes[index].data.length || (afterImage && remaining === nodes[index].data.length))
  )
    remaining -= nodes[index++].data.length;
  const node = nodes[index];
  const offset = Math.min(remaining, node.data.length);
  const next = offset === node.data.length ? nodes[index + 1] : undefined;
  const point =
    renderedPointFrom(document.body, node, offset) ??
    (next ? { node: next, offset: 0 } : { node, offset });
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  return range;
}

/** A character other than collapsible whitespace, which renders nothing between blocks. */
const RENDERED_CHARACTER = /[^ \t\n\r\f]/;

/** The first image or rendered character at or after a text point, in reading order. */
function renderedPointFrom(body: Node, text: Text, offset: number): TextPoint | undefined {
  const within = text.data.slice(offset).search(RENDERED_CHARACTER);
  if (within >= 0) return { node: text, offset: offset + within };
  for (let node = followingNode(body, text, false); node;) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const media = MEDIA_ELEMENTS.has((node as Element).localName);
      const after = node.nextSibling;
      const inText =
        after?.nodeType === Node.TEXT_NODE && (after as Text).data.search(RENDERED_CHARACTER) === 0;
      if (media && !inText) return pointBefore(node);
      node = followingNode(body, node, !media);
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const found = (node as Text).data.search(RENDERED_CHARACTER);
      if (found >= 0) return { node, offset: found };
    }
    node = followingNode(body, node, false);
  }
  return undefined;
}

/** A reflow anchor's point, while its section document is still displayed. */
function anchorPoint(contents: SectionFrame, anchor: ReflowAnchor): Range | null {
  const point = anchor.point;
  if (!point || point.document !== contents.document) return null;
  if (!contents.document.body?.contains(point.node)) return null;
  const range = contents.document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  return range;
}

interface NormalizedPresentation {
  fontPair?: ReaderFontPair;
  fontFamilyGroup1?: ReaderSerifFont;
  fontFamilyGroup2?: ReaderSansFont;
  /** Undefined keeps the book's own, as in fixed-layout pages. */
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: number;
  paragraphIndent?: number;
  paragraphMargin?: number;
  /** Chosen spacing in CSS pixels; never 0, which keeps the book's own. */
  letterSpacing?: number;
  wordSpacing?: number;
  sideMargin?: number;
  maxWidth?: number;
  pageLayout?: ReaderPageLayout;
  maxHeight?: number;
  writingMode?: ReaderWritingMode;
  textOrientation?: ReaderTextOrientation;
  textJustification: boolean;
  prettyTextWrap: boolean;
  hideFurigana: boolean;
  furiganaStyle: ReaderFuriganaStyle;
  blurImage: boolean;
  blurMode: ReaderBlurMode;
  textColor?: string;
  selectionColor?: string;
  highlightColor?: string;
  viewMode: ReaderViewMode;
  vnParagraphs: number;
  vnTextSpeed: number;
  /** Whether images alone on their lines are centered, as in every reflowable book. */
  centerImages: boolean;
  /** A mode for each section's root only, keeping the modes the book sets inside it. */
  rootWritingMode?: ReaderWritingMode;
}

/** A chosen value, normalized, or undefined to keep the book's own. */
function chosen<Value>(value: unknown, normalize: (value: unknown) => Value): Value | undefined {
  return value === undefined || value === null ? undefined : normalize(value);
}

/**
 * The Reader always passes every choice. An absent one keeps the book's own, or
 * the automatic layout, as the contract allows.
 */
function normalizePresentation(presentation?: ReaderPresentation): NormalizedPresentation {
  return {
    fontPair:
      presentation?.fontPair &&
      isReaderFontChoice(presentation.fontPair.asian) &&
      isReaderFontChoice(presentation.fontPair.western)
        ? {
            ...presentation.fontPair,
            // Vertical text stands on its line's center (see `fontPairFaces`).
            vertical: presentation.writingMode === "vertical" || undefined,
            downloaded: presentation.fontPair.downloaded
              .filter((id) => googleFontFiles.some((f) => f.id === id))
              .sort(),
            uploaded: presentation.fontPair.uploaded?.filter(validUploadedFont),
            weights:
              presentation.fontPair.weights &&
              isFaceWeight(presentation.fontPair.weights.western) &&
              isFaceWeight(presentation.fontPair.weights.asian)
                ? presentation.fontPair.weights
                : undefined,
            systemFaces: presentation.fontPair.systemFaces?.filter(
              (f) =>
                validFontFamily(f.family) &&
                validFontFamily(f.name) &&
                isFaceWeight(f.weight) &&
                ["normal", "italic"].includes(f.style),
            ),
          }
        : undefined,
    fontFamilyGroup1: isReaderSerifFont(presentation?.fontFamilyGroup1)
      ? presentation.fontFamilyGroup1
      : undefined,
    fontFamilyGroup2: isReaderSansFont(presentation?.fontFamilyGroup2)
      ? presentation.fontFamilyGroup2
      : undefined,
    fontSize: normalizeFontSize(presentation?.fontSize),
    lineHeight: chosen(presentation?.lineHeight, normalizeLineHeight),
    fontWeight:
      presentation?.fontPair &&
      isFaceWeight(presentation.fontPair.weights?.western) &&
      isFaceWeight(presentation.fontPair.weights?.asian)
        ? fontPairBaseWeight(presentation.fontPair)
        : chosen(presentation?.fontWeight, normalizeFontWeight),
    paragraphIndent: chosen(presentation?.paragraphIndent, normalizeParagraphIndent),
    paragraphMargin: chosen(presentation?.paragraphMargin, normalizeParagraphMargin),
    letterSpacing: chosen(presentation?.letterSpacing, normalizeLetterSpacing) || undefined,
    wordSpacing: chosen(presentation?.wordSpacing, normalizeWordSpacing) || undefined,
    sideMargin: chosen(presentation?.sideMargin, normalizeSideMargin),
    maxWidth: chosen(presentation?.maxWidth, normalizeMaxWidth),
    pageLayout: chosen(presentation?.pageLayout, normalizePageLayout),
    maxHeight: chosen(presentation?.maxHeight, normalizeMaxHeight),
    writingMode: chosen(presentation?.writingMode, normalizeWritingMode),
    textOrientation: chosen(presentation?.textOrientation, normalizeTextOrientation),
    textJustification: presentation?.textJustification === true,
    prettyTextWrap: presentation?.prettyTextWrap === true,
    hideFurigana: presentation?.hideFurigana === true,
    furiganaStyle: isFuriganaStyle(presentation?.furiganaStyle)
      ? presentation.furiganaStyle
      : "hide",
    blurImage: presentation?.blurImage === true,
    blurMode: isBlurMode(presentation?.blurMode) ? presentation.blurMode : "all",
    textColor: chosenColor(presentation?.textColor),
    selectionColor: chosenColor(presentation?.selectionColor),
    highlightColor: chosenColor(presentation?.highlightColor),
    viewMode: normalizeViewMode(presentation?.viewMode),
    vnParagraphs: normalizeVnParagraphs(presentation?.vnParagraphs),
    vnTextSpeed: normalizeVnTextSpeed(presentation?.vnTextSpeed),
    centerImages: true,
  };
}

/** A chosen `#rrggbb` color in lowercase, or undefined to keep the book's own. */
function chosenColor(value: unknown): string | undefined {
  return isThemeColor(value) ? value.toLowerCase() : undefined;
}

/**
 * Whether two presentations lay a book out alike, differing at most in blurred images
 * and colors.
 */
function sameLayout(a: NormalizedPresentation, b: NormalizedPresentation): boolean {
  return (
    sameFontPair(a.fontPair, b.fontPair) &&
    a.fontFamilyGroup1 === b.fontFamilyGroup1 &&
    a.fontFamilyGroup2 === b.fontFamilyGroup2 &&
    a.fontSize === b.fontSize &&
    a.lineHeight === b.lineHeight &&
    a.fontWeight === b.fontWeight &&
    a.paragraphIndent === b.paragraphIndent &&
    a.paragraphMargin === b.paragraphMargin &&
    a.letterSpacing === b.letterSpacing &&
    a.wordSpacing === b.wordSpacing &&
    a.sideMargin === b.sideMargin &&
    a.maxWidth === b.maxWidth &&
    a.pageLayout === b.pageLayout &&
    a.maxHeight === b.maxHeight &&
    a.writingMode === b.writingMode &&
    a.textOrientation === b.textOrientation &&
    a.textJustification === b.textJustification &&
    a.prettyTextWrap === b.prettyTextWrap &&
    (a.hideFurigana && a.furiganaStyle === "hide") ===
      (b.hideFurigana && b.furiganaStyle === "hide") &&
    a.viewMode === b.viewMode &&
    (a.viewMode !== "vn" || a.vnParagraphs === b.vnParagraphs)
  );
}

/** Whether two presentations that lay a book out alike also style it alike. */
function sameStyle(a: NormalizedPresentation, b: NormalizedPresentation): boolean {
  return (
    a.hideFurigana === b.hideFurigana &&
    a.furiganaStyle === b.furiganaStyle &&
    a.vnTextSpeed === b.vnTextSpeed &&
    a.blurImage === b.blurImage &&
    a.blurMode === b.blurMode &&
    a.textColor === b.textColor &&
    a.selectionColor === b.selectionColor &&
    a.highlightColor === b.highlightColor
  );
}

const LINE_HEIGHT_ATTRIBUTE = "data-komori-line-height";
/** Records on a section's root the presentation it was last styled with. */
const PRESENTATION_ATTRIBUTE = "data-komori-presentation";

/** One presentation's identity, the same for equal presentations. */
function presentationKey(presentation: NormalizedPresentation): string {
  // A replacer key array also filters nested objects, losing the font pair's fields.
  return JSON.stringify(
    Object.fromEntries(Object.entries(presentation).sort(([a], [b]) => a.localeCompare(b))),
  );
}

const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const FONT_FAMILY_STYLE = "data-komori-font-family";
const OWN_FONT_FAMILY = "data-komori-own-font-family";

/** Replace families only; relative sizes, emphasis and ruby text remain the book's. */
function applyFontFamilies(
  document: Document,
  group1?: ReaderSerifFont,
  group2?: ReaderSansFont,
  pair?: ReaderFontPair,
): void {
  const existing = document.querySelector(`style[${FONT_FAMILY_STYLE}]`);
  const chosen = !!pair || group1 !== undefined || group2 !== undefined;
  const stack = pair ? fontPairStack(pair) : readerFontStack(group1, group2);
  const elements = [
    document.documentElement,
    ...document.querySelectorAll<HTMLElement>("body, body *"),
  ];
  for (const element of elements) {
    if (!element.style) continue;
    const own = element.getAttribute(OWN_FONT_FAMILY);
    if (!chosen) {
      if (own === null) continue;
      try {
        const [value, priority] = JSON.parse(own) as [string, string];
        element.style.removeProperty("font-family");
        if (value) element.style.setProperty("font-family", value, priority);
      } catch {
        /* Ignore a malformed presentation marker. */
      }
      element.removeAttribute(OWN_FONT_FAMILY);
    } else if (own !== null || element.style.getPropertyValue("font-family")) {
      if (own === null)
        element.setAttribute(
          OWN_FONT_FAMILY,
          JSON.stringify([
            element.style.getPropertyValue("font-family"),
            element.style.getPropertyPriority("font-family"),
          ]),
        );
      // Inline important font shorthands otherwise outrank the owned stylesheet.
      element.style.setProperty("font-family", stack, "important");
    }
  }
  if (!chosen) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElementNS(XHTML_NAMESPACE, "style");
  if (!existing) {
    style.setAttribute(FONT_FAMILY_STYLE, "");
    // The first important layer outranks even publisher layers and ID selectors.
    (document.head ?? document.documentElement).prepend(style);
  }
  style.textContent =
    keptFontFiles(pair ? fontPairFaces(pair) : group2 === "inter" ? readerInterFace : "") +
    `@layer komori-fonts { :root, :root body, :root body * { font-family: ${stack} !important; } }`;
}

/** Wait for the included font before measuring a reflow; unavailable local faces fall through. */
async function waitForReaderFonts(
  document: Document,
  presentation: NormalizedPresentation,
): Promise<void> {
  if (!document.fonts || (!presentation.fontPair && presentation.fontFamilyGroup2 !== "inter"))
    return;
  let loading: Promise<unknown> | undefined;
  try {
    loading = document.fonts.load(
      `${presentation.fontWeight ?? 400} ${presentation.fontSize ?? readerFontSize.default}px ${presentation.fontPair ? fontPairStack(presentation.fontPair) : '"Komori Reader Inter"'}`,
      "Reader 日本語漢字한글中文─…",
    );
  } catch {
    return;
  }
  // A section's frame already gone, as when the Reader closes while it loads, answers with nothing.
  if (!loading) return;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      loading.catch(() => undefined),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, 1500);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

// Every element inherits the root's line height, so a multiple follows each element's
// own font size. Ruby annotations keep their own spacing above or beside the text.
const LINE_HEIGHT_RULE =
  `:root[${LINE_HEIGHT_ATTRIBUTE}] body, ` +
  `:root[${LINE_HEIGHT_ATTRIBUTE}] body *:not(rt):not(rp) { line-height: inherit !important; }`;

/** Marks the style element holding the chosen side margin. */
const SIDE_MARGIN_STYLE = "data-komori-side-margin";

/**
 * Style a section: its base font size in pixels on its root element, its line height
 * when one is chosen, and its side margin. The book's relative sizes (em, rem, %)
 * follow the font size; sizes the book gives in absolute units do not. A chosen line
 * height replaces the book's own for all its text, and none restores the book's.
 */
function applyPresentation(document: Document, presentation: NormalizedPresentation): void {
  const root = document.documentElement;
  if (!root?.style) return;
  root.setAttribute(PRESENTATION_ATTRIBUTE, presentationKey(presentation));
  applyFontFamilies(
    document,
    presentation.fontFamilyGroup1,
    presentation.fontFamilyGroup2,
    presentation.fontPair,
  );
  applySideMargin(document, presentation.sideMargin);
  applyWritingMode(
    document,
    presentation.writingMode ?? presentation.rootWritingMode,
    presentation.writingMode === undefined,
  );
  root.toggleAttribute(
    VERTICAL_ROOT,
    root.style.getPropertyValue("writing-mode").startsWith("vertical"),
  );
  applyTextOrientation(document, presentation.textOrientation);
  applyHangingIndentLayout(document, presentation.writingMode);
  applyParagraphMargin(document, presentation.paragraphMargin);
  applyTextSpacing(document, presentation.letterSpacing, presentation.wordSpacing);
  applyColors(
    document,
    presentation.textColor,
    presentation.selectionColor,
    presentation.highlightColor,
  );
  applyImageCentering(document, presentation.centerImages);
  applyParagraphLayout(document, presentation.textJustification, presentation.prettyTextWrap);
  if (presentation.fontSize !== undefined)
    root.style.setProperty("font-size", `${presentation.fontSize}px`);
  // The marker keeps the root line height the book set itself, to restore it.
  const own = root.getAttribute(LINE_HEIGHT_ATTRIBUTE);
  if (presentation.lineHeight === undefined) {
    if (own === null) return;
    root.style.removeProperty("line-height");
    if (own) root.style.setProperty("line-height", own);
    root.removeAttribute(LINE_HEIGHT_ATTRIBUTE);
    return;
  }
  if (own === null) root.setAttribute(LINE_HEIGHT_ATTRIBUTE, root.style.lineHeight);
  root.style.setProperty("line-height", String(presentation.lineHeight), "important");
  if (!document.querySelector(`style[${LINE_HEIGHT_ATTRIBUTE}]`)) {
    const style = document.createElementNS(XHTML_NAMESPACE, "style");
    style.setAttribute(LINE_HEIGHT_ATTRIBUTE, "");
    style.textContent = LINE_HEIGHT_RULE;
    (document.head ?? root).append(style);
  }
}

/** Marks a section root set in vertical text, chosen or declared. */
const VERTICAL_ROOT = "data-komori-vertical";
/** Marks the style element holding a chosen writing mode. */
const WRITING_MODE_STYLE = "data-komori-writing-mode";
/** Keeps the root writing mode set inline before a chosen one replaced it. */
const OWN_WRITING_MODE = "data-komori-own-writing-mode";

/**
 * A chosen writing mode on the root, which gives the section's axis, and on
 * every element of the body, replacing the modes the book sets in its CSS or declares.
 * A mode for the root only leaves the elements inside it to the book. None restores the
 * root's own inline mode and removes the rule.
 */
function applyWritingMode(
  document: Document,
  mode: ReaderWritingMode | undefined,
  rootOnly = false,
): void {
  const root = document.documentElement;
  const existing = document.querySelector(`style[${WRITING_MODE_STYLE}]`);
  const own = root.getAttribute(OWN_WRITING_MODE);
  if (mode === undefined) {
    existing?.remove();
    if (own === null) return;
    root.style.removeProperty("writing-mode");
    if (own) root.style.setProperty("writing-mode", own);
    root.removeAttribute(OWN_WRITING_MODE);
    return;
  }
  const value = mode === "vertical" ? "vertical-rl" : "horizontal-tb";
  if (own === null)
    root.setAttribute(OWN_WRITING_MODE, root.style.getPropertyValue("writing-mode"));
  root.style.setProperty("writing-mode", value, "important");
  if (rootOnly) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElementNS(XHTML_NAMESPACE, "style");
  if (!existing) {
    style.setAttribute(WRITING_MODE_STYLE, "");
    (document.head ?? root).append(style);
  }
  // A layer's important rules outrank the book's own, however specific: a book that forces
  // its body vertical, as `html.vrtl body { writing-mode: vertical-rl !important }` does,
  // would otherwise lay its text out across a horizontal root's single page.
  style.textContent =
    "@layer komori-writing-mode { :root body, :root body * { writing-mode: inherit !important; -webkit-writing-mode: inherit !important; }" +
    // A document set right to left would run its vertical lines and pages upwards, where
    // they cannot be paged. Its text reads from the top; its own runs keep their direction.
    (mode === "vertical" ? " :root, :root body { direction: ltr !important; }" : "") +
    " }";
}

/**
 * Whether a horizontal section's columns run right to left. They are laid out on the
 * section's body, in the body's direction, and scrolled in its root, which takes the
 * body's direction: a book that sets `dir="rtl"` on its body alone would otherwise run
 * every page after its first out of the root's reach.
 */
function followBodyDirection(document: Document): boolean {
  const root = document.documentElement;
  const body = document.body ?? root;
  const view = document.defaultView;
  if (!root || !view) return false;
  const style = view.getComputedStyle(body);
  if (style.writingMode?.startsWith("vertical")) return false;
  if (body !== root && view.getComputedStyle(root).direction !== style.direction)
    root.style.setProperty("direction", style.direction, "important");
  return style.direction === "rtl";
}

/** Marks the style element holding a chosen text orientation. */
const TEXT_ORIENTATION_STYLE = "data-komori-text-orientation";

/**
 * A chosen text orientation on the root and every element of the body, replacing the
 * orientations the book sets in its CSS. It only affects vertical text, so a horizontal
 * section is laid out as before. None removes the rule, restoring the book's own.
 */
function applyTextOrientation(
  document: Document,
  orientation: ReaderTextOrientation | undefined,
): void {
  const existing = document.querySelector(`style[${TEXT_ORIENTATION_STYLE}]`);
  if (orientation === undefined) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElementNS(XHTML_NAMESPACE, "style");
  if (!existing) {
    style.setAttribute(TEXT_ORIENTATION_STYLE, "");
    (document.head ?? document.documentElement).append(style);
  }
  style.textContent =
    `:root, :root body, :root body * { text-orientation: ${orientation} !important; ` +
    `-webkit-text-orientation: ${orientation} !important; }`;
}

/** Marks the style element holding a chosen paragraph margin. */
const PARAGRAPH_MARGIN_STYLE = "data-komori-paragraph-margin";

/**
 * A chosen margin before and after every paragraph, along each paragraph's own block
 * direction: above and below in horizontal text, right and left in vertical text.
 * Headings and other blocks keep the book's spacing. None removes the rule, restoring
 * the book's own.
 */
function applyParagraphMargin(document: Document, margin: number | undefined): void {
  const existing = document.querySelector(`style[${PARAGRAPH_MARGIN_STYLE}]`);
  if (margin === undefined) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElementNS(XHTML_NAMESPACE, "style");
  if (!existing) {
    style.setAttribute(PARAGRAPH_MARGIN_STYLE, "");
    (document.head ?? document.documentElement).append(style);
  }
  style.textContent =
    `:root body p { margin-block-start: ${margin}px !important; ` +
    `margin-block-end: ${margin}px !important; }`;
}

/** Marks the style element holding the chosen letter and word spacing. */
const TEXT_SPACING_STYLE = "data-komori-text-spacing";

/**
 * Chosen letter and word spacing for all the section's text, replacing the book's own in
 * either writing mode; ruby annotations keep normal spacing beside their base. Combined
 * upright text (tate-chu-yoko) ignores spacing, as CSS requires. An important rule in the
 * first layer outranks the book's own important rules. None removes the rule.
 */
function applyTextSpacing(
  document: Document,
  letter: number | undefined,
  word: number | undefined,
): void {
  const existing = document.querySelector(`style[${TEXT_SPACING_STYLE}]`);
  if (letter === undefined && word === undefined) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElementNS(XHTML_NAMESPACE, "style");
  if (!existing) {
    style.setAttribute(TEXT_SPACING_STYLE, "");
    (document.head ?? document.documentElement).prepend(style);
  }
  const declarations = [
    letter !== undefined && `letter-spacing: ${letter}px !important;`,
    word !== undefined && `word-spacing: ${word}px !important;`,
  ]
    .filter(Boolean)
    .join(" ");
  style.textContent =
    `@layer komori-text-spacing { :root body, :root body *:not(rt):not(rp) { ${declarations} } ` +
    `:root body rt, :root body rp { letter-spacing: normal !important; word-spacing: normal !important; } }`;
}

/** Marks the style element holding the chosen colors. */
const COLORS_STYLE = "data-komori-colors";
/** The hue links are tinted toward, so they stay distinguishable from the text. */
const LINK_HUE = "#3d7be0";

/**
 * The chosen text color on the root and every element, links tinted toward a blue, and
 * the independently chosen selection (also a pointer lookup's match) and saved-passage colors. The book's own backgrounds
 * give way to the Reader's page, so its text keeps its contrast; images keep theirs. Important declarations in a layer
 * outrank the book's important ones whatever their specificity. Colors change no layout.
 */
function colorRules(
  text: string | undefined,
  selection: string | undefined,
  highlight: string | undefined,
): string {
  const rules: string[] = [];
  if (text !== undefined) {
    rules.push(
      ":root, :root body { background-color: transparent !important; }",
      ":root body *:not(img):not(svg):not(video) { background-color: transparent !important; }",
      `:root, :root body, :root body * { color: ${text} !important; }`,
      `:root body a[href], :root body a[href] * ` +
        `{ color: color-mix(in srgb, ${text} 60%, ${LINK_HUE}) !important; }`,
    );
  }
  // The selection paints as line marks, like saved passages; the browser's own stays clear.
  // A pointer lookup's match paints as selected text does.
  if (selection !== undefined)
    rules.push(
      ":root ::selection { background-color: transparent !important; }",
      `:root [${SELECTION_MARKS}] span { background-color: ${selection} !important; }`,
      `:root [${LOOKUP_MARKS}] span { background-color: ${selection} !important; }`,
      `:root [${SEARCH_MARKS}] span { background-color: ${selection} !important; }`,
    );
  if (highlight !== undefined)
    rules.push(
      // No child combinator: the section is serialized as XHTML before it shows,
      // which would turn ">" into a literal "&gt;" that matches nothing.
      `:root [${NOTE_MARKS}] span { background-color: ${highlight} !important; }`,
    );
  return rules.length ? `@layer komori-colors {\n${rules.join("\n")}\n}` : "";
}

/** Chosen colors on a section; none removes the style element. */
function applyColors(
  document: Document,
  text: string | undefined,
  selection: string | undefined,
  highlight: string | undefined,
): void {
  const existing = document.querySelector(`style[${COLORS_STYLE}]`);
  const rules = colorRules(text, selection, highlight);
  if (!rules) {
    existing?.remove();
    return;
  }
  if (existing?.textContent === rules) return;
  const style = existing ?? document.createElementNS(XHTML_NAMESPACE, "style");
  style.setAttribute(COLORS_STYLE, "");
  style.textContent = rules;
  if (!existing) (document.head ?? document.documentElement).append(style);
}

/** Marks the style element centering images. */
const CENTER_IMAGES_STYLE = "data-komori-center-images";
/** Marks the viewport-sized image limit used only by reflowable continuous views. */
const CONTINUOUS_IMAGE_STYLE = "data-komori-continuous-images";
/** Marks the outermost block of an image-only chapter heading. */
const IMAGE_HEADING = "data-komori-image-heading";
/** Marks a block whose lines hold images and no text. */
const IMAGE_BLOCK = "data-komori-image-block";
/** Marks an image between blocks, on a line of its own. */
const LONE_IMAGE = "data-komori-lone-image";
const BLOCK_ELEMENTS =
  "address, article, aside, blockquote, body, center, dd, div, dl, dt, figcaption, " +
  "figure, footer, header, li, main, nav, p, pre, section, td, th";
/** Elements after or before which an image starts a line of its own. */
const LINE_BREAKING_ELEMENTS = `${BLOCK_ELEMENTS}, h1, h2, h3, h4, h5, h6, hr, ol, table, ul`;

/** Marks the style showing VN's pointer: a click in the book reveals or reads on. */
const VN_CURSOR_STYLE = "data-komori-vn-cursor";

function applyVnCursor(document: Document, shown: boolean): void {
  const style = document.querySelector(`style[${VN_CURSOR_STYLE}]`);
  if (!shown) {
    style?.remove();
    return;
  }
  if (style) return;
  const created = document.createElementNS(XHTML_NAMESPACE, "style");
  created.setAttribute(VN_CURSOR_STYLE, "");
  created.textContent = ":root, :root body, :root body * { cursor: pointer !important; }";
  (document.head ?? document.documentElement).append(created);
}

/**
 * An element's left and right padding together, in pixels. Its resolved value lays out the
 * section, and in a continuous book every view before it, even when it is fixed; its
 * computed value, read through the typed object model, needs no layout, so the resolved
 * value is read only when that one is relative.
 */
function sidePadding(element: HTMLElement): number {
  const typed = element.computedStyleMap?.();
  const sides = ["padding-left", "padding-right"].map((property) => {
    const value = typed?.get(property) as Partial<CSSUnitValue> | undefined;
    return value?.unit === "px" && typeof value.value === "number" ? value.value : undefined;
  });
  if (sides[0] !== undefined && sides[1] !== undefined) return sides[0] + sides[1];
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return (parseFloat(style?.paddingLeft ?? "") || 0) + (parseFloat(style?.paddingRight ?? "") || 0);
}

/**
 * Keep intrinsic image proportions while limiting their box to the scrollable area, inside
 * the body's side padding, which holds horizontal text's margin.
 */
function applyContinuousImageSizing(
  document: Document,
  width: number | undefined,
  height: number | undefined,
): void {
  let style = document.querySelector(`style[${CONTINUOUS_IMAGE_STYLE}]`);
  if (!width || !height) {
    style?.remove();
    return;
  }
  const inner = Math.max(1, width - (document.body ? sidePadding(document.body) : 0));
  const rule =
    `:root body img, :root body svg { max-width: ${inner}px !important; ` +
    `max-height: ${height}px !important; object-fit: contain !important; }`;
  if (style?.textContent === rule) return;
  if (!style) {
    style = document.createElementNS(XHTML_NAMESPACE, "style");
    style.setAttribute(CONTINUOUS_IMAGE_STYLE, "");
    (document.head ?? document.documentElement).append(style);
  }
  style.textContent = rule;
}

/**
 * Centers every image alone on its line along the inline axis, horizontally in
 * horizontal text and vertically in vertical text. A block holding images and no text
 * centers its lines, without indentation, and the images' auto inline margins center
 * those the book displays as blocks; an image between blocks takes auto inline margins.
 * Images in running text stay inline, and images in headings are left to the book. The
 * book's own sizing is kept. Sections are marked from their markup, before layout, and
 * only a section with such images takes the rule.
 */
function applyImageCentering(document: Document, center: boolean): void {
  const body = document.body;
  if (!center || !body || document.querySelector(`style[${CENTER_IMAGES_STYLE}]`)) return;
  for (const image of Array.from(body.querySelectorAll("img, svg"))) {
    if (
      image.parentElement?.closest("svg") ||
      isTextImage(image) ||
      image.closest("h1, h2, h3, h4, h5, h6")
    )
      continue;
    const block = image.closest(BLOCK_ELEMENTS);
    if (!block) continue;
    if (!block.textContent?.trim()) block.setAttribute(IMAGE_BLOCK, "");
    else if (image.parentElement === block && betweenBlocks(image))
      image.setAttribute(LONE_IMAGE, "");
  }
  if (!document.querySelector(`[${IMAGE_BLOCK}], [${LONE_IMAGE}]`)) return;
  const style = document.createElementNS(XHTML_NAMESPACE, "style");
  style.setAttribute(CENTER_IMAGES_STYLE, "");
  style.textContent =
    `:root body [${IMAGE_BLOCK}] { text-align: center !important; text-indent: 0 !important; } ` +
    `:root body [${IMAGE_BLOCK}] img, :root body [${IMAGE_BLOCK}] svg, ` +
    `:root body [${LONE_IMAGE}] { margin-inline: auto !important; }`;
  (document.head ?? document.documentElement).append(style);
}

/** Marks a chapter heading or section break, and each block around it holding nothing else. */
const HEADING = "data-komori-heading";
/** Marks the style element centering chapter headings. */
const CENTER_HEADINGS_STYLE = "data-komori-center-headings";
/** Marks a heading image whose drawn content is moved to the center of its box. */
const INK_CENTERED = "data-komori-ink-centered";
/** Marks a text heading whose ideographic spaces at either end would push it off center. */
const HEADING_LEAD = "data-komori-heading-lead";
const HEADING_ELEMENTS = "h1, h2, h3, h4, h5, h6";
const HEADING_BLOCKS = `${BLOCK_ELEMENTS}, ${HEADING_ELEMENTS}`;
/** More characters than a chapter title holds, so a targeted passage of text is not centered. */
const HEADING_LENGTH_LIMIT = 100;
// Two ID-like selectors outrank the book's own rules, including the indentation Komori
// repeats from them, whatever their order.
const OUTRANK = ":not(#komori-heading):not(#komori-heading)";
/** What may decorate a section number: －３－, 《２》, #1. */
const NUMBER_DECORATION = "[-－―—‐─~〜～#＃§・.．*＊()（）[\\]［］〈〉《》【】〔〕]{0,2}";
/**
 * A section number, as Japanese books number the parts of a chapter: 7, ７, 001, 三, Ⅱ, IV, 第2節,
 * decorated or not.
 */
const SECTION_NUMBER = new RegExp(
  `^${NUMBER_DECORATION}第?(?:[0-9０-９]{1,3}|[〇一二三四五六七八九十百]{1,4}|[Ⅰ-Ⅻ]|[IVX]{1,5})` +
    `[節話]?${NUMBER_DECORATION}$`,
  "u",
);
/** A scene break drawn in symbols: ◇, ＊＊＊, ◆◇◆, †. */
const SECTION_ORNAMENT = /^[◆◇◈＊*☆★●○◎■□▲△▼▽♦♢※†‡✿❀✽✻❖⁂]{1,9}$/u;
/** Where a number or symbol in a cell or list item is data, not a section break. */
const TABULAR = "table, ul, ol, dl";

/**
 * Centers each chapter heading of a section along the inline axis: the block a contents
 * entry's anchor begins, or, for an entry opening the section, its first h1-h6 when no text
 * comes before it, or its first text when that reads as the entry's label. Each section break
 * standing alone between a chapter's parts, a number or a row of symbols, is centered the same
 * way. The heading and the blocks around it holding nothing else center their lines and lose
 * their inline indentation, margins, and padding, and its images take auto inline margins.
 * Sizes and block spacing stay the book's. A block too long for a title is left alone. Returns
 * the headings' images.
 */
function applyHeadingCentering(
  document: Document,
  anchors: ReadonlyMap<string, readonly string[]> | undefined,
): Element[] {
  const body = document.body;
  if (!body) return [];
  if (!document.querySelector(`style[${CENTER_HEADINGS_STYLE}]`)) {
    for (const [fragment, labels] of anchors ?? []) {
      const heading = headingAt(document, body, fragment, labels);
      if (heading) markHeading(heading, body);
    }
    for (const marker of sectionBreaks(body)) markHeading(marker, body);
    if (!document.querySelector(`[${HEADING}]`)) return [];
    const style = document.createElementNS(XHTML_NAMESPACE, "style");
    style.setAttribute(CENTER_HEADINGS_STYLE, "");
    style.textContent =
      `:root body [${HEADING}]${OUTRANK} { text-align: center !important; ` +
      "text-align-last: auto !important; text-indent: 0 !important; " +
      "margin-inline: auto !important; padding-inline: 0 !important; } " +
      `:root body [${HEADING}][${HEADING_LEAD}]${OUTRANK} ` +
      "{ text-indent: var(--komori-heading-lead) !important; } " +
      `:root body [${HEADING}] img${OUTRANK}, :root body [${HEADING}] svg${OUTRANK} ` +
      "{ margin-inline: auto !important; } " +
      ":root body [data-komori-text-heading] { zoom: 1.1; } " +
      INK_SHIFT_RULE;
    (document.head ?? document.documentElement).append(style);
  }
  return Array.from(document.querySelectorAll(`[${HEADING}] img`));
}

/** Marks a heading and each block around it that holds nothing else. */
function markHeading(heading: Element, body: HTMLElement): void {
  heading.setAttribute(HEADING, "");
  // Only the text title scales, once; authored child hierarchy remains relative.
  if (heading.textContent?.trim()) {
    heading.setAttribute("data-komori-text-heading", "");
    centerSpacedLine(heading);
  }
  let outermost = heading;
  for (
    let wrapper = heading.parentElement;
    wrapper && wrapper !== body && wrapper.matches(BLOCK_ELEMENTS) && holdsOnly(wrapper, heading);
    wrapper = wrapper.parentElement
  ) {
    wrapper.setAttribute(HEADING, "");
    outermost = wrapper;
  }
  if (!heading.textContent?.trim() && heading.querySelector("img"))
    outermost.setAttribute(IMAGE_HEADING, "");
}

/**
 * Japanese books often place a heading with ideographic spaces (U+3000) before it, such as five
 * before `７`, which do not collapse and would push a centered line off center. A first-line
 * indentation of the spaces after it less those before it centers the rest; spaces after a line
 * break are left.
 */
function centerSpacedLine(heading: Element): void {
  // A book's element belongs to its own frame, so it is not this window's HTMLElement.
  const style = (heading as HTMLElement).style as CSSStyleDeclaration | undefined;
  if (!style || heading.querySelector(HEADING_BLOCKS)) return;
  const text = readingFreeText(heading).replace(/^[^\S\u3000]+|[^\S\u3000]+$/g, "");
  const count = (spaces: string | undefined) => (spaces ?? "").replace(/[^\u3000]/g, "").length;
  const before = count(text.match(/^\s+/)?.[0]);
  const after = heading.querySelector("br") ? 0 : count(text.match(/\s+$/)?.[0]);
  if (before === after || before + after === text.length) return;
  heading.setAttribute(HEADING_LEAD, "");
  style.setProperty("--komori-heading-lead", `${after - before}em`);
}

/** An element's text without ruby readings. */
function readingFreeText(element: Element): string {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (!node.parentElement?.closest("rt, rp")) text += (node as Text).data;
  return text;
}

/** Text compared as a contents label: full-width forms unified, readings and spaces gone. */
const plainLabel = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");

/** Whether a block's text reads as one of an entry's labels, or as part of one. */
function namesEntry(element: Element, labels: readonly string[]): boolean {
  const text = plainLabel(readingFreeText(element));
  return (
    !!text &&
    labels.some((label) => {
      const name = plainLabel(label);
      return !!name && (name.includes(text) || text.includes(name));
    })
  );
}

/**
 * The chapter heading a contents anchor begins, or, for an entry opening the section, the
 * section's first heading, or its first text block when that reads as the entry's label.
 */
function headingAt(
  document: Document,
  body: HTMLElement,
  fragment: string,
  labels: readonly string[],
): Element | null {
  let heading: Element | null;
  let target: Element | null = null;
  if (fragment) {
    let id = fragment;
    try {
      id = decodeURIComponent(fragment);
    } catch {
      // Keep a malformed escape as authored.
    }
    target = document.getElementById(id);
    if (!target || !body.contains(target)) return null;
  }
  // An anchor on the body opens the section as an entry without one does.
  const opening = !target || target === body;
  if (opening) {
    const first = Array.from(body.querySelectorAll(HEADING_ELEMENTS)).find(hasContent);
    heading = target = first && !textBefore(body, first) ? first : firstTextBlock(body, labels);
  } else {
    target = target as Element;
    heading = target.matches(HEADING_BLOCKS) ? target : null;
    // An empty anchor just before a heading, as converters leave, marks that heading: any
    // element, or an empty block (`<h4 id="toc"></h4><p>Prologue</p>`) when the heading
    // reads as the entry's label.
    if (!hasContent(target)) {
      const next = nextContent(target);
      if (next?.matches(HEADING_BLOCKS) && (!heading || namesEntry(next, labels)))
        heading = target = next;
    }
    heading ??= target.parentElement?.closest(HEADING_BLOCKS) ?? null;
  }
  if (!heading || !target || heading === body || !body.contains(heading)) return null;
  if (!hasContent(heading)) return null;
  // No text comes before the anchor in its heading, or before a section's first heading.
  if (textBefore(opening ? body : heading, target)) return null;
  return (heading.textContent ?? "").replace(/\s+/g, "").length <= HEADING_LENGTH_LIMIT
    ? heading
    : null;
}

/** Whether text comes before an element within another holding it. */
function textBefore(scope: Element, target: Element): boolean {
  if (scope === target) return false;
  const before = target.ownerDocument.createRange();
  before.setStart(scope, 0);
  before.setEndBefore(target);
  return !!before.toString().trim();
}

/** The block of a section's first text, when that text reads as one of the entry's labels. */
function firstTextBlock(body: HTMLElement, labels: readonly string[]): Element | null {
  if (!labels.length) return null;
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node as Text).data.trim()) continue;
    const block = node.parentElement?.closest(HEADING_BLOCKS);
    return block && block !== body && namesEntry(block, labels) ? block : null;
  }
  return null;
}

/**
 * The section breaks of a section: a block holding only a row of symbols, or only a number
 * that begins a part of the chapter (an h1-h6, or a block with nothing but blank lines or a
 * heading before it), outside tables and lists and not already a heading.
 */
function sectionBreaks(body: HTMLElement): Element[] {
  return Array.from(body.querySelectorAll(HEADING_BLOCKS)).filter((block) => {
    if (
      (block.textContent?.length ?? 0) > 64 ||
      block.closest(`[${HEADING}], ${TABULAR}`) ||
      block.querySelector(`${HEADING_BLOCKS}, img, svg, a[href], [${HEADING}]`)
    )
      return false;
    const text = readingFreeText(block).replace(/\s+/g, "");
    if (!text) return false;
    if (SECTION_ORNAMENT.test(text)) return true;
    if (!SECTION_NUMBER.test(text)) return false;
    if (block.matches(HEADING_ELEMENTS)) return true;
    let holder = block;
    while (
      holder.parentElement &&
      holder.parentElement !== body &&
      holder.parentElement.matches(BLOCK_ELEMENTS) &&
      holdsOnly(holder.parentElement, block)
    )
      holder = holder.parentElement;
    return blankBefore(holder);
  });
}

/** Whether nothing but blank blocks or a heading comes just before an element in its parent. */
function blankBefore(element: Element): boolean {
  for (let node = element.previousSibling; node; node = node.previousSibling) {
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node as Text).data.trim()) return false;
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const sibling = node as Element;
    if (hasContent(sibling)) return sibling.hasAttribute(HEADING);
    return true;
  }
  return true;
}

/** Whether an element holds text or an image. */
function hasContent(element: Element): boolean {
  return !!element.textContent?.trim() || !!element.querySelector("img, svg");
}

/** The element after another, skipping whitespace and empty elements, unless text comes first. */
function nextContent(element: Element): Element | null {
  for (let node = element.nextSibling; node; node = node.nextSibling) {
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node as Text).data.trim()) return null;
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    if (hasContent(node as Element) || (node as Element).matches("img, svg"))
      return node as Element;
  }
  return null;
}

/** Whether a block holds a heading and nothing else of its own. */
function holdsOnly(block: Element, heading: Element): boolean {
  return (
    block.textContent?.trim() === heading.textContent?.trim() &&
    block.querySelectorAll("img, svg").length === heading.querySelectorAll("img, svg").length
  );
}

const INK_X = "--komori-ink-x";
const INK_Y = "--komori-ink-y";
/**
 * Moves a heading image's drawn content along the inline axis, horizontally in
 * horizontal text and vertically in vertical text, without changing its layout: a
 * translation by the content's share of the box, with the blank part moved past the
 * box's edge clipped away.
 */
const INK_SHIFT_RULE =
  `:root body [${HEADING}] img[${INK_CENTERED}]${OUTRANK} { ` +
  `transform: translateX(var(${INK_X})) !important; clip-path: inset(0 ` +
  `max(0%, var(${INK_X})) 0 max(0%, calc(-1 * var(${INK_X})))) !important; } ` +
  `:root[${VERTICAL_ROOT}] body [${HEADING}] img[${INK_CENTERED}]${OUTRANK} { ` +
  `transform: translateY(var(${INK_Y})) !important; clip-path: inset(` +
  `max(0%, calc(-1 * var(${INK_Y}))) 0 max(0%, var(${INK_Y})) 0) !important; }`;

/** Keeps a heading image's measured content shift on the image, for either writing mode. */
function applyInkShift(image: Element, shift: InkShift): void {
  const style = (image as HTMLElement).style;
  if (!style || image.hasAttribute(INK_CENTERED)) return;
  const percent = (share: number) => `${Number((share * 100).toFixed(3))}%`;
  style.setProperty(INK_X, percent(shift.x));
  style.setProperty(INK_Y, percent(shift.y));
  image.setAttribute(INK_CENTERED, "");
}

/** Whether nothing but whitespace or line breaks lies between an element and the blocks around it. */
function betweenBlocks(element: Element): boolean {
  const alone = (step: (node: Node) => Node | null): boolean => {
    for (let node = step(element); node; node = step(node)) {
      if (node.nodeType === Node.COMMENT_NODE) continue;
      if (node.nodeType === Node.TEXT_NODE) {
        if ((node as Text).data.trim()) return false;
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if ((node as Element).localName === "br") continue;
      return (node as Element).matches(LINE_BREAKING_ELEMENTS);
    }
    return true;
  };
  return alone((node) => node.previousSibling) && alone((node) => node.nextSibling);
}

/**
 * A chosen side margin on the body's left and right. A vertical page's sides are
 * padded by a fixed 20px; this replaces it, up to a quarter of the page's width, the
 * iframe being as wide as the page. A horizontal page keeps the padding set
 * inline as important from the column gap, which already holds the chosen margin.
 * None removes it.
 */
function applySideMargin(document: Document, margin: number | undefined): void {
  const existing = document.querySelector(`style[${SIDE_MARGIN_STYLE}]`);
  if (margin === undefined) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElementNS(XHTML_NAMESPACE, "style");
  if (!existing) {
    style.setAttribute(SIDE_MARGIN_STYLE, "");
    (document.head ?? document.documentElement).append(style);
  }
  const value = `min(${margin}px, 25vw)`;
  style.textContent = `body { padding-left: ${value} !important; padding-right: ${value} !important; }`;
}

/** The book's own declarations that a chosen presentation adjusts. */
const STYLE_PROPERTIES = ["font-weight", "text-indent"] as const;

/** One font-weight or text-indent declaration of the book's CSS. */
interface StyleRule {
  property: (typeof STYLE_PROPERTIES)[number];
  selector: string;
  value: string;
  important: boolean;
  /** The enclosing conditional rules' preludes, outermost first, such as `@media screen`. */
  conditions: string[];
}

/** Marks the style element holding the chosen font weight's rules. */
const FONT_WEIGHT_STYLE = "data-komori-font-weight";
/** Keeps an element's own inline font weight while a chosen weight replaces it. */
const OWN_FONT_WEIGHT = "data-komori-own-font-weight";

/** A stylesheet link's archive path, resolved against its section's archive path. */
function archivePath(href: string, sectionUrl: string): string | undefined {
  try {
    const base = new URL(sectionUrl, "https://komori-book.invalid/");
    const resolved = new URL(href, base);
    return resolved.origin === base.origin ? resolved.pathname : undefined;
  } catch {
    return undefined;
  }
}

/** A stylesheet's imports, resolved to archive paths, and its own rules, in order. */
interface Stylesheet {
  imports: { path: string; media: string }[];
  rules: StyleRule[];
}

/** The imports and own rules of CSS text whose relative imports resolve against a base. */
function ownStylesheet(text: string, baseUrl: string | undefined): Stylesheet {
  const imports = cssImports(text).flatMap(({ href, media }) => {
    const path = baseUrl ? archivePath(href, baseUrl) : undefined;
    return path ? [{ path, media }] : [];
  });
  return { imports, rules: parseStyleRules(text) };
}

/** How deep stylesheet imports are followed, counting a section's link as one. */
const MAX_IMPORT_DEPTH = 16;
/** The most imports and rules one section's stylesheets expand to. */
const MAX_STYLE_EXPANSION = 10_000;

/**
 * The stylesheets CSS text imports, in order, with any media they are limited to. It
 * scans in time linear in the text, whatever the text, as a book's CSS may be hostile.
 */
export function cssImports(text: string): { href: string; media: string }[] {
  const imports: { href: string; media: string }[] = [];
  const css = withoutCssComments(text);
  const keyword = /@import/gi;
  for (let match = keyword.exec(css); match; match = keyword.exec(css)) {
    const start = match.index + match[0].length;
    const end = css.indexOf(";", start);
    if (end < 0) break;
    keyword.lastIndex = end + 1;
    const found = cssImport(css.slice(start, end));
    if (found) imports.push(found);
  }
  return imports;
}

/** One import's target and media, from the text between `@import` and its `;`. */
function cssImport(rule: string): { href: string; media: string } | undefined {
  if (!/^\s/.test(rule)) return undefined;
  const text = rule.trimStart();
  let target: string;
  let rest: string;
  if (/^url\(/i.test(text)) {
    const close = text.indexOf(")");
    if (close < 0) return undefined;
    target = text.slice(4, close).trim();
    rest = text.slice(close + 1);
    const quote = target[0];
    if (quote === '"' || quote === "'") {
      if (target.length < 2 || !target.endsWith(quote)) return undefined;
      target = target.slice(1, -1);
    }
    if (/['"]/.test(target)) return undefined;
  } else if (text.startsWith('"') || text.startsWith("'")) {
    const close = text.indexOf(text[0], 1);
    if (close < 0) return undefined;
    target = text.slice(1, close);
    rest = text.slice(close + 1);
  } else {
    return undefined;
  }
  const href = target.trim();
  return href ? { href, media: rest.trim() } : undefined;
}

/** CSS text without its comments; a comment left open runs to the end. */
function withoutCssComments(text: string): string {
  const kept: string[] = [];
  let from = 0;
  for (let start = text.indexOf("/*"); start >= 0; start = text.indexOf("/*", from)) {
    kept.push(text.slice(from, start));
    const end = text.indexOf("*/", start + 2);
    if (end < 0) return kept.join("");
    from = end + 2;
  }
  kept.push(text.slice(from));
  return kept.join("");
}

/** The font-weight and text-indent declarations of a stylesheet's own rules, in order. */
function parseStyleRules(text: string): StyleRule[] {
  // A constructed stylesheet parses the book's CSS without applying it or loading imports.
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(text);
  } catch {
    return [];
  }
  const rules: StyleRule[] = [];
  const visit = (list: CSSRuleList | undefined, conditions: string[]) => {
    for (const rule of Array.from(list ?? [])) {
      if ("selectorText" in rule && "style" in rule) {
        const declarations = (rule as CSSStyleRule).style;
        for (const property of STYLE_PROPERTIES) {
          const value = declarations.getPropertyValue(property);
          if (!value) continue;
          rules.push({
            property,
            selector: (rule as CSSStyleRule).selectorText,
            value,
            important: declarations.getPropertyPriority(property) === "important",
            conditions,
          });
        }
      } else if ("cssRules" in rule) {
        // Conditional group rules, such as @media and @supports, keep their condition.
        const prelude = rule.cssText.slice(0, rule.cssText.indexOf("{")).trim();
        if (prelude.startsWith("@media") || prelude.startsWith("@supports")) {
          visit((rule as CSSGroupingRule).cssRules, [...conditions, prelude]);
        }
      }
    }
  };
  visit(sheet.cssRules, []);
  return rules;
}

/**
 * A book weight moved by the chosen weight's distance from normal (400), or undefined
 * for relative weights such as `bolder`, which already follow the text around them.
 */
function shiftedWeight(value: string, shift: number): number | undefined {
  const weight = value.trim().toLowerCase();
  const numeric =
    weight === "normal"
      ? 400
      : weight === "bold"
        ? 700
        : /^\d+(\.\d+)?$/.test(weight)
          ? Number(weight)
          : Number.NaN;
  if (!Number.isFinite(numeric)) return undefined;
  return Math.min(1000, Math.max(1, Math.round(numeric + shift)));
}

/** A book rule again with another value, inside the same conditional rules. */
function repeatedRule(rule: StyleRule, value: string): string {
  const priority = rule.important ? " !important" : "";
  let text = `${rule.selector} { ${rule.property}: ${value}${priority}; }`;
  for (const condition of [...rule.conditions].reverse()) text = `${condition} { ${text} }`;
  return text;
}

/** The chosen weight's rules: each of the book's own weight rules again, shifted. */
function fontWeightStyle(rules: readonly StyleRule[], weight: number): string {
  const shift = weight - readerFontWeight.normal;
  // Normal text, and the headings and table headers browsers make bold themselves.
  const css = [
    `html { font-weight: ${weight}; }`,
    `h1, h2, h3, h4, h5, h6, th { font-weight: ${shiftedWeight("bold", shift)}; }`,
  ];
  // The same selectors later in the cascade replace each book rule with its shifted
  // weight, keeping the book's own specificity and order between them.
  for (const rule of rules) {
    if (rule.property !== "font-weight") continue;
    const shifted = shiftedWeight(rule.value, shift);
    if (shifted !== undefined) css.push(repeatedRule(rule, String(shifted)));
  }
  return css.join("\n");
}

/**
 * Set a section's font weight: the chosen weight for its normal text, with every weight
 * the book sets shifted by as much, so its bold text stays bolder. No chosen weight
 * restores the book's own. Before its rules are collected, only normal text and the
 * elements browsers make bold are shifted.
 */
function applyFontWeight(
  document: Document,
  rules: readonly StyleRule[] | undefined,
  weight: number | undefined,
): void {
  const root = document.documentElement;
  if (!root) return;
  let style = document.querySelector(`style[${FONT_WEIGHT_STYLE}]`);
  if (weight === undefined) style?.remove();
  else {
    if (!style) {
      style = document.createElementNS(XHTML_NAMESPACE, "style");
      style.setAttribute(FONT_WEIGHT_STYLE, "");
      (document.head ?? root).append(style);
    }
    style.textContent = fontWeightStyle(rules ?? [], weight);
  }
  // Inline weights outrank every stylesheet, so they are shifted in place.
  const shift = weight === undefined ? 0 : weight - readerFontWeight.normal;
  for (const element of Array.from(
    document.querySelectorAll(`[style*="font"], [${OWN_FONT_WEIGHT}]`),
  )) {
    const inline = (element as HTMLElement).style;
    if (!inline) continue;
    let own = element.getAttribute(OWN_FONT_WEIGHT);
    if (own === null) {
      own = inline.getPropertyValue("font-weight");
      if (!own || weight === undefined) continue;
      element.setAttribute(OWN_FONT_WEIGHT, own);
    }
    const priority = inline.getPropertyPriority("font-weight");
    const shifted = weight === undefined ? undefined : shiftedWeight(own, shift);
    inline.setProperty("font-weight", shifted === undefined ? own : String(shifted), priority);
    if (weight === undefined) element.removeAttribute(OWN_FONT_WEIGHT);
  }
}

/** Set a section's font weight and paragraph indentation from the book's own rules. */
function applyBookStyles(
  document: Document,
  rules: readonly StyleRule[] | undefined,
  presentation: NormalizedPresentation,
): void {
  applyFontWeight(document, rules, presentation.fontWeight);
  applyParagraphIndent(document, rules, presentation.paragraphIndent);
  if (presentation.fontPair?.weights) {
    const weights = new Set([
      1,
      100,
      200,
      300,
      400,
      500,
      600,
      700,
      800,
      900,
      1000,
      presentation.fontWeight!,
    ]);
    for (const rule of rules ?? []) {
      if (rule.property === "font-weight") {
        const weight = shiftedWeight(rule.value, presentation.fontWeight! - 400);
        if (weight !== undefined) weights.add(weight);
      }
    }
    // Computed weights include inherited/relative emphasis and inline shorthands.
    const view = document.defaultView;
    for (const element of document.querySelectorAll<HTMLElement>("html, body, body *")) {
      const inline = Number(element.style?.fontWeight);
      if (inline >= 1 && inline <= 1000) weights.add(inline);
      const computed = Number(view?.getComputedStyle(element).fontWeight);
      if (computed >= 1 && computed <= 1000) weights.add(computed);
    }
    const style = document.querySelector(`style[${FONT_FAMILY_STYLE}]`);
    if (style)
      style.textContent =
        keptFontFiles(fontPairFaces(presentation.fontPair, [...weights])) +
        `@layer komori-fonts { :root, :root body, :root body * { font-family: ${fontPairStack(presentation.fontPair)} !important; } }`;
  }
}

/** Marks the style element holding the chosen paragraph indentation's rules. */
const PARAGRAPH_INDENT_STYLE = "data-komori-paragraph-indent";
/** Marks a paragraph indented by a leading ideographic space, as Japanese books do. */
const SPACE_INDENTED = "data-komori-space-indent";
/** Keeps an element's own inline indentation while a chosen one replaces it. */
const OWN_TEXT_INDENT = "data-komori-own-text-indent";
const IDEOGRAPHIC_SPACE = "　";

/** Whether a CSS length starts its line further in: a positive number with any unit. */
function positiveIndent(value: string): boolean {
  const match = /^\+?(\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:[a-z]+|%)?$/i.exec(value.trim());
  return !!match && Number.parseFloat(match[1]) > 0;
}

/** Whether a CSS length hangs its first line out, as lists and notes do. */
function hangingIndent(value: string): boolean {
  return /^-(\d|\.\d)/.test(value.trim());
}

/**
 * The chosen indentation's rules: each of the book's own text-indent rules again, with
 * every positive indentation replaced by the chosen one, keeping the book's specificity
 * and order between them. A leading ideographic space counts towards the indentation.
 */
function paragraphIndentStyle(rules: readonly StyleRule[], indent: number): string {
  const css = rules
    .filter((rule) => rule.property === "text-indent")
    .map((rule) => repeatedRule(rule, positiveIndent(rule.value) ? `${indent}em` : rule.value));
  css.push(`p[${SPACE_INDENTED}] { text-indent: ${indent - 1}em !important; }`);
  return css.join("\n");
}

/** Whether a paragraph's readable text begins with an ideographic space. */
function startsWithIdeographicSpace(paragraph: Element): boolean {
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest("rt, rp")) continue;
    const text = (node as Text).data.replace(/^[\t\n\f\r ]+/, "");
    if (text) return text.startsWith(IDEOGRAPHIC_SPACE);
  }
  return false;
}

/** Whether an element or one it inherits from matches a selector of the book's. */
function withinSelector(element: Element, selector: string): boolean {
  try {
    return !!element.closest(selector);
  } catch {
    // Selectors with pseudo-elements, such as ::first-line, match no element.
    return false;
  }
}

/**
 * Set a section's paragraph indentation: the chosen indentation, in em of each
 * paragraph's font size, replaces every positive indentation the book sets. A paragraph
 * that begins with an ideographic space is indented by that space plus its text-indent,
 * so together they make the chosen indentation, unless the book hangs it. Paragraphs the
 * book does not indent, and hanging indentation, are kept. No chosen indentation
 * restores the book's own.
 */
function applyParagraphIndent(
  document: Document,
  rules: readonly StyleRule[] | undefined,
  indent: number | undefined,
): void {
  const root = document.documentElement;
  if (!root) return;
  let style = document.querySelector(`style[${PARAGRAPH_INDENT_STYLE}]`);
  if (indent === undefined) {
    style?.remove();
    for (const paragraph of Array.from(document.querySelectorAll(`[${SPACE_INDENTED}]`)))
      paragraph.removeAttribute(SPACE_INDENTED);
  } else {
    if (!style) {
      style = document.createElementNS(XHTML_NAMESPACE, "style");
      style.setAttribute(PARAGRAPH_INDENT_STYLE, "");
      (document.head ?? root).append(style);
    }
    style.textContent = paragraphIndentStyle(rules ?? [], indent);
    const hanging = (rules ?? [])
      .filter((rule) => rule.property === "text-indent" && hangingIndent(rule.value))
      .map((rule) => rule.selector);
    for (const paragraph of Array.from(document.body?.querySelectorAll("p") ?? [])) {
      if (
        !paragraph.hasAttribute(SPACE_INDENTED) &&
        startsWithIdeographicSpace(paragraph) &&
        !hanging.some((selector) => withinSelector(paragraph, selector))
      )
        paragraph.setAttribute(SPACE_INDENTED, "");
    }
  }
  // Inline indentation outranks every stylesheet, so it is replaced in place.
  for (const element of Array.from(
    document.querySelectorAll(`[style*="text-indent"], [${OWN_TEXT_INDENT}]`),
  )) {
    const inline = (element as HTMLElement).style;
    if (!inline) continue;
    let own = element.getAttribute(OWN_TEXT_INDENT);
    if (own === null) {
      own = inline.getPropertyValue("text-indent");
      if (indent === undefined || !positiveIndent(own)) continue;
      element.setAttribute(OWN_TEXT_INDENT, own);
    }
    const priority = inline.getPropertyPriority("text-indent");
    inline.setProperty("text-indent", indent === undefined ? own : `${indent}em`, priority);
    if (indent === undefined) element.removeAttribute(OWN_TEXT_INDENT);
  }
}

/**
 * Whether an element of a displayed section document is rendered within the reading
 * area, measured from its first character or, without text, from its element box.
 */
function anchorDisplayed(host: HTMLElement, document: Document, id: string): boolean {
  const anchor = document.getElementById(id);
  const frame = document.defaultView?.frameElement;
  if (!anchor || !frame) return false;
  const point = document.createRange();
  point.selectNodeContents(anchor);
  point.collapse(true);
  const box = pointRect(point);
  if (!box?.width && !box?.height) return false;
  const origin = frame.getBoundingClientRect();
  const area = host.getBoundingClientRect();
  const top = origin.top + box.top;
  const left = origin.left + box.left;
  return (
    top < area.bottom &&
    top + box.height > area.top &&
    left < area.right &&
    left + box.width > area.left
  );
}

/** The rendered box of the character or element at a point, in section-document coordinates. */
function pointRect(point: Range): Pick<DOMRect, "top" | "left" | "width" | "height"> | null {
  const node = point.startContainer;
  const probe = point.cloneRange();
  let target = node;
  // Section documents live in the renderer iframe, so use nodeType, not instanceof.
  if (node.nodeType === Node.TEXT_NODE) {
    const length = (node as Text).data.length;
    if (point.startOffset < length) probe.setEnd(node, point.startOffset + 1);
    else if (point.startOffset > 0) probe.setStart(node, point.startOffset - 1);
  } else {
    target = node.childNodes[point.startOffset] ?? node;
    // A drawing is measured by its own box, as an image is, not by its first shape,
    // which can lie anywhere inside it, such as an SVG page's first line of drawn text.
    if (target.nodeType === Node.ELEMENT_NODE && (target as Element).localName === "svg")
      return (target as Element).getBoundingClientRect();
    probe.selectNodeContents(target);
  }
  const rect = probe.getClientRects?.()[0] ?? probe.getBoundingClientRect?.();
  if (rect?.width || rect?.height) return rect;
  // Collapsed whitespace between elements renders nothing. A point there, such as one
  // found again from its text fraction before a heading holding only an image, lies
  // at the next element.
  if (target.nodeType === Node.TEXT_NODE && !(target as Text).data.trim()) {
    for (let next = target.nextSibling; next; next = next.nextSibling) {
      if (next.nodeType === Node.ELEMENT_NODE) {
        const box = (next as Element).getBoundingClientRect();
        if (box.width || box.height) return box;
      } else if (next.textContent?.trim()) break;
    }
  }
  // A range without text, such as a heading holding only an image, has no rects, and its
  // empty bounding rect reads top 0. Measure the rendered element's box instead.
  const element =
    target.nodeType === Node.ELEMENT_NODE ? (target as Element) : target.parentElement;
  return element?.getBoundingClientRect() ?? rect ?? null;
}

/** A short FNV-1a fingerprint that detects a different section without storing its path. */
function sectionKey(href: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(href)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** A contents href as a path relative to the package, or null for external links. */
function resolveNavHref(href: string, base: string): string | null {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return null;
  try {
    const resolved = new URL(href, `https://komori.invalid/${base.replace(/^\/+/, "")}`);
    return `${resolved.pathname.slice(1)}${resolved.hash}`;
  } catch {
    return null;
  }
}

/** The package's declared `primary-writing-mode`, when it is one Komori knows. */
function declaredWritingMode(
  book: EpubBook,
): "vertical-rl" | "vertical-lr" | "horizontal-tb" | null {
  const mode = book.contents.document
    .querySelector('meta[name="primary-writing-mode"]')
    ?.getAttribute("content");
  return mode === "vertical-rl" || mode === "vertical-lr" || mode === "horizontal-tb" ? mode : null;
}

/** Only authored ToC declarations identify the page; labels and filenames are not guesses. */
function spineTocBoundary(
  book: EpubBook,
  navigation: EpubNavigation,
): ImageBlurBoundary | undefined {
  const { navPath } = book.contents;
  const landmark = navigation.landmark("toc");
  const guide = book.contents.document
    .querySelector('guide > reference[type="toc"]')
    ?.getAttribute("href");
  for (const href of [
    landmark ? resolveNavHref(landmark.href, navPath) : null,
    guide ? resolveNavHref(guide, "") : null,
    navPath || null,
  ]) {
    if (!href) continue;
    const section = book.section(href.split("#")[0]);
    if (!section?.linear) continue;
    let fragment = href.split("#")[1];
    try {
      if (fragment) fragment = decodeURIComponent(fragment);
    } catch {
      // A malformed fragment falls back to the contents section's end.
      fragment = "";
    }
    return { spineIndex: section.index, ...(fragment && { fragment }) };
  }
  return undefined;
}

/** The navigation document's path, which its links are relative to. */
function navigationBase({ contents }: EpubBook): string {
  return contents.navPath || contents.ncxPath;
}

/** The spine href of the declared cover page: the EPUB 3 cover landmark or EPUB 2 guide cover. */
function spineCoverPage(book: EpubBook, navigation: EpubNavigation): string | null {
  const landmark = navigation.landmark("cover");
  const guide = book.contents.document
    .querySelector('guide > reference[type="cover"]')
    ?.getAttribute("href");
  for (const href of [
    landmark ? resolveNavHref(landmark.href, navigationBase(book)) : null,
    guide ? resolveNavHref(guide, "") : null,
  ]) {
    const path = href?.split("#")[0];
    if (path && book.section(path)) return path;
  }
  return null;
}

/** Whether a package document shows one image and no readable text, like a cover page. */
async function imageOnlyPage(book: EpubBook, path: string): Promise<boolean> {
  try {
    return showsOneImage(await book.document(path));
  } catch {
    return false;
  }
}

/**
 * A section document with one image and no readable text, such as a cover or an insert, or
 * an SVG page, whose drawing is its page whatever text it draws.
 */
function showsOneImage(document: Document): boolean {
  if (!document.body) return false;
  if (isSvgPage(document)) return true;
  if (shownText(document.body).trim()) return false;
  return document.body.querySelectorAll("img, image").length === 1;
}

/** The first linear section that can be read: a broken one need not hide later content. */
async function firstDisplayableSection(
  book: EpubBook,
  signal: AbortSignal,
): Promise<string | null> {
  for (const { linear, url, href } of book.sections()) {
    if (!linear) continue;
    if (signal.aborted) return null;
    try {
      if ((await book.document(url)).documentElement) return href;
    } catch {
      // The next one is tried.
    }
  }
  return null;
}

/** The most linear sections read for a book's first text section. */
const WRITING_MODE_SECTIONS = 8;

/**
 * Whether a book's first linear section with text is set vertical, read as a shown section's
 * axis is: from its root's computed writing mode. The section is read from the archive, with
 * its resources' URLs, and written into a hidden sandboxed frame that runs none of its scripts;
 * the book's own section documents are left alone.
 */
async function firstTextSectionVertical(
  book: EpubBook,
  host: HTMLElement,
  signal: AbortSignal,
): Promise<boolean> {
  const linear = book.sections().filter((section) => section.linear);
  for (const { url } of linear.slice(0, WRITING_MODE_SECTIONS)) {
    if (signal.aborted) return false;
    let markup: string;
    try {
      const document = await book.document(url);
      if (!document.body?.textContent?.trim()) continue;
      markup = await book.shownMarkup(document, url);
    } catch {
      continue;
    }
    if (signal.aborted) return false;
    return (await renderedWritingMode(markup, host)).startsWith("vertical");
  }
  return false;
}

/** The computed writing mode of a document's root, laid out in a hidden frame beside the host. */
async function renderedWritingMode(markup: string, host: HTMLElement): Promise<string> {
  const owner = host.ownerDocument;
  const frame = owner.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText =
    "position: fixed; left: -100000px; top: 0; border: 0; visibility: hidden; pointer-events: none;" +
    ` width: ${host.clientWidth || 1000}px; height: ${host.clientHeight || 800}px;`;
  (owner.body ?? owner.documentElement).append(frame);
  try {
    const view = frame.contentWindow;
    const document = frame.contentDocument;
    if (!view || !document) return "";
    document.open();
    document.write(markup);
    document.close();
    // Its stylesheets decide; one that hangs is waited for no longer than 2 s.
    const pending = Array.from(document.querySelectorAll<HTMLLinkElement>("link")).filter(
      (link) => /(?:^|\s)stylesheet(?:\s|$)/i.test(link.rel) && !link.sheet,
    );
    if (pending.length)
      await Promise.race([
        Promise.all(
          pending.map(
            (link) =>
              new Promise<void>((resolve) => {
                link.addEventListener("load", () => resolve(), { once: true });
                link.addEventListener("error", () => resolve(), { once: true });
              }),
          ),
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
    const root = document.documentElement;
    return root ? (view.getComputedStyle(root).writingMode ?? "") : "";
  } catch {
    return "";
  } finally {
    frame.remove();
  }
}

/** Overflow values that clip what runs past an element's box. */
const clips = new Set(["hidden", "clip", "auto", "scroll"]);

/**
 * Whether a book frame is shown at a point of the app's window: not hidden, inside every
 * ancestor that clips it, and inside the inset clip path a VN group's view hides the text
 * before the group with. A chapter shown alone squeezes its neighbours' views to no width,
 * and their frames still report their whole size, holding text under the page that cannot be
 * seen.
 */
function shownAt(frame: Element, x: number, y: number): boolean {
  const view = frame.ownerDocument.defaultView;
  if (!view || view.getComputedStyle(frame).visibility !== "visible") return false;
  for (let element: Element | null = frame; element; element = element.parentElement) {
    const style = view.getComputedStyle(element);
    if (style.display === "none") return false;
    const box = element.getBoundingClientRect();
    const inset = insetClip(style.clipPath);
    if (
      inset &&
      (x < box.left + inset[3] ||
        x >= box.right - inset[1] ||
        y < box.top + inset[0] ||
        y >= box.bottom - inset[2])
    )
      return false;
    if (element === frame) continue;
    if (![style.overflow, style.overflowX, style.overflowY].some((value) => clips.has(value)))
      continue;
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return false;
  }
  return true;
}

/** An `inset()` clip path's top, right, bottom and left in pixels; null for any other. */
function insetClip(clipPath: string | undefined): [number, number, number, number] | null {
  const values = /^inset\(([^)]*)\)$/.exec(clipPath?.trim() ?? "")?.[1].split(/\s+/);
  if (!values?.length || values.length > 4 || values.some((value) => !/^-?[\d.]+px$/.test(value)))
    return null;
  const [top, right = top, bottom = top, left = right] = values.map(parseFloat);
  return [top, right, bottom, left];
}
