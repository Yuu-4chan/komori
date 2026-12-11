import { editableTarget } from "./lookupTriggers";
import { matchesModifiers, shortcutCommand } from "./shortcuts";
import { i18n } from "../../i18n/i18n";

export function activateExpression(popup: HTMLElement, expression: Element, scroll = false) {
  const expressions = Array.from(popup.querySelectorAll<HTMLElement>("[data-popup-expression]"));
  if (!expressions.includes(expression as HTMLElement)) return;
  for (const entry of expressions) entry.dataset.active = String(entry === expression);
  const status = popup.querySelector("[data-active-expression-status]");
  if (status)
    status.textContent = i18n().t("popup.activeExpression", {
      index: expressions.indexOf(expression as HTMLElement) + 1,
      count: expressions.length,
    });
  const body = popup.querySelector<HTMLElement>(".reader-lookup__body");
  if (scroll && body) {
    // A taller-than-viewport entry can intersect both edges, making `nearest`
    // scrolling a no-op when returning to it. Scroll only the popup to its start.
    const padding = Number.parseFloat(getComputedStyle(body).paddingTop) || 0;
    body.scrollTop = Math.max(
      0,
      body.scrollTop +
        expression.getBoundingClientRect().top -
        body.getBoundingClientRect().top -
        padding,
    );
  }
}

function topmostPopup(): HTMLElement | undefined {
  return Array.from(
    document.querySelectorAll<HTMLElement>(".reader-lookup:not(.reader-lookup--preview)"),
  ).at(-1);
}

function activeEntry(popup: HTMLElement): HTMLElement | undefined {
  const expressions = Array.from(popup.querySelectorAll<HTMLElement>("[data-popup-expression]"));
  return expressions.find((entry) => entry.dataset.active === "true") ?? expressions[0];
}

/** Stops waiting for the Anki shortcut pressed last, if it still waits. */
let stopPending: (() => void) | null = null;
/** How long a pressed Anki shortcut waits for the popup to load and its button to be ready. */
const PENDING_LIMIT = 10_000;

/**
 * Presses the active entry's Anki `action` button. Pressed while the popup is still loading or
 * the entry is still checking Anki, it waits until the button is ready, so the key is not lost;
 * a button disabled for another reason (its tooltip says why) ends the wait.
 */
function pressAnkiAction(popup: HTMLElement, action: "add" | "browse") {
  stopPending?.();
  const attempt = (): boolean => {
    if (!popup.isConnected || topmostPopup() !== popup) return true;
    if (popup.querySelector(".reader-lookup__body[aria-busy='true']")) return false;
    const entry = activeEntry(popup);
    const button = entry?.querySelector<HTMLButtonElement>(`[data-anki-action="${action}"]`);
    if (button && !button.disabled) {
      button.click();
      return true;
    }
    return !entry?.querySelector(".anki-action--checking");
  };
  if (attempt()) return;
  const observer = new MutationObserver(() => {
    if (attempt()) stop();
  });
  const timer = window.setTimeout(() => stop(), PENDING_LIMIT);
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    if (stopPending === stop) stopPending = null;
  };
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["disabled", "class", "aria-busy", "data-active"],
  });
  stopPending = stop;
}

/** Only the topmost popup handles commands, even when focus is still in the EPUB iframe. */
export function popupShortcut(event: KeyboardEvent | WheelEvent): boolean {
  const popup = topmostPopup();
  if (!popup || event.defaultPrevented || editableTarget(event.target)) return false;
  const expressions = Array.from(popup.querySelectorAll<HTMLElement>("[data-popup-expression]"));
  const active = activeEntry(popup);
  if ("key" in event) {
    const command = shortcutCommand(event, "Dictionary popup");
    if (command !== "anki-add" && command !== "anki-browse") return false;
    event.preventDefault();
    pressAnkiAction(popup, command === "anki-add" ? "add" : "browse");
    return true;
  }
  if (!matchesModifiers(event, "alt") || !Number.isFinite(event.deltaY) || !event.deltaY)
    return false;
  event.preventDefault();
  if (active) {
    const index = Math.max(
      0,
      Math.min(expressions.length - 1, expressions.indexOf(active) + Math.sign(event.deltaY)),
    );
    activateExpression(popup, expressions[index], true);
  }
  return true;
}
