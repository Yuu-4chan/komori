import {
  EpubResourceLimit,
  InvalidEpubDocument,
  isUnreadable,
  parseEpubHtml,
  parseEpubXml,
  salvageXhtml,
  unreadablePage,
  validDocument,
  XML_BYTES,
} from "../epubTolerance";
import { rasterDimensions } from "../bookImages";
import type { NativeEntry, NativeZip } from "../nativeArchive";
import { svgPageDocument } from "../svgPage";
import { assetType, BookAssets, type AssetReader } from "./bookAssets";
import { archivePath, decodedPath, extensionOf, folderOf, relativePath } from "./bookPaths";
import type { BookSection, BookSource } from "./bookSource";
import { fixImagePage, imagePageDocument } from "./imagePage";
import {
  containerPackagePath,
  declaresFixedLayout,
  noNavigation,
  readNavigation,
  readPackage,
  type EpubNavigation,
  type EpubPackage,
} from "./epubPackage";

/** Declared bytes and number of the linear documents a book may have, all checked as it opens. */
const SPINE_BYTES = 64 * 1024 * 1024;
const SPINE_SECTIONS = 10_000;

/** Inflation budgets. The read-only corpus (5,091 books) peaks at a 5.7 MiB image,
 * 1.5 MiB font, 1.2 MiB stylesheet and 153 MiB of assets in one book. */
export interface EpubArchiveLimits {
  entryBytes: number;
  totalBytes: number;
}

const ARCHIVE_LIMITS: EpubArchiveLimits = {
  entryBytes: 32 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
};

/** Where Apple's books say their pages are fixed when the package does not. */
const DISPLAY_OPTIONS = "/META-INF/com.apple.ibooks.display-options.xml";

/** A spine section: its place in the reading order and, once loaded, its document. */
export interface EpubSection extends BookSection {
  /** Its path as the package writes it, and from the archive's root. */
  href: string;
  url: string;
  linear: boolean;
  properties: string[];
  prev(): EpubSection | undefined;
  next(): EpubSection | undefined;
}

/** Readies a section's document, once, before it is laid out. */
type SectionHook = (document: Document, section: EpubSection) => unknown;

/**
 * An archive's files, by their paths. An entry is read only within the per-entry and
 * running-total budgets, by its declared size; the native side reads no entry past that
 * size or the entry limit, and refuses damaged data.
 */
class BookFiles implements AssetReader {
  private readonly counted = new Set<string>();
  private total = 0;
  private exhausted = false;

  constructor(
    private readonly zip: NativeZip,
    private readonly limits: EpubArchiveLimits,
    private readonly typeOf: (path: string) => string | undefined,
  ) {}

  /** A path's entry. A name that itself holds a percent sign is found as written. */
  entry(path: string): NativeEntry | undefined {
    const name = path.replace(/^\/+/, "");
    return this.zip.entry(decodedPath(name)) ?? this.zip.entry(name);
  }

  /** Counts an entry against the running total, once; false when it is refused. */
  reserve({ name, size }: NativeEntry): boolean {
    if (this.exhausted || size > this.limits.entryBytes) return false;
    if (this.counted.has(name)) return true;
    if (this.total + size > this.limits.totalBytes) {
      this.exhausted = true;
      return false;
    }
    this.counted.add(name);
    this.total += size;
    return true;
  }

  /** Whether the running total refused an entry. */
  get full(): boolean {
    return this.exhausted;
  }

  private open(path: string): NativeEntry {
    const entry = this.entry(path);
    if (!entry) throw new Error("The book has no such file");
    if (!this.reserve(entry)) throw new EpubResourceLimit();
    return entry;
  }

  async text(path: string): Promise<string> {
    return this.zip.text(this.open(path));
  }

  bytes(path: string): Promise<Uint8Array> {
    return this.zip.bytes(this.open(path));
  }

  async blob(path: string): Promise<Blob> {
    const bytes = await this.bytes(path);
    return new Blob([bytes as BlobPart], { type: assetType(path, this.typeOf(path)) });
  }

  prefetch(paths: string[]): void {
    this.zip.prefetch(paths.flatMap((path) => this.entry(path)?.name ?? []));
  }
}

/**
 * An EPUB read from its native archive. Its documents are parsed as they are asked for,
 * with bounded repairs, and nothing is written back.
 */
export class EpubBook implements BookSource {
  /** Whether the pages keep their own size, as the package or Apple's options declare. */
  fixedLayout = false;
  private readonly spine: EpubSection[];
  /** The section at each decoded path; the first one, where the spine repeats a document. */
  private readonly places = new Map<string, number>();
  private readonly loading = new Map<EpubSection, Promise<Document>>();
  private readonly hooks: SectionHook[] = [];
  private readonly assets: BookAssets;

