/** What a book's package and navigation documents say, read without changing them. */

const DC = "http://purl.org/dc/elements/1.1/";
const OPS = "http://www.idpf.org/2007/ops";

export interface ManifestItem {
  /** As the package writes it, relative to the package's own folder. */
  href: string;
  type: string;
  properties: string[];
}

export interface SpineItem {
  idref: string;
  /** Undefined for an item the manifest lacks. */
  item?: ManifestItem;
  linear: boolean;
  /** The spine item's own properties, then its manifest item's. */
  properties: string[];
}

export interface EpubPackage {
  document: Document;
  manifest: ManifestItem[];
  spine: SpineItem[];
  language?: string;
  /** The spine's page progression. */
  direction?: string;
  /** `rendition:layout` and `rendition:spread`, empty when undeclared. */
  layout: string;
  spread: string;
  /** The EPUB 3 navigation document and the EPUB 2 one, as the package writes them. */
  navPath: string;
  ncxPath: string;
}

export interface NavigationEntry {
  label: string;
  /** As the document writes it, relative to the document. */
  href: string;
  subitems: NavigationEntry[];
}

export interface EpubNavigation {
  toc: NavigationEntry[];
  /** Where the book says one of its parts is, such as its cover. */
  landmark(type: string): { href: string } | undefined;
}

export const noNavigation: EpubNavigation = { toc: [], landmark: () => undefined };

const words = (value: string | null) => value?.split(/\s+/).filter(Boolean) ?? [];

/** The package document's path in `META-INF/container.xml`. */
export function containerPackagePath(container: Document): string {
  const path = container.querySelector("rootfile")?.getAttribute("full-path");
  if (!path) throw new Error("The book names no package");
  return path;
}

export function readPackage(document: Document): EpubPackage {
  const metadata = document.querySelector("metadata");
  const manifestNode = document.querySelector("manifest");
  const spineNode = document.querySelector("spine");
  if (!metadata || !manifestNode || !spineNode) throw new Error("The package is incomplete");
  const items = new Map<string, ManifestItem>();
  const byId = new Map<string, Element>();
  for (const node of manifestNode.querySelectorAll("item")) {
    const id = node.getAttribute("id") ?? "";
    byId.set(id, node);
    items.set(id, {
      href: node.getAttribute("href") ?? "",
      type: node.getAttribute("media-type") ?? "",
      properties: words(node.getAttribute("properties")),
    });
  }
  const property = (name: string) =>
    metadata.querySelector(`meta[property~='${name}']`)?.firstChild?.nodeValue ?? "";
  // An NCX of another type is the one the spine names.
  const ncx =
    manifestNode.querySelector("item[media-type~='application/x-dtbncx+xml']") ??
    byId.get(spineNode.getAttribute("toc") ?? "");
  return {
    document,
    manifest: [...items.values()],
    spine: [...spineNode.querySelectorAll("itemref")].map((node) => {
      const idref = node.getAttribute("idref") ?? "";
      const item = items.get(idref);
      return {
        idref,
        item,
        linear: (node.getAttribute("linear") || "yes") === "yes",
        properties: [...words(node.getAttribute("properties")), ...(item?.properties ?? [])],
      };
    }),
    language:
      metadata.getElementsByTagNameNS(DC, "language")[0]?.firstChild?.nodeValue ?? undefined,
    direction: spineNode.getAttribute("page-progression-direction") ?? undefined,
    layout: property("rendition:layout"),
    spread: property("rendition:spread"),
    navPath: manifestNode.querySelector("item[properties~='nav']")?.getAttribute("href") ?? "",
    ncxPath: ncx?.getAttribute("href") ?? "",
  };
}

/** Whether an Apple display options document says the book's pages are fixed. */
export function declaresFixedLayout(options: Document): boolean {
  return [...options.querySelectorAll("display_options option[name='fixed-layout']")].some(
    (option) => option.firstChild?.nodeValue === "true",
  );
}

const named = (element: Element, name: string) => element.localName.toLowerCase() === name;
const child = (element: Element, name: string) =>
  [...element.children].find((candidate) => named(candidate, name));

/** An EPUB 3 navigation document's entries, or an EPUB 2 NCX's. */
export function readNavigation(document: Document): EpubNavigation {
  if (document.querySelector("html")) return readNav(document);
  if (document.querySelector("ncx"))
    return { ...noNavigation, toc: ncxEntries(document.documentElement) };
  return noNavigation;
}

function readNav(document: Document): EpubNavigation {
  // Read as HTML rather than XML, a document has no namespaces, only the attribute's name.
  const types = (element: Element) =>
    words(element.getAttributeNS(OPS, "type") ?? element.getAttribute("epub:type"));
  const nav = (type: string) =>
    [...document.querySelectorAll("nav")].find((element) => types(element).includes(type));
  const contents = nav("toc");
  const list = contents && child(contents, "ol");
  const landmarks = [...(nav("landmarks")?.querySelectorAll("li") ?? [])].flatMap((item) => {
    const link = child(item, "a");
    return link ? [{ href: link.getAttribute("href") ?? "", types: types(link) }] : [];
  });
  return {
    toc: list ? navEntries(list) : [],
    landmark: (type) => landmarks.filter((landmark) => landmark.types.includes(type)).at(-1),
  };
}

function navEntries(list: Element): NavigationEntry[] {
  return [...list.children].flatMap((item) => {
    const content = child(item, "a") ?? child(item, "span");
    if (!content) return [];
    const nested = child(item, "ol");
    return [
      {
        label: content.textContent ?? "",
        href: content.getAttribute("href") ?? "",
        subitems: nested ? navEntries(nested) : [],
      },
    ];
  });
}

function ncxEntries(parent: Element): NavigationEntry[] {
  return [...parent.children].flatMap((element) =>
    named(element, "navpoint")
      ? [
          {
            label: child(element, "navlabel")?.textContent ?? "",
            href: child(element, "content")?.getAttribute("src") ?? "",
            subitems: ncxEntries(element),
          },
        ]
      : ncxEntries(element),
  );
}
