/**
 * Elements whose text a reader cannot see: the head, scripts, styles, templates, ruby fallback
 * parentheses (`rp`), a video's or audio's fallback content, SVG `title`, `desc` and `metadata`,
 * and anything the book marks `hidden`. `noscript` is not among them: book frames run no scripts,
 * so its text shows. Native `src-tauri/src/epub/details.rs` follows the same list.
 */
const HIDDEN_ELEMENTS =
  "head, script, style, template, rp, video, audio, title, desc, metadata, [hidden]";
/** An inline `display: none`, as in `style="display:none"`. */
const INLINE_NONE = /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/i;

/** Whether this element itself, not an ancestor, hides its text by the rule above. */
function hidesText(element: Element): boolean {
  if (element.matches(HIDDEN_ELEMENTS)) return true;
  const style = element.getAttribute("style");
  return !!style && INLINE_NONE.test(style);
}

/**
 * Whether text inside this element is hidden from the reader, by the rule above or by an inline
 * `display: none` on it or an ancestor. A book's own stylesheets are not read: neither the
 * archive documents search reads nor the native count apply them.
 */
export function isHiddenElement(element: Element | null): boolean {
  for (let current = element; current; current = current.parentElement) {
    if (hidesText(current)) return true;
  }
  return false;
}

/** Hidden text, or a ruby annotation (`rt`): text neither counted as read nor searched. */
export function isUnreadElement(element: Element | null): boolean {
  return !!element?.closest("rt") || isHiddenElement(element);
}

/**
 * Whether this element itself, not an ancestor, holds unread text: a ruby annotation or an
 * element the rule above hides. A walk from the top that skips these skips all unread text.
 */
export function isUnreadRoot(element: Element): boolean {
  return element.matches("rt") || hidesText(element);
}
