import { TEXT_BLOCKS } from "./bookSearch";
import { isUnreadRoot } from "./hiddenText";
import { noteTextValid } from "./notes";

/**
 * Detached plain text; block boundaries remain readable, ruby annotations and hidden text
 * (`hiddenText.ts`, as search reads the section) excluded.
 */
export function notePassage(range: Range): string | null {
  const fragment = range.cloneContents();
  fragment.querySelectorAll("*").forEach((node) => {
    if (isUnreadRoot(node)) node.remove();
  });
  fragment.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  fragment.querySelectorAll(TEXT_BLOCKS).forEach((node) => node.append("\n"));
  const text = (fragment.textContent ?? "").replace(/\r\n?/g, "\n").trim();
  return noteTextValid(text) ? text : null;
}
