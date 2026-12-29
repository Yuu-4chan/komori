/** A spine section as the page view shows it. */
export interface BookSection {
  index: number;
  href?: string;
  /** The spine item's properties, such as the side of a spread a page is set on. */
  properties?: string[];
  /** Whether the section is in the reading order, where turns pass through it. */
  linear?: boolean;
  /** The section's own document, once it has been read. */
  document?: Document;
  /** The nearest sections before and after it in the reading order. */
  prev(): unknown;
  next(): unknown;
}

/** Where the page view gets a book's sections from, already styled for the reader. */
export interface BookSource {
  /** The section a link target names, its fragment aside; the first one without a target. */
  section(target?: string | number): BookSection | undefined;
  /** Every section, in spine order. */
  sections(): BookSection[];
  /** A section's markup, with its images, fonts and stylesheets ready to load. */
  markup(section: BookSection): Promise<string>;
}