  private constructor(
    private readonly files: BookFiles,
    private readonly folder: string,
    readonly contents: EpubPackage,
    private readonly types: ReadonlyMap<string, string>,
    /** What the page of a chapter that cannot be read says. */
    private readonly unreadable: string,
  ) {
    this.spine = this.contents.spine.map(({ idref, item, linear, properties }, index) => {
      // One the manifest lacks keeps its place, as a page that cannot be read.
      const href = item?.href || idref;
      const url = this.resolve(href);
      const path = decodedPath(url);
      if (!this.places.has(path)) this.places.set(path, index);
      const beside = (step: 1 | -1) => () => (linear ? this.beside(index, step) : undefined);
      return { index, href, url, linear, properties, prev: beside(-1), next: beside(1) };
    });
    this.assets = new BookAssets(folder, this.contents.manifest, files);
  }

  /** Read a book's package. Chapters, contents and everything they show are read when asked for. */
  static async open(
    zip: NativeZip,
    unreadable = "This chapter could not be shown.",
    limits = ARCHIVE_LIMITS,
  ): Promise<EpubBook> {
    const types = new Map<string, string>();
    const files = new BookFiles(zip, limits, (path) => types.get(decodedPath(path)));
    const xml = async (path: string) => {
      const document = new DOMParser().parseFromString(await files.text(path), "text/xml");
      if (!validDocument(document)) throw new InvalidEpubDocument();
      return document;
    };
    const path = archivePath("/", containerPackagePath(await xml("/META-INF/container.xml")));
    if ((files.entry(path)?.size ?? 0) > XML_BYTES) throw new EpubResourceLimit();
    const contents = readPackage(parseEpubXml(await files.text(path), "opf"));
    const folder = folderOf(path);
    for (const { href, type } of contents.manifest)
      types.set(decodedPath(archivePath(folder, href)), type);
    const book = new EpubBook(files, folder, contents, types, unreadable);
    book.fixedLayout =
      contents.layout === "pre-paginated" ||
      (!contents.layout &&
        !!files.entry(DISPLAY_OPTIONS) &&
        (await xml(DISPLAY_OPTIONS).then(declaresFixedLayout, () => false)));
    // Assets are read as they are shown, but a book that holds too much is refused now.
    for (const asset of book.assets.all()) {
      const entry = files.entry(asset);
      if (entry) files.reserve(entry);
    }
    if (files.full) throw new EpubResourceLimit();
    // The first chapter shown needs its stylesheets: they come in one request.
    files.prefetch(book.assets.styles());
    return book;
  }

  /** A path the package writes, from the archive's root. */
  resolve(href: string): string {
    return archivePath(this.folder, href);
  }

  /** A path from the archive's root, as the package writes its own. */
  relative(url: string): string {
    return relativePath(this.folder, url);
  }

  sections(): EpubSection[] {
    return this.spine;
  }

  /** The section at a place in the spine, or the one a link from the package leads to. */
  section(target?: string | number): EpubSection | undefined {
    if (target === undefined) return this.spine.find((section) => section.linear);
    if (typeof target === "number") return this.spine[target];
    const path = target.split("#")[0];
    return path ? this.spine[this.places.get(decodedPath(this.resolve(path))) ?? -1] : undefined;
  }

  private beside(index: number, step: 1 | -1): EpubSection | undefined {
    for (let at = index + step; at >= 0 && at < this.spine.length; at += step)
      if (this.spine[at].linear) return this.spine[at];
    return undefined;
  }

  /** An archive entry, by its path from the archive's root; undefined when missing. */
  entry(url: string): NativeEntry | undefined {
    return this.files.entry(url);
  }

  text(url: string): Promise<string> {
    return this.files.text(url);
  }

  blob(url: string): Promise<Blob> {
    return this.files.blob(url);
  }

  /** Fetch files that are about to be read, in a few requests. */
  prefetch(urls: string[]): void {
    this.files.prefetch(urls);
  }

  /**
   * A document of the book, parsed afresh: a page's body and text are the same each time.
   * A chapter that is missing, damaged or holds no text that can be read is a page that
   * says so, so one broken chapter leaves the rest of the book readable.
   */
  async document(path: string): Promise<Document> {
    const url = this.resolve(path);
    if (this.isImage(url) && this.files.entry(url)) return imagePageDocument(url);
    // Check the declared size before reading, then the actual UTF-8 bytes.
    if ((this.files.entry(url)?.size ?? 0) > XML_BYTES) throw new EpubResourceLimit();
    const inSpine = this.places.has(decodedPath(url));
    try {
      if (!this.files.entry(url)) throw new InvalidEpubDocument();
      return this.parse(await this.files.text(url), url, inSpine);
    } catch (error) {
      if (!(error instanceof InvalidEpubDocument) || !inSpine) throw error;
      return unreadablePage(this.unreadable);
    }
  }

