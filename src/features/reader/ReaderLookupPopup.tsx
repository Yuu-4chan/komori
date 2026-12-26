import { useI18n } from "../../i18n/i18n";
import { ArrowSquareOutIcon, TranslateIcon } from "@phosphor-icons/react";
import { type Ref, type CSSProperties, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useDictionaryRevision } from "../dictionary/useDictionaryRevision";

import { EmptyState } from "../../components/ui/EmptyState";
import { IconButton } from "../../components/ui/IconButton";
import {
  groupKey,
  lookupDictionary,
  useWordAudioAvailable,
  type DictionaryLookup,
} from "../dictionary/DictionaryResults";
import { useAppearance } from "../appearance/AppearanceProvider";
import { popupThemeStyle } from "./popupThemes";
import { resolveReaderTheme } from "./readerThemes";
import { KanjiCard } from "../dictionary/KanjiCard";
import { DictionaryLookupEntry, LookupEntry } from "../dictionary/LookupEntry";
import { type ReaderCardContext } from "../anki/AnkiAction";
import { lookupPopupFontSize } from "./lookupPopup";
import { usePopupScanning, type ChildLookupRequest } from "./popupScanning";
import { activateExpression } from "./popupShortcuts";
import { usePopupFont } from "./popupFont";
import type { LookupLanguage } from "../dictionary/lookupLanguage";

/** The popup's box: the preview keeps the saved height, a lookup shrinks to its content. */
function fitted(placement: ReaderLookupPopupProps["placement"], preview?: boolean): CSSProperties {
  if (!placement) return {};
  const { left, top, width, height, above } = placement;
  if (preview) return { left, top, width, height };
  if (above) return { left, width, maxHeight: height, bottom: `calc(100% - ${top + height}px)` };
  return { left, top, width, maxHeight: height };
}

type LookupState =
  | { status: "initial" }
  | { status: "loading" }
  | { status: "ready"; lookup: DictionaryLookup }
  | { status: "error" };

export type { ChildLookupRequest } from "./popupScanning";

interface ReaderLookupPopupProps {
  /** The trimmed text to look up. A new query needs a new popup (keyed by its selection). */
  query: string;
  /**
   * For a scan from a later part of a hyphenated word, how many characters of `query` come before
   * that part (see `ReaderSelection.part`).
   */
  part?: number;
  readerContext?: ReaderCardContext;
  /**
   * Where the popup shows, in its container's CSS pixels. Outside the preview the height is a
   * maximum: a short entry gets a shorter popup, kept against the selection, so one placed
   * `above` it keeps its bottom edge. Without it, the popup fills the sheet holding it.
   */
  placement?: { left: number; top: number; width: number; height: number; above?: boolean };
  /** A lookup kept under the one a sheet shows, until Back returns to it. */
  hidden?: boolean;
  /**
   * Successful longest matched start in Unicode characters, and where it starts in the query;
   * zero for failure/no match.
   */
  onMatch?: (length: number, offset?: number) => void;
  /** Search the Dictionary page, as a headword kanji or glossary term link does there. */
  onSearchTerm: (term: string) => void;
  /**
   * Look up text from inside this popup (a scan, a selection, a headword kanji or glossary link)
   * in a child popup. Without it, kanji and links search the Dictionary page.
   */
  onChildLookup?: (request: ChildLookupRequest) => number | undefined;
  /** The child popup open above this one, by the id `onChildLookup` returned for it. */
  childId?: number;
  /** Pointer presses inside this popup (a child popup's parent closes its children). */
  onPointerDown?: () => void;
  ref?: Ref<HTMLElement>;
  preview?: boolean;
  retry?: number;
  /**
   * Whether an installed dictionary can supply definitions (null until known), read once by the
   * Reader for all its popups. The settings preview sits beside its own source settings.
   */
  definitionSources?: boolean | null;
  /**
   * The book's language when lookups read another and no imported dictionary of the book's
   * language supplies definitions: a lookup that matches nothing says so.
   */
  bookWithoutDictionary?: LookupLanguage;
  /** The language the open book's lookups read; the preview reads the app's lookup language. */
  language?: LookupLanguage;
}

/**
 * The lookup of a Reader selection: each matched headword as an entry with its actions on the
 * headword's row, or in the dictionary style, as just its headword, furigana and
 * definitions. It looks its query up once; a response arriving after it closed is discarded.
 */
