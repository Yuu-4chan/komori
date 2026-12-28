/** Bounded repairs for format defects reproduced in the read-only real corpus. */
import { svgPageDocument } from "./svgPage";

const XML_BYTES = 2 * 1024 * 1024;
/** Declared bytes of the linear documents a book may have, all checked as it opens. */
const SPINE_BYTES = 64 * 1024 * 1024;
const DC = "http://purl.org/dc/elements/1.1/";
const SVG = "http://www.w3.org/2000/svg";

export class InvalidEpubDocument extends Error {}
export class EpubResourceLimit extends Error {}

function valid(document: Document) {
  return !document.getElementsByTagName("parsererror").length;
}

/** Marks the page shown in place of a spine document that cannot be read. */
const UNREADABLE = "data-komori-unreadable";

/** A one-line page saying a spine document could not be shown. */
function unreadablePage(message: string) {
  const document = new DOMParser().parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml" ${UNREADABLE}=""><head><title></title></head><body><p></p></body></html>`,
    "application/xhtml+xml",
  );
  document.querySelector("p")!.textContent = message;
  return document;
}

function recoverXhtml(text: string) {
  if (text.endsWith("\u0010".repeat(16))) text = text.slice(0, -16);
  return text.replace(/<html\s[^>]*>/, (root) =>
    root.replace(/(xmlns="http:\/\/www\.w3\.org\/1999\/xhtml")\s+\1/, "$1"),
  );
}

