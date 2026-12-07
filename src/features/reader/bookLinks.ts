export const XLINK = "http://www.w3.org/1999/xlink";

/**
 * The book link an event's target is in: an `a` or image map `area` with an `href`, or an
 * SVG link written with `xlink:href`. A click on one is the link's, not the image's or the
 * page's, whatever it was on.
 */
export function bookLinkOf(target: EventTarget | null): Element | null {
  let link = (target as Element | null)?.closest?.("a, area") ?? null;
  while (link) {
    if (link.hasAttribute("href") || link.hasAttributeNS(XLINK, "href")) return link;
    link = link.parentElement?.closest("a, area") ?? null;
  }
  return null;
}
