import { archivePath, decodedPath, extensionOf } from "./bookPaths";
import { showsImage, shownFallback, type ManifestItem } from "./epubPackage";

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

/** URL-bearing attribute values, and CSS url() values and quoted imports, in markup or
 * stylesheet text. */
const ATTRIBUTE_REFERENCE = /(\s(?:[\w-]+:)?(srcset|src|href|poster|data)\s*=\s*)(["'])(.*?)\3/gis;
const CSS_REFERENCE = /(url\(\s*)(["']|&quot;|&apos;)?(.*?)\2(\s*\))/gis;
const CSS_IMPORT = /(@import\s+)(["'])(.*?)\2/gis;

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
  return rewritten
    .replace(
      CSS_REFERENCE,
      (_, start: string, quote = "", value: string, end: string) =>
        start + quote + each(value) + quote + end,
    )
    .replace(
      CSS_IMPORT,
      (_, start: string, quote: string, value: string) => start + quote + each(value) + quote,
    );
}

/** The types a file is served as whatever the manifest says, which some books get wrong. A
 * drawing or stylesheet of another type is not shown; other files are known by their data. */
const TYPES: Record<string, string> = {
  css: "text/css",
  svg: "image/svg+xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

export function assetType(path: string, declared = ""): string {
  return TYPES[extensionOf(path)] ?? (declared || "application/octet-stream");
}

/** Where a book's files are read from. A file the book lacks is refused. */
export interface AssetReader {
  text(path: string): Promise<string>;
  blob(path: string): Promise<Blob>;
}

/**
 * The images, fonts, stylesheets and other files a book's pages show. Each has a URL of its
 * own, made when a page or stylesheet that names it is first shown and kept until the book
 * closes.
 */
export class BookAssets {
  /** The assets' own archive paths, by their decoded ones. */
  private readonly paths = new Map<string, string>();
  private readonly stylesheets = new Set<string>();
  /** The image shown in place of a file no page can show, as the manifest offers it. */
  private readonly instead = new Map<string, string>();
  /** Files being read, or read, by their decoded archive paths. */
  private readonly pending = new Map<string, Promise<void>>();
  private readonly styled = new Set<string>();
  private styling: Promise<void> = Promise.resolve();
  /** The URL of each asset made, by its decoded archive path. */
  private readonly urls = new Map<string, string>();
  private released = false;

  constructor(
    folder: string,
    manifest: ReadonlyArray<ManifestItem>,
    private readonly read: AssetReader,
  ) {
    for (const item of manifest) {
      const { href, type } = item;
      if (!href || type === "application/xhtml+xml" || type === "text/html") continue;
      const path = archivePath(folder, href);
      const name = decodedPath(path);
      if (!this.paths.has(name)) this.paths.set(name, path);
      if (type === "text/css") this.stylesheets.add(name);
      else if (item.fallback && !showsImage(item) && !/^(?:audio|video|font)\//.test(type)) {
        const image = shownFallback(item, showsImage);
        if (image) this.instead.set(name, decodedPath(archivePath(folder, image.href)));
      }
    }
  }

  /** The assets' archive paths, in the manifest's order. */
  all(): string[] {
    return [...this.paths.values()];
  }

  styles(): string[] {
    return this.all().filter((path) => this.stylesheets.has(decodedPath(path)));
  }

  /** A section's markup, read from a path, with its assets' URLs in place of their names. A
   * refused or damaged asset is left out: its reference stays unresolved. */
  async markup(text: string, path: string): Promise<string> {
    const named = this.named(text, true, path);
    const styles = named.filter((name) => this.stylesheets.has(name));
    // One at a time, as stylesheets may import one another.
    if (styles.length)
      this.styling = this.styling.then(async () => {
        for (const name of styles) await this.style(name);
      });
    await Promise.all([this.styling, ...this.files(named)]);
    return this.withUrls(text, true, path);
  }

  /** The archive path of the file a reference shows. */
  private shown(reference: string, path: string): string | undefined {
    const name = referencedPath(reference, path);
    return name === undefined ? undefined : (this.instead.get(name) ?? name);
  }

  /** The assets a text names from a path. */
  private named(text: string, markup: boolean, path: string): string[] {
    const names = new Set<string>();
    rewriteReferences(text, markup, (reference) => {
      const name = this.shown(reference, path);
      if (name !== undefined && this.paths.has(name)) names.add(name);
      return undefined;
    });
    return [...names];
  }

  private withUrls(text: string, markup: boolean, path: string): string {
    return rewriteReferences(text, markup, (reference) => {
      const name = this.shown(reference, path);
      return name === undefined ? undefined : this.urls.get(name);
    });
  }

  /** The URL of a stylesheet, once those of the files it names are made. One that imports a
   * stylesheet being made, as two that import each other do, goes without it. */
  private async style(name: string): Promise<void> {
    if (this.styled.has(name)) return;
    this.styled.add(name);
    const path = this.paths.get(name)!;
    try {
      const text = await this.read.text(path);
      const named = this.named(text, false, path);
      const files = Promise.all(this.files(named));
      for (const other of named) if (this.stylesheets.has(other)) await this.style(other);
      await files;
      this.keep(name, new Blob([this.withUrls(text, false, path)], { type: "text/css" }));
    } catch {
      // Left out.
    }
  }

  private files(names: string[]): Promise<void>[] {
    return names.flatMap((name) => {
      if (this.stylesheets.has(name)) return [];
      let made = this.pending.get(name);
      if (!made) {
        made = this.read.blob(this.paths.get(name)!).then(
          (blob) => this.keep(name, blob),
          () => undefined,
        );
        this.pending.set(name, made);
      }
      return [made];
    });
  }

  private keep(name: string, blob: Blob): void {
    if (!this.released) this.urls.set(name, URL.createObjectURL(blob));
  }

  release(): void {
    this.released = true;
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}
