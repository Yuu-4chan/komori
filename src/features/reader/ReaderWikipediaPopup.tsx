import { ArrowSquareOutIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "../../i18n/i18n";
import { useAppearance } from "../appearance/AppearanceProvider";
import { popupThemeStyle } from "./popupThemes";
import { resolveReaderTheme } from "./readerThemes";
import { openExternalLink } from "../dictionary/dictionaryApi";
import { getWikipediaSummary, type WikipediaSummary } from "./wikipedia";
import { usePopupScanning, type ChildLookupRequest } from "./popupScanning";

/**
 * The Wikipedia page a selection names, in a card where the text menu opened: its title,
 * description and introduction, with a button that opens the page in the browser. It wears the
 * lookup popup's theme (the Popup theme setting, the book's page by default), radius and shadow.
 * Its text can be selected and copied, and looked up as the book's is, in a lookup popup above
 * it. Escape, a press outside it, its lookups and its text menu, or leaving the window closes it; while a lookup
 * shows, Escape is the lookup's.
 */
export function ReaderWikipediaPopup({
  text,
  language,
  position,
  onClose,
  onLookup,
  lookupId,
  container,
}: {
  text: string;
  /** The book's language, or else the interface's. */
  language: string | null;
  position: { x: number; y: number };
  onClose: () => void;
  /** Looks up text from the card, returning the lookup's id; without it, nothing is looked up. */
  onLookup?: (request: ChildLookupRequest) => number | undefined;
  /** The lookup open from the card, by the id `onLookup` returned for it. */
  lookupId?: number;
  /** Where the card is placed in the page; the document's body by default. */
  container?: HTMLElement | null;
}) {
  const { t } = useI18n();
  const appearance = useAppearance();
  const {
    readerPopupTheme,
    readerPopupCustomPalette,
    readerPopupRadius,
    readerTheme,
    readerCustomThemes,
  } = appearance;
  const [summary, setSummary] = useState<WikipediaSummary | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  usePopupScanning(card, ".reader-wikipedia__text", onLookup, appearance, lookupId);

  useEffect(() => {
    let active = true;
    void getWikipediaSummary(text, language).then(
      (found) => {
        if (active) setSummary(found);
      },
      () => {
        if (active) setSummary({ status: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [text, language]);

  // Kept inside the window as its content arrives.
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    const gutter = 8;
    element.style.left = `${Math.max(gutter, Math.min(position.x, window.innerWidth - bounds.width - gutter))}px`;
    element.style.top = `${Math.max(gutter, Math.min(position.y, window.innerHeight - bounds.height - gutter))}px`;
  }, [position, summary]);

  useEffect(() => {
    const returnFocus = document.activeElement as HTMLElement | null;
    card.current?.focus({ preventScroll: true });
    // The lookups it opens are its own: a press in one keeps it, and Escape closes them first.
    // So is the text menu its selection opens: closing under it would take its Copy away.
    const lookups = () => document.querySelector(".reader-lookup:not(.reader-lookup--preview)");
    const pointer = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!card.current?.contains(target) && !target?.closest?.(".reader-lookup, .context-menu"))
        close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || lookups()) return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    const blur = () => close.current();
    document.addEventListener("mousedown", pointer);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("mousedown", pointer);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", blur);
      returnFocus?.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      aria-busy={summary === null}
      aria-label={t("wikipedia.label")}
      className="reader-wikipedia"
      data-popup-theme={readerPopupTheme}
      ref={card}
      role="dialog"
      style={
        {
          ...popupThemeStyle(
            readerPopupTheme,
            readerPopupCustomPalette,
            resolveReaderTheme(readerTheme, readerCustomThemes),
          ),
          borderRadius: `${readerPopupRadius}px`,
          "--scroll-radius": `${readerPopupRadius}px`,
        } as CSSProperties
      }
      tabIndex={-1}
    >
      {summary === null ? (
        <p className="reader-wikipedia__status" role="status">
          {t("wikipedia.searching")}
        </p>
      ) : summary.status === "found" ? (
        <>
          <div className="reader-wikipedia__header">
            <div className="reader-wikipedia__text">
              <h2 dir="auto">{summary.title}</h2>
              {summary.description ? <p dir="auto">{summary.description}</p> : null}
            </div>
            <button
              aria-label={t("wikipedia.open")}
              className="icon-button"
              onClick={() => {
                void openExternalLink(summary.url).catch(() => {});
                close.current();
              }}
              title={t("wikipedia.open")}
              type="button"
            >
              <ArrowSquareOutIcon aria-hidden="true" size={18} />
            </button>
          </div>
          {summary.extract ? (
            <div className="reader-wikipedia__extract reader-wikipedia__text">
              {summary.extract
                .split(/\n+/)
                .filter((paragraph) => paragraph.trim())
                .map((paragraph, index) => (
                  <p dir="auto" key={index}>
                    {paragraph}
                  </p>
                ))}
            </div>
          ) : null}
        </>
      ) : (
        <p className="reader-wikipedia__status" role="status">
          {t(summary.status === "missing" ? "wikipedia.missing" : "wikipedia.failed")}
        </p>
      )}
    </div>,
    container ?? document.body,
  );
}
