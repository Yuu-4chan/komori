import { useSearchParams } from "react-router-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnkiSettings } from "../features/anki/AnkiSettings";
import { version } from "../../package.json";
import {
  ChartBarIcon,
  ChatTextIcon,
  GearSixIcon,
  HardDrivesIcon,
  TranslateIcon,
  KeyboardIcon,
  DevicesIcon,
  MagnifyingGlassIcon,
} from "@phosphor-icons/react";

import { PageHeader } from "../components/layout/PageHeader";
import { useShellSearchSlot } from "../components/layout/shellSlots";
import { AppThemeSettings } from "../features/appearance/AppThemeSettings";
import { useAppearance } from "../features/appearance/AppearanceProvider";
import { DictionarySources } from "../features/dictionary/DictionarySources";
import { lookupLanguageOf } from "../features/dictionary/lookupLanguage";
import { AnkiIcon } from "../features/anki/AnkiIcon";
import { DiscordIcon } from "../features/discord/DiscordIcon";
import { DiscordSettings } from "../features/discord/DiscordSettings";
import { DevicesSettings } from "../features/devices/DevicesSettings";
import { WordAudioSettings } from "../features/dictionary/WordAudioSettings";
import { LibrarySettings } from "../features/library/LibrarySettings";
import { LibrarySearch } from "../features/library/LibraryToolbar";
import { ReaderPopupSettings } from "../features/reader/ReaderPopupSettings";
import { StatisticsSettings } from "../features/statistics/StatisticsSettings";
import { StorageSettings } from "../features/storage/StorageSettings";
import { SettingsSearchResults } from "../features/settings/SettingsSearchResults";
import {
  searchSettings,
  settingRow,
  switchOf,
  type SettingsMatch,
  type SettingsSectionId,
} from "../features/settings/settingsSearch";
import { MotionSettingsCard } from "../features/motion/MotionSettingsCard";
import { GeneralSettings } from "../features/startup/GeneralSettings";
import { ShortcutSettings } from "../features/reader/ShortcutSettings";
import { useI18n } from "../i18n/i18n";

const sections = [
  {
    id: "general",
    label: "settings.general",
    title: "settings.generalTitle",
    description: "settings.generalDescription",
    icon: GearSixIcon,
  },
  {
    id: "storage",
    label: "settings.storage",
    title: "settings.storageTitle",
    description: "settings.storageDescription",
    icon: HardDrivesIcon,
  },
  {
    id: "shortcuts",
    label: "settings.shortcuts",
    title: "settings.shortcutsTitle",
    description: "settings.shortcutsDescription",
    icon: KeyboardIcon,
  },
  {
    id: "popup",
    label: "settings.popup",
    title: "settings.popupTitle",
    description: "settings.popupDescription",
    icon: ChatTextIcon,
  },
  {
    id: "dictionary",
    label: "settings.dictionary",
    title: "settings.dictionaryTitle",
    description: "settings.dictionaryDescription",
    icon: TranslateIcon,
  },
  {
    id: "statistics",
    label: "settings.statistics",
    title: "settings.statisticsTitle",
    description: "settings.statisticsDescription",
    icon: ChartBarIcon,
  },
  {
    id: "anki",
    label: "settings.anki",
    title: "settings.ankiTitle",
    description: "settings.ankiDescription",
    icon: AnkiIcon,
  },
  {
    id: "discord",
    label: "settings.discord",
    title: "settings.discordTitle",
    description: "settings.discordDescription",
    icon: DiscordIcon,
  },
  {
    id: "devices",
    label: "settings.devices",
    title: "settings.devicesTitle",
    description: "settings.devicesDescription",
    icon: DevicesIcon,
  },
] as const;

type SectionId = SettingsSectionId;

/** How long a setting opened from the search may take to load, and stays marked. */
const FIND_MS = 3000;
const MARKED_MS = 2000;

const groups = [
  { label: "settings.groupApplication", ids: ["general", "storage", "shortcuts"] },
  { label: "settings.groupReading", ids: ["popup", "dictionary", "statistics"] },
  { label: "settings.groupIntegrations", ids: ["anki", "discord", "devices"] },
] as const;

/** Categories that were folded into others still open where their settings now live. */
const movedSections: Record<string, SectionId> = {
  appearance: "general",
  library: "general",
  backup: "storage",
};