export function ReaderLookupPopup({
  query,
  part,
  readerContext,
  placement,
  hidden,
  onMatch,
  onSearchTerm,
  onChildLookup,
  childId,
  onPointerDown,
  ref,
  preview = false,
  retry = 0,
  definitionSources = null,
  bookWithoutDictionary,
  language,
}: ReaderLookupPopupProps) {
  const appearance = useAppearance();
  const i18n = useI18n();
  const { t } = i18n;
  const noDictionaryFor = (language: LookupLanguage) =>
    t("popup.noLanguageDictionary", {
      language: i18n.inSentence(i18n.languageName(language) ?? language),
    });
  const {
    readerPopupDefinitionSources,
    readerPopupFrequencySources,
    readerPopupPitchSources,
    readerPopupPronunciationSources,
    readerPopupShowDictionaryNames,
    readerPopupShowPitch,
    readerPopupShowFrequency,
    readerPopupAnkiAction,
    readerPopupVoiceAction,
    readerPopupTheme,
    readerPopupRadius,
    readerPopupFontSize,
    readerPopupLineHeight,
    readerPopupCustomPalette,
    readerPopupMaxResults,
    readerPopupReadingPosition,
    readerPopupStyle,
    readerPopupFont,
    readerTheme,
    readerCustomThemes,
  } = appearance;
  const lookupLanguage = language ?? appearance.lookupLanguage;
  /** The Dictionary settings, showing the dictionaries of `language`. */
  const dictionarySettings = (language: LookupLanguage) =>
    "/settings?section=dictionary" +
    (language === appearance.lookupLanguage ? "" : `&language=${language}`);
  const dictionaryStyle = readerPopupStyle === "dictionary";
  const font = usePopupFont(readerPopupFont, lookupLanguage);
  const [state, setState] = useState<LookupState>({ status: "loading" });
  const canPlayAudio = useWordAudioAvailable();
  const revision = useDictionaryRevision();
  const previous = useRef(false);
  const root = useRef<HTMLElement | null>(null);
  const policyKey = JSON.stringify({
    definitions: readerPopupDefinitionSources,
    frequency: readerPopupFrequencySources,
    pitch: readerPopupPitchSources,
    pronunciation: readerPopupPronunciationSources,
  });

  useEffect(() => {
    let active = true;
    if (previous.current) onMatch?.(0);
    previous.current = true;
    setState({ status: query ? "loading" : "initial" });
    if (!query) return;
    const policy = JSON.parse(policyKey);
    lookupDictionary(
      query,
      Object.values(policy).every((role) => (role as { mode: string }).mode === "all")
        ? undefined
        : policy,
      readerPopupMaxResults,
      lookupLanguage,
      part,
    ).then(
      (lookup) => {
        if (!active) return;
        setState({ status: "ready", lookup });
        const hasKanji = lookup.kanji.entries.length > 0 || lookup.kanji.frequencies.length > 0;
        if (lookup.groups.length > 0 && lookup.offset)
          onMatch?.([...lookup.matched].length, lookup.offset);
        else if (lookup.groups.length > 0) onMatch?.([...lookup.matched].length);
        else onMatch?.(hasKanji ? 1 : 0);
      },
      () => {
        if (active) {
          setState({ status: "error" });
          onMatch?.(0);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [query, part, onMatch, policyKey, revision, retry, readerPopupMaxResults, lookupLanguage]);

  usePopupScanning(
    root,
    ".reader-lookup__body",
    onChildLookup,
    { ...appearance, lookupLanguage },
    childId,
  );

  // Inside the Reader, kanji and glossary links open a child popup beside the link.
  const searchTerm = onChildLookup
    ? (term: string) => {
        const focused = document.activeElement;
        const anchor =
          focused instanceof HTMLElement && root.current?.contains(focused)
            ? focused
            : root.current;
        if (anchor) onChildLookup({ query: term, rect: anchor.getBoundingClientRect() });
      }
    : onSearchTerm;

  const lookup = state.status === "ready" ? state.lookup : null;
  const showKanji =
    !!lookup && (lookup.kanji.entries.length > 0 || lookup.kanji.frequencies.length > 0);
  const entryCount = (lookup?.groups.length ?? 0) + (showKanji ? 1 : 0);

  return (
    <section
      aria-label={t("popup.label", { query })}
      className={[
        "reader-lookup",
        preview && "reader-lookup--preview",
        dictionaryStyle && "reader-lookup--dictionary",
      ]
        .filter(Boolean)
        .join(" ")}
      ref={(element) => {
        root.current = element;
        if (typeof ref === "function") ref(element);
        else if (ref) ref.current = element;
      }}
      role={preview || !placement ? "region" : "dialog"}
      hidden={hidden}
      data-popup-theme={readerPopupTheme}
      onPointerDown={(event) => {
        const expression = (event.target as Element).closest("[data-popup-expression]");
        if (expression) activateExpression(event.currentTarget, expression);
        onPointerDown?.();
      }}
      onFocusCapture={(event) => {
        const expression = (event.target as Element).closest("[data-popup-expression]");
        if (expression) activateExpression(event.currentTarget, expression);
      }}
      style={
        {
          ...popupThemeStyle(
            readerPopupTheme,
            readerPopupCustomPalette,
            resolveReaderTheme(readerTheme, readerCustomThemes),
          ),
          ...fitted(placement, preview),
          ...(placement && { borderRadius: `${readerPopupRadius}px` }),
          "--scroll-radius": `${readerPopupRadius}px`,
          "--popup-zoom": readerPopupFontSize / lookupPopupFontSize.default,
          "--popup-line-height": readerPopupLineHeight,
          "--popup-font": font,
        } as CSSProperties
      }
    >
      <div
        className="reader-lookup__body scroll-safe"
        aria-busy={state.status === "loading" || undefined}
        aria-live="polite"
      >
        {!preview && <span className="visually-hidden" data-active-expression-status />}
        {state.status === "initial" && (
          <p className="dictionary-results__message">{t("popup.initial")}</p>
        )}
        {state.status === "loading" && (
          <p className="dictionary-results__message">{t("dictionaryPage.searching")}</p>
        )}
        {state.status === "error" && (
          <p className="dictionary-results__message" role="alert">
            {t(preview ? "popup.previewFailed" : "popup.failed")}
          </p>
        )}
        {lookup && entryCount === 0 && definitionSources === false && (
          <div className="reader-lookup__empty">
            <EmptyState
              icon={TranslateIcon}
              title={t("dictionaryPage.noDictionaries")}
              description={
                lookupLanguage === "ja"
                  ? t("dictionaryPage.noDictionariesHint")
                  : noDictionaryFor(lookupLanguage)
              }
            />
            <Link className="button button--secondary" to={dictionarySettings(lookupLanguage)}>
              {t("dictionaryPage.getDictionaries")}
            </Link>
          </div>
        )}
        {lookup && entryCount === 0 && definitionSources !== false && (
          <div className="reader-lookup__empty">
            <EmptyState
              icon={TranslateIcon}
              title={t("dictionaryPage.noMatches")}
              description={
                bookWithoutDictionary
                  ? noDictionaryFor(bookWithoutDictionary)
                  : t("popup.noMatches")
              }
            />
            {bookWithoutDictionary ? (
              <Link
                className="button button--secondary"
                to={dictionarySettings(bookWithoutDictionary)}
              >
                {t("dictionaryPage.getDictionaries")}
              </Link>
            ) : (
              !dictionaryStyle && <OpenInDictionary term={query} onOpen={onSearchTerm} />
            )}
          </div>
        )}
        {lookup && entryCount > 0 && (
          <div className="reader-lookup__entries">
            {showKanji && (
              <div data-popup-expression data-active="true">
                <KanjiCard
                  character={lookup.query}
                  entries={lookup.kanji.entries}
                  frequencies={lookup.kanji.frequencies}
                  showFrequencies={!dictionaryStyle && readerPopupShowFrequency}
                  showDictionaryNames={readerPopupShowDictionaryNames}
                  actions={
                    dictionaryStyle ? undefined : (
                      <span className="lookup-entry__actions">
                        <OpenInDictionary term={lookup.query} onOpen={onSearchTerm} />
                      </span>
                    )
                  }
                />
              </div>
            )}
            {lookup.groups.map((group, index) => (
              <div
                key={groupKey(group)}
                data-popup-expression
                data-active={!showKanji && index === 0 ? "true" : "false"}
              >
                {dictionaryStyle ? (
                  <DictionaryLookupEntry
                    group={group}
                    language={lookupLanguage}
                    onSearchTerm={searchTerm}
                    showDictionaryNames={readerPopupShowDictionaryNames}
                  />
                ) : (
                  <LookupEntry
                    readerContext={readerContext}
                    // The phone has no Anki connection yet.
                    showAnkiAction={readerPopupAnkiAction}
                    showPitch={readerPopupShowPitch}
                    showFrequency={readerPopupShowFrequency}
                    showVoiceAction={readerPopupVoiceAction}
                    showDictionaryNames={readerPopupShowDictionaryNames}
                    readingPosition={readerPopupReadingPosition}
                    language={lookupLanguage}
                    canPlayAudio={canPlayAudio}
                    group={group}
                    key={groupKey(group)}
                    onSearchTerm={searchTerm}
                    onOpenDictionary={onSearchTerm}
                    start={group.text === lookup.matched ? null : group.text}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function OpenInDictionary({ term, onOpen }: { term: string; onOpen: (term: string) => void }) {
  const { t } = useI18n();
  return (
    <IconButton
      className="reader-lookup__action"
      label={t("lookupEntry.open", { expression: term })}
      onClick={() => onOpen(term)}
    >
      <ArrowSquareOutIcon aria-hidden="true" size={16} />
    </IconButton>
  );
}

/**
 * Lookups from inside a popup, with the Reader's own trigger settings: Shift over its text, hover
 * after the scan delay, and releasing a mouse selection; on the phone, a tap on its text. Scans
 * read up to the scan length from the character under the pointer (or its word's start), as the
 * book does.
 */
// A touch moving more than this, in CSS pixels, or held longer, in milliseconds, is not a tap.
