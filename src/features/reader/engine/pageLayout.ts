/** The direction pages follow one another in: down the section for vertical writing. */
export type PageAxis = "horizontal" | "vertical";

/** The sizes a section's pages are laid out in, in CSS pixels. */
export interface PageLayout {
  /** The reading area. */
  width: number;
  height: number;
  /** How far a turn moves: a whole spread. */
  delta: number;
  /** One page's width, its margins included. */
  pageWidth: number;
  /** A page's text column; one page across, the whole page's. */
  columnWidth: number;
  /** The space between columns, half of it on each outer side. */
  gap: number;
  /** Pages side by side. */
  divisor: 1 | 2;
  /** Whether two pages are shown where they fit, and the width from which they do. */
  _spread: boolean;
  _minSpreadWidth: number;
  settings: { direction?: string; spread?: string };
}

/** The gap above and below a vertical page whose page layout is chosen. */
const CHOSEN_VERTICAL_GAP = 40;
const MIN_SPREAD_WIDTH = 800;

export function newPageLayout(spread: boolean): PageLayout {
  return {
    width: 0,
    height: 0,
    delta: 0,
    pageWidth: 0,
    columnWidth: 0,
    gap: 0,
    divisor: 1,
    _spread: spread,
    _minSpreadWidth: MIN_SPREAD_WIDTH,
    settings: { spread: spread ? "auto" : "none" },
  };
}

/** A twelfth of the width, in whole pixels on each side. */
function automaticGap(width: number): number {
  const gap = Math.floor(width / 12);
  return gap - (gap % 2);
}

/** Size the pages for a reading area. Without a chosen gap, the automatic one applies. */
export function sizePages(
  layout: PageLayout,
  area: { width: number; height: number },
  { axis, fixed, gap, chosen }: { axis: PageAxis; fixed: boolean; gap?: number; chosen: boolean },
): void {
  const width = Math.max(1, area.width);
  const height = Math.max(1, area.height);
  const vertical = axis === "vertical";
  layout.width = width;
  layout.height = height;
  layout.divisor = !vertical && layout._spread && width >= layout._minSpreadWidth ? 2 : 1;
  layout.gap = fixed
    ? 0
    : vertical && chosen
      ? CHOSEN_VERTICAL_GAP
      : gap !== undefined && gap >= 0
        ? gap
        : automaticGap(width);
  layout.pageWidth = width / layout.divisor;
  layout.columnWidth = layout.divisor === 2 ? layout.pageWidth - layout.gap : width;
  layout.delta = vertical ? height : width;
}

/** What a section shares its spread with, which sets how many pages it takes. */
export type SpreadRole = "image" | "text" | undefined;

/**
 * The pages a section takes, given those its content reaches. Sections shown alone fill whole
 * spreads. An image page beside a partner takes one page, and the text beside an image page
 * an odd number, so the two sections end on a whole spread.
 */
export function sectionPages(
  reached: number,
  divisor: 1 | 2,
  role: SpreadRole,
  imagePage: boolean,
): number {
  if (role === "image") return 1;
  if (role === "text") return reached + 1 - (reached % 2);
  if (imagePage) return divisor;
  return divisor === 2 ? reached + (reached % 2) : reached;
}
