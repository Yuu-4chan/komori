/** Images in the spine, as picture books and comics hold them, shown as pages of their own. */
const XHTML = "http://www.w3.org/1999/xhtml";

/** The page that shows an image alone. Its text and body are the same each time. */
export function imagePageDocument(url: string): Document {
  const page = new DOMParser().parseFromString(
    `<html xmlns="${XHTML}"><head><title></title></head><body></body></html>`,
    "application/xhtml+xml",
  );
  const image = page.createElementNS(XHTML, "img");
  // From the page's own path, which is the image's.
  image.setAttribute("src", url.slice(url.lastIndexOf("/") + 1));
  image.setAttribute("alt", "");
  page.body!.append(image);
  return page;
}

/** Give a fixed-layout image page its image's size, which it fills. */
export function fixImagePage(page: Document, size: { width: number; height: number }): void {
  const viewport = page.createElementNS(XHTML, "meta");
  viewport.setAttribute("name", "viewport");
  viewport.setAttribute("content", `width=${size.width}, height=${size.height}`);
  page.head!.append(viewport);
  page.body!.setAttribute("style", "margin:0;padding:0");
  page.querySelector("img")!.setAttribute("style", "display:block;width:100%;height:100%");
}