  /** Whether a section is an image itself, not a document that shows one. */
  private isImage(url: string): boolean {
    const path = decodedPath(url);
    return (
      this.places.has(path) &&
      !/^(?:x?html?|xml|svg)$/.test(extensionOf(url)) &&
      /^image\/(?:jpe?g|png|gif|webp|avif)$/.test(assetType(url, this.types.get(path)))
    );
  }

  private parse(text: string, url: string, inSpine: boolean): Document {
    const named = extensionOf(url);
    const type = this.types.get(decodedPath(url));
    if (named === "ncx" || type === "application/x-dtbncx+xml") return parseEpubXml(text, "ncx");
    // Many converters name XHTML chapters `.html`; those parse as HTML, which reads more
    // of them, and so do their places.
    if (named === "html" || named === "htm") return parseEpubHtml(text);
    if (named === "svg" || (named !== "xhtml" && type === "image/svg+xml"))
      return svgPageDocument(parseEpubXml(text, "svg"));
    if (!inSpine) return parseEpubXml(text, "xhtml");
    // A chapter that is no valid XHTML still shows the text an HTML parser finds in it.
    try {
      const document = parseEpubXml(text, "xhtml");
      if ("style" in document.documentElement) return document;
    } catch (error) {
      if (!(error instanceof InvalidEpubDocument)) throw error;
    }
    return salvageXhtml(text);
  }

  /** The contents and landmarks of a navigation document, which is optional: one that is
   * missing or cannot be read lists nothing. */
  async navigation(path = this.contents.navPath || this.contents.ncxPath): Promise<EpubNavigation> {
    if (!path) return noNavigation;
    try {
      return readNavigation(await this.document(path));
    } catch {
      return noNavigation;
    }
  }

  /** Have each section's document readied, in turn, before it is laid out. */
  onSection(hook: SectionHook): void {
    this.hooks.push(hook);
  }

  /** A section's own document, read and readied once. */
  load(section: EpubSection): Promise<Document> {
    let loading = this.loading.get(section);
    if (!loading) {
      loading = this.ready(section);
      this.loading.set(section, loading);
      // One that failed can be asked for again.
      loading.catch(() => this.loading.delete(section));
    }
    return loading;
  }

  private async ready(section: EpubSection): Promise<Document> {
    const document = await this.document(section.url);
    if (this.fixedLayout && this.isImage(section.url)) {
      const size = await this.files.bytes(section.url).then(rasterDimensions, () => undefined);
      if (size) fixImagePage(document, size);
    }
    // Links and names that are no asset's still resolve from the section's own path.
    let base = document.querySelector("head > base");
    if (!base) {
      base = document.createElement("base");
      document.querySelector("head")?.prepend(base);
    }
    base.setAttribute("href", window.location.origin + section.url);
    section.document = document;
    await Promise.all(this.hooks.map((hook) => hook(document, section)));
    return document;
  }

  async markup(section: BookSection): Promise<string> {
    const own = this.spine[section.index];
    return this.shownMarkup(await this.load(own), own.url);
  }

  /** A document's markup, with the URLs of the files it shows. */
  shownMarkup(document: Document, url: string): Promise<string> {
    return this.assets.markup(new XMLSerializer().serializeToString(document.documentElement), url);
  }

  /**
   * Check the linear documents before the book is shown, so a parser error cannot become a
   * page or overwrite a saved position. A book whose every linear document is unreadable is
   * refused. Documents whose URLs are in `read` were already read whole by native code, so
   * only the others are read here.
   */
  async check(signal: AbortSignal, read: ReadonlySet<string> = new Set()): Promise<void> {
    const linear = this.spine.flatMap(({ linear, url }) => (linear ? [url] : []));
    if (linear.length > SPINE_SECTIONS) throw new EpubResourceLimit();
    // An image that is a page holds no document to check, and is read when it is shown.
    const urls = linear.filter((url) => !this.isImage(url) || !this.files.entry(url));
    const sizes = urls.map((url) => this.files.entry(url)?.size ?? 0);
    // A book within the budget has its documents read ahead, in a few requests.
    if (!signal.aborted && sizes.reduce((total, size) => total + size, 0) <= SPINE_BYTES)
      this.files.prefetch(urls.filter((url) => !read.has(url)));
    let bytes = 0;
    let readable = linear.length - urls.length;
    for (const [index, url] of urls.entries()) {
      if (signal.aborted) return;
      bytes += sizes[index]!;
      if (bytes > SPINE_BYTES) throw new EpubResourceLimit();
      if (read.has(url) || !isUnreadable(await this.document(url))) readable += 1;
    }
    if (linear.length && !readable) throw new InvalidEpubDocument();
  }

  /** Release the URLs made for the book's pages. */
  dispose(): void {
    this.assets.release();
    this.loading.clear();
  }
}
