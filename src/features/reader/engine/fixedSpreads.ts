/** The side of a spread a fixed-layout page is set on, in the order the spread is read. */
export type SpreadSide = "first" | "second" | "center";

/** Fixed-layout pages shown together, and the side a page alone on its spread is set on. */
export interface FixedSpread<Page> {
  pages: Page[];
  alone?: SpreadSide;
}

/**
 * The side of a spread a fixed-layout page declares. A spread read left to right starts
 * on its left side, and one read right to left on its right side.
 */
export function declaredSide(
  section: { properties?: string[] },
  rtl: boolean,
): SpreadSide | undefined {
  const properties = new Set(
    (section.properties ?? []).map((property) => property.replace(/^rendition:/, "")),
  );
  if (properties.has("page-spread-center") || properties.has("spread-none")) return "center";
  const left = properties.has("page-spread-left");
  if (left === properties.has("page-spread-right")) return undefined;
  return left !== rtl ? "first" : "second";
}

/**
 * Group a fixed-layout book's pages, in reading order, into spreads by the sides they
 * declare. A book opens on a recto, so its first page stands alone on a spread's second
 * side unless it declares the first. A page that declares the second side stands alone
 * there, and one that declares the center stands alone between the two. Any other page
 * shares its spread with the next, unless that one starts a spread of its own.
 */
export function fixedSpreads<Page>(
  pages: Page[],
  sides: Array<SpreadSide | undefined>,
): FixedSpread<Page>[] {
  const spreads: FixedSpread<Page>[] = [];
  for (let page = 0; page < pages.length;) {
    const side = sides[page];
    const following = sides[page + 1];
    // A first page that declares no side is a recto; one that declares the center stays there.
    const recto = side === "second" || (page === 0 && side === undefined);
    if (
      !recto &&
      side !== "center" &&
      page + 1 < pages.length &&
      following !== "first" &&
      following !== "center"
    ) {
      spreads.push({ pages: [pages[page], pages[page + 1]] });
      page += 2;
    } else {
      spreads.push({ pages: [pages[page]], alone: recto ? "second" : (side ?? "first") });
      page += 1;
    }
  }
  return spreads;
}

/** A fixed-layout book's spreads in one page progression, found by the sections they show. */
export class SpreadPlan<Page extends { index: number; properties?: string[] }> {
  private spreads: FixedSpread<Page>[];
  private at = new Map<number, number>();

  constructor(pages: Page[], rtl: boolean) {
    this.spreads = fixedSpreads(
      pages,
      pages.map((page) => declaredSide(page, rtl)),
    );
    this.spreads.forEach((spread, index) =>
      spread.pages.forEach((page) => this.at.set(page.index, index)),
    );
  }

  /** The spread a page is on. One outside the reading order, reached by a link, is alone. */
  holding(page: Page): FixedSpread<Page> {
    return this.spreads[this.at.get(page.index) ?? -1] ?? { pages: [page], alone: "center" };
  }

  /** The spread before (-1) or after (1) a page's own; undefined outside the reading order. */
  beside(page: Page, step: 1 | -1): FixedSpread<Page> | undefined {
    return this.spreads[(this.at.get(page.index) ?? NaN) + step];
  }

  has(page: Page): boolean {
    return this.at.has(page.index);
  }
}