export function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { t } = useI18n();
  const { lookupLanguage, setLookupLanguage, starterDefinitions, setStarterDefinitions } =
    useAppearance();
  const requested = searchParams.get("section") ?? "";
  const activeSection =
    sections.find(({ id }) => id === (movedSections[requested] ?? requested)) ?? sections[0];
  const section = activeSection.id;
  const headingRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const previousSection = useRef(section);
  function revealSection() {
    // Compact layouts stack the categories above the section, so move past them; wider ones
    // bring the heading back only when the previous section left it scrolled away.
    headingRef.current?.scrollIntoView?.({
      block: window.innerWidth <= 960 ? "start" : "nearest",
    });
  }
  useLayoutEffect(() => {
    if (previousSection.current === section) return;
    previousSection.current = section;
    revealSection();
  }, [section]);
  const searchSlot = useShellSearchSlot();
  const contentRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const matches = useMemo(() => searchSettings(query, sections, t), [query, t]);
  // A stacked layout has the results under the categories.
  useLayoutEffect(() => {
    if (searching && window.innerWidth <= 960) headingRef.current?.scrollIntoView?.();
  }, [searching]);
  // The setting chosen in the results: found once its section shows it, scrolled to and marked.
  const [wanted, setWanted] = useState<{ section: SectionId; labels: string[] } | null>(null);
  useEffect(() => {
    const content = contentRef.current;
    if (wanted?.section !== section || !content) return;
    let row: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const find = () => {
      row = null;
      for (const label of wanted.labels) row ??= settingRow(content, label);
      if (!row) return;
      observer.disconnect();
      clearTimeout(timer);
      row.scrollIntoView?.({ block: "center" });
      row.dataset.found = "";
      const control = row.matches("button, input, select")
        ? row
        : row.querySelector<HTMLElement>("button, input, select, [tabindex='0']");
      control?.focus({ preventScroll: true });
      timer = setTimeout(() => setWanted(null), MARKED_MS);
    };
    const observer = new MutationObserver(find);
    observer.observe(content, { childList: true, subtree: true });
    timer = setTimeout(() => setWanted(null), FIND_MS);
    find();
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      if (row) delete row.dataset.found;
    };
  }, [section, wanted]);
  function openMatch({ section: id, setting }: SettingsMatch) {
    setSection(id);
    const shownBy = setting && switchOf(setting);
    setWanted(
      setting ? { section: id, labels: shownBy ? [t(setting), t(shownBy)] : [t(setting)] } : null,
    );
  }
  // A short window scrolls the sticky categories; keep the chosen one in view there, including
  // a section opened by its URL.
  useLayoutEffect(() => {
    const sidebar = sidebarRef.current;
    const active = sidebar?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!sidebar || !active || sidebar.scrollHeight <= sidebar.clientHeight) return;
    const bounds = sidebar.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.top < bounds.top) sidebar.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) sidebar.scrollTop += item.bottom - bounds.bottom;
  }, [section]);
  function setSection(id: SectionId) {
    setQuery("");
    setWanted(null);
    if (id === section) revealSection();
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("section", id);
      return next;
    });
  }
  const SectionIcon = activeSection.icon;
  const search = (
    <div
      className="app-topbar__search-field"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !matches.length) return;
        if (event.key === "Enter") openMatch(matches[0]);
        else if (event.key === "ArrowDown")
          contentRef.current?.querySelector<HTMLElement>(".settings-results button")?.focus();
        else return;
        event.preventDefault();
      }}
    >
      <LibrarySearch label={t("settings.search")} onQueryChange={setQuery} query={query} />
    </div>
  );
  return (
    <div className="page page--settings">
      {searchSlot ? createPortal(search, searchSlot) : search}
      <PageHeader title={t("settings.title")} description={t("settings.description")} />

      <div className="settings-layout">
        <div className="settings-sidebar" ref={sidebarRef}>
          <nav className="settings-navigation" aria-label={t("settings.categories")}>
            {groups.map((group) => (
              <div
                className="settings-navigation__group"
                key={group.label}
                role="group"
                aria-label={t(group.label)}
              >
                <div className="settings-navigation__items">
                  {sections
                    .filter(({ id }) => group.ids.some((candidate) => candidate === id))
                    .map(({ id, label, description, icon: Icon }) => (
                      <button
                        key={id}
                        type="button"
                        aria-label={t(label)}
                        aria-describedby={`settings-${id}-description`}
                        aria-current={section === id && !searching ? "page" : undefined}
                        onClick={() => setSection(id)}
                      >
                        <span className="settings-navigation__icon" aria-hidden="true">
                          <Icon size={18} weight="fill" />
                        </span>
                        <span>
                          <strong>{t(label)}</strong>
                          <small id={`settings-${id}-description`}>{t(description)}</small>
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </nav>
          <p className="settings-note">{t("settings.version", { version })}</p>
        </div>
        <div className="settings-content" ref={contentRef}>
          <div className="settings-content__heading" ref={headingRef}>
            <span className="settings-card__icon">
              {searching ? (
                <MagnifyingGlassIcon aria-hidden="true" weight="duotone" />
              ) : (
                <SectionIcon aria-hidden="true" weight="duotone" />
              )}
            </span>
            <h2>{t(searching ? "settings.search" : activeSection.title)}</h2>
          </div>
          {searching ? (
            <SettingsSearchResults matches={matches} onChoose={openMatch} sections={sections} />
          ) : (
            <>
              {section === "general" && (
                <>
                  <AppThemeSettings />
                  <LibrarySettings />
                  <GeneralSettings />
                  <MotionSettingsCard />
                </>
              )}
              {section === "storage" && <StorageSettings />}
              {section === "shortcuts" && <ShortcutSettings />}
              {section === "popup" && (
                <ReaderPopupSettings onDictionarySettings={() => setSection("dictionary")} />
              )}
              {section === "anki" && <AnkiSettings lookupLanguage={lookupLanguage} />}
              {section === "discord" && <DiscordSettings />}
              {section === "devices" && <DevicesSettings />}
              {section === "dictionary" && (
                <>
                  <DictionarySources
                    shownLanguage={lookupLanguageOf(searchParams.get("language"))}
                    lookupLanguage={lookupLanguage}
                    onLookupLanguageChange={setLookupLanguage}
                    starterDefinitions={starterDefinitions}
                    onStarterDefinitionsChange={setStarterDefinitions}
                  />
                  <WordAudioSettings />
                </>
              )}
              {section === "statistics" && <StatisticsSettings />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