export function parseEpubXml(text: string, type: "opf" | "ncx" | "xhtml" | "svg"): Document {
  if (new TextEncoder().encode(text).length > XML_BYTES) throw new EpubResourceLimit();
  const parser = new DOMParser();
  if (type === "svg") {
    // No SVG defect has been reproduced, so none is repaired.
    const document = parser.parseFromString(text, "image/svg+xml");
    const root = document.documentElement;
    if (!valid(document) || root.namespaceURI !== SVG || root.localName !== "svg")
      throw new InvalidEpubDocument();
    return document;
  }
  const mime = type === "xhtml" ? "application/xhtml+xml" : "text/xml";
  let document = parser.parseFromString(text, mime);
  if (valid(document)) return document;
  const repaired =
    type === "opf"
      ? text.replace(/<package(?=[\s>])/, `<package xmlns:dc="${DC}"`)
      : type === "ncx"
        ? text.replace(/(<content\s+src="[^"<>#]+)"#([\w.:-]+)(\s*\/\s*>)/g, '$1#$2"$3')
        : recoverXhtml(text);
  document = parser.parseFromString(repaired, mime);
  if (
    !valid(document) ||
    document.documentElement.localName !==
      (type === "opf" ? "package" : type === "ncx" ? "ncx" : "html")
  ) {
    throw new InvalidEpubDocument();
  }
  return document;
}

interface ZipEntry {
  _data?: { uncompressedSize?: number };
  async?(type: string): Promise<unknown>;
}

interface Archive {
  request(url: string, type?: string): Promise<unknown>;
  getText(url: string): Promise<string> | undefined;
  getBlob?(url: string): Promise<Blob> | undefined;
  createUrl?(url: string, options?: { base64?: boolean }): Promise<string>;
  getBase64?(url: string): Promise<string> | undefined;
  handleResponse?(response: unknown, type?: string): unknown;
  urlCache?: Record<string, string>;
  zip?: { file(name: string): ZipEntry | null; prefetch?(names: Iterable<string>): void };
}

interface Resources {
  urls?: string[];
  cssUrls?: string[];
  replacementUrls?: string[];
  settings?: { resolver(href: string): string };
  createUrl(url: string): Promise<string>;
  relativeTo(absolute: string): string[];
  substitute(content: string, url?: string): string;
}

interface RecoverableBook {
  archive?: Archive;
  resources?: Resources;
  spine?: {
    each?(callback: (section: { url: string }) => void): void;
    hooks: {
      serialize: {
        register(
          hook: (output: string, section: { url: string; output?: string }) => unknown,
        ): void;
      };
    };
  };
  replacements?(): Promise<unknown>;
  unarchive(input: unknown, encoding?: unknown): Promise<unknown>;
  loadNavigation(packaging: Record<string, unknown>): Promise<unknown>;
  rendition?: { q?: { stop(): void } };
  loading?: unknown;
  destroy(): void;
}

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

/** EPUB.js only forwards successful archive reads, so a refused entry would leave
 * opening pending. Its getBlob/getText/getBase64 now read an entry only within the
 * per-entry and running-total budgets, by its declared size; the native side reads no
 * entry past that size or the entry limit, and refuses damaged data. Its URL and request
 * reads settle when an entry is refused.
 */
function limitArchiveReads(archive: Archive, limits: EpubArchiveLimits) {
  const zip = archive.zip!;
  const file = zip.file.bind(zip);
  const counted = new Set<string>();
  let total = 0;
  let exhausted = false;
  /** Counts an entry's declared size against the running total; false once it is refused. */
  const count = (name: string, declared: number) => {
    if (exhausted || declared > limits.entryBytes) return false;
    if (!counted.has(name)) {
      if (total + declared > limits.totalBytes) {
        exhausted = true;
        return false;
      }
      counted.add(name);
      total += declared;
    }
    return true;
  };
  zip.file = (name) => {
    const entry = file(name);
    const read = entry?.async?.bind(entry);
    if (!read) return entry;
    return Object.create(entry, {
      async: {
        value: (type: string) =>
          count(name, entry!._data?.uncompressedSize ?? 0)
            ? read(type)
            : Promise.reject(new EpubResourceLimit()),
      },
    }) as ZipEntry;
  };

  const createUrl = archive.createUrl!.bind(archive);
  archive.createUrl = async (url, options) => {
    const cache = (archive.urlCache ??= {});
    if (url in cache) return cache[url];
    const response = options?.base64 ? archive.getBase64!(url) : archive.getBlob!(url);
    // A missing entry keeps EPUB.js's own rejection.
    if (!response) return createUrl(url, options);
    const value = await response;
    const created = typeof value === "string" ? value : URL.createObjectURL(value);
    cache[url] = created;
    return created;
  };
  return {
    request: (url: string, type: string | undefined) => {
      const response = type === "blob" ? archive.getBlob!(url) : archive.getText(url);
      return response?.then((value) => archive.handleResponse!(value, type));
    },
    /** Counts an asset as if it were read now, without reading it. */
    reserve: (url: string) => {
      const name = decodeURIComponent(url.replace(/^\//, ""));
      count(name, file(name)?._data?.uncompressedSize ?? 0);
    },
  };
}

const ARCHIVE_ORIGIN = "https://komori-book.invalid";

/** The decoded archive path a relative reference names from a base path. A reference
 * with a scheme, a network path or only a fragment names no archive entry. */
function referencedPath(reference: string, base: string): string | undefined {
  if (!reference || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(reference)) return undefined;
  try {
    const url = new URL(reference, new URL(base, `${ARCHIVE_ORIGIN}/`));
    return url.origin === ARCHIVE_ORIGIN ? decodeURIComponent(url.pathname) : undefined;
  } catch {
    return undefined;
  }
}

/** URL-bearing attribute values, and CSS url() values, in markup or stylesheet text. */
const ATTRIBUTE_REFERENCE = /(\s(?:[\w-]+:)?(srcset|src|href|poster|data)\s*=\s*)(["'])(.*?)\3/gis;
const CSS_REFERENCE = /(url\(\s*)(["']|&quot;|&apos;)?(.*?)\2(\s*\))/gis;

/**
 * A text with each reference a function finds a URL for replaced by that URL, keeping
 * the reference's fragment. Serialized markup escapes its ampersands; stylesheet text
 * does not. Every other character of the text stays as it was.
 */
function rewriteReferences(
  text: string,
  markup: boolean,
  replace: (reference: string) => string | undefined,
): string {
  const each = (value: string) => {
    const url = replace((markup ? value.replaceAll("&amp;", "&") : value).trim());
    if (url === undefined) return value;
    const fragment = value.indexOf("#");
    return fragment < 0 ? url : url + value.slice(fragment).trim();
  };
  const rewritten = markup
    ? text.replace(
        ATTRIBUTE_REFERENCE,
        (_, start: string, name: string, quote: string, value: string) =>
          start +
          quote +
          // Each srcset candidate starts with its URL; descriptors follow a space.
          (name.toLowerCase() === "srcset"
            ? value.replace(
                /(^|,)(\s*)([^\s,]+)/g,
                (__, comma: string, space: string, url: string) => comma + space + each(url),
              )
            : each(value)) +
          quote,
      )
    : text;
  return rewritten.replace(
    CSS_REFERENCE,
    (_, start: string, quote = "", value: string, end: string) =>
      start + quote + each(value) + quote + end,
  );
}

/** EPUB.js inflates every manifest asset into a blob URL before a book opens (about
 * 8 ms a megabyte: over a second for a large illustrated book) and drops the assets it
 * cannot read from its URL list, so every later asset takes the URL of the one after
 * it. Here each asset's URL is created at its own index when a section that names it
 * is shown, or as the book opens for an asset a stylesheet names. Assets still count
 * against the running total in manifest order as the book opens, so a book whose
 * assets exceed it is refused as before.
 *
 * EPUB.js also swaps only the text of each asset's canonical relative path, so a
 * reference spelled another way, such as `../OEBPS/images/a.jpg` from `OEBPS/`, a
 * differently encoded name or a query, kept naming a file the page cannot load. Each
 * reference is now resolved against its document or stylesheet first; EPUB.js's own
 * swap still follows for text the references here do not cover.
 */
function replaceAssetsOnDemand(book: RecoverableBook, reserve: (url: string) => void) {
  const resources = book.resources;
  const resolve = resources?.settings?.resolver;
  if (!resources?.urls || !resolve || !book.spine) return Promise.resolve();
  const urls = resources.urls;
  const indexes = new Map<string, number>();
  urls.forEach((url, index) => {
    reserve(resolve(url));
    const path = referencedPath(resolve(url), "/");
    if (path && !indexes.has(path)) indexes.set(path, index);
  });
  resources.replacementUrls = [];
  const pending = new Map<number, Promise<void>>();
  const create = (index: number) => {
    // A stylesheet keeps the rewritten copy made as the book opened.
    if (resources.replacementUrls?.[index]) return;
    let created = pending.get(index);
    if (!created) {
      created = resources.createUrl(resolve(urls[index]!)).then(
        (url) => {
          // A URL created after the book closed is released at once.
          if (resources.replacementUrls) resources.replacementUrls[index] = url;
          else if (url.startsWith("blob:")) URL.revokeObjectURL(url);
        },
        // A refused or damaged asset is left out: its reference stays unresolved.
        () => undefined,
      );
      pending.set(index, created);
    }
    return created;
  };
  /** The manifest index of the asset a reference names from a path, if any. */
  const asset = (reference: string, path: string) => {
    const named = referencedPath(reference, path);
    return named === undefined ? undefined : indexes.get(named);
  };
  /** Creates the URLs of the assets a text references, or names by EPUB.js's canonical
   * relative path, from its own path. */
  const prepare = (text: string, markup: boolean, path: string) => {
    const wanted = new Set<number>();
    rewriteReferences(text, markup, (reference) => {
      const index = asset(reference, path);
      if (index !== undefined) wanted.add(index);
      return undefined;
    });
    resources.relativeTo(path).forEach((relative, index) => {
      if (relative && text.includes(relative)) wanted.add(index);
    });
    return Promise.all([...wanted].map(create));
  };
  /** A text with its assets' URLs in place of their references. */
  const substitute = (text: string, markup: boolean, path: string) =>
    resources.substitute(
      rewriteReferences(text, markup, (reference) => {
        const index = asset(reference, path);
        return index === undefined ? undefined : resources.replacementUrls?.[index] || undefined;
      }),
      path,
    );
  book.spine.hooks.serialize.register(async (output, section) => {
    // A book closed while a section renders has no resources left to substitute.
    if (!resources.urls) return;
    await prepare(output, true, section.url);
    if (resources.urls) section.output = substitute(output, true, section.url);
  });
  return (async () => {
    const stylesheets = resources.cssUrls ?? [];
    // An archive that reads ahead reads the stylesheets in one request.
    book.archive?.zip?.prefetch?.(
      stylesheets.map((href) => decodeURIComponent(resolve(href).replace(/^\//, ""))),
    );
    for (const href of stylesheets) {
      const index = urls.indexOf(href);
      const path = resolve(href);
      const text = await book.archive?.getText(path)?.catch(() => undefined);
      if (text === undefined || index < 0 || !resources.urls) continue;
      await prepare(text, false, path);
      if (!resources.replacementUrls) return;
      const css = new Blob([substitute(text, false, path)], { type: "text/css" });
      resources.replacementUrls[index] = URL.createObjectURL(css);
    }
  })();
}

/** Install before open: EPUB.js loads its package/navigation during unarchive/unpack.
 * A spine document that is damaged or does not parse shows `unreadable` as its page,
 * so one broken chapter leaves the rest of the book readable.
 */
export function installEpubTolerance(
  book: RecoverableBook,
  limits = ARCHIVE_LIMITS,
  unreadable = "This chapter could not be shown.",
) {
  let destroyed = false;
  /** Replacements made after the book is destroyed lead nowhere (see `destroy` below). */
  const unlessDestroyed = (replace: () => Promise<unknown>) => (): Promise<unknown> =>
    replace().then((made) => (destroyed ? new Promise<never>(() => {}) : made));
  const unarchive = book.unarchive.bind(book);
  book.unarchive = async (...args) => {
    const result = await unarchive(...args);
    const archive = book.archive;
    if (!archive) return result;
    const request = archive.request.bind(archive);
    // Only EPUB.js's own archive creates replacement URLs from archive entries.
    const limited = archive.createUrl ? limitArchiveReads(archive, limits) : undefined;
    // EPUB.js prepares asset URLs as it unpacks the package, after unarchiving.
    if (limited && book.replacements)
      book.replacements = unlessDestroyed(() => replaceAssetsOnDemand(book, limited.reserve));
    archive.request = async (url, type) => {
      const extension = url.split(".").at(-1);
      const named = extension?.toLowerCase();
      // Many converters name XHTML chapters `.html`; EPUB.js parses those as HTML, which
      // this keeps, with the same size limit and unreadable page as any other chapter.
      const kind = type === "xml" ? named : (type ?? named);
      if (
        kind !== "opf" &&
        kind !== "ncx" &&
        kind !== "xhtml" &&
        kind !== "svg" &&
        kind !== "html" &&
        kind !== "htm"
      )
        return limited?.request(url, type ?? extension) ?? request(url, type);
      // Check the declared size before reading, then the actual UTF-8 bytes.
      const entry = archive.zip?.file(decodeURIComponent(url.replace(/^\//, "")));
      if ((entry?._data?.uncompressedSize ?? 0) > XML_BYTES) throw new EpubResourceLimit();
      let document: Document;
      try {
        const text = await archive.getText(url);
        if (text === undefined) throw new InvalidEpubDocument();
        document =
          kind === "html" || kind === "htm"
            ? new DOMParser().parseFromString(text, "text/html")
            : parseEpubXml(text, kind);
      } catch (error) {
        if (!(error instanceof InvalidEpubDocument) || kind === "opf" || kind === "ncx")
          throw error;
        let inSpine = false;
        book.spine?.each?.((section) => {
          if (section.url === url) inSpine = true;
        });
        if (!inSpine) throw error;
        return unreadablePage(unreadable);
      }
      // EPUB.js reads only an SVG spine document this way, which it would take as text.
      return kind === "svg" ? svgPageDocument(document) : document;
    };
    return result;
  };
  const destroy = book.destroy.bind(book);
  // EPUB.js still runs a rendition's queued start, resolves each loading step as it
  // finishes, and reads the loaded display options once its replacements are made, for a
  // book destroyed meanwhile, as one closed while it opens is. Each would then throw (the
  // last only into its own log). The queue stops, late steps resolve into nothing, and
  // replacements made too late lead nowhere.
  book.destroy = () => {
    destroyed = true;
    book.rendition?.q?.stop();
    destroy();
    book.loading = new Proxy({}, { get: () => ({ resolve() {}, reject() {} }) });
  };
  if (book.replacements) book.replacements = unlessDestroyed(book.replacements.bind(book));
  const navigation = book.loadNavigation.bind(book);
  // Navigation is optional. EPUB.js otherwise leaves loaded.navigation pending when
  // a declared file is missing or unreadable. Its own empty parser keeps that honest.
  book.loadNavigation = async (packaging) => {
    try {
      return await navigation(packaging);
    } catch {
      return navigation({ ...packaging, navPath: "", ncxPath: "" });
    }
  };
}

/** Check linear documents before rendering, so a parser error cannot become a page
 * or overwrite a saved position. Documents remain session-local, read-only reads. A book
 * whose every linear document is unreadable is refused. Documents whose URLs are in `read`
 * were already read whole by native code, so only the others are read here.
 */
export async function validateEpubSpine(
  book: {
    archive?: Archive;
    spine: { each(callback: (section: { linear?: boolean; url: string }) => void): void };
  },
  signal: AbortSignal,
  read: ReadonlySet<string> = new Set(),
) {
  if (!book.archive?.zip) throw new InvalidEpubDocument();
  const sections: string[] = [];
  book.spine.each((section) => {
    if (section.linear) sections.push(section.url);
  });
  if (sections.length > 10_000) throw new EpubResourceLimit();
  const zip = book.archive.zip;
  const names = sections.map((url) => decodeURIComponent(url.replace(/^\//, "")));
  const sizes = names.map((name) => zip.file(name)?._data?.uncompressedSize ?? 0);
  // A book within the budget has its documents read ahead, in a few requests.
  if (!signal.aborted && sizes.reduce((total, size) => total + size, 0) <= SPINE_BYTES)
    zip.prefetch?.(names.filter((_, index) => !read.has(sections[index]!)));
  let bytes = 0;
  let readable = 0;
  for (const [index, url] of sections.entries()) {
    if (signal.aborted) return;
    bytes += sizes[index]!;
    if (bytes > SPINE_BYTES) throw new EpubResourceLimit();
    if (read.has(url)) {
      readable += 1;
      continue;
    }
    const document = (await book.archive.request(url)) as Document;
    if (!document?.documentElement || !valid(document)) throw new InvalidEpubDocument();
    if (!document.documentElement.hasAttribute(UNREADABLE)) readable += 1;
  }
  if (sections.length && !readable) throw new InvalidEpubDocument();
}
