import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { isAndroid } from "../app/platform";
import { BrandMark } from "../brand/BrandMark";
import { WindowControls } from "../components/layout/WindowControls";
import { Button } from "../components/ui/Button";
import { Select } from "../components/ui/Select";
import { ToggleSetting } from "../components/ui/ToggleSetting";
import { AppThemeGrid } from "../features/appearance/AppThemeSettings";
import { useAppearance } from "../features/appearance/AppearanceProvider";
import { listDictionaries } from "../features/dictionary/dictionaryApi";
import { lookupLanguages } from "../features/dictionary/lookupLanguage";
import { dictionariesChanged } from "../features/dictionary/sourcePolicy";
import { StarterDictionaries } from "../features/dictionary/StarterDictionaries";
import { useStarterDictionaries } from "../features/dictionary/useStarterDictionaries";
import { LibraryFolders } from "../features/library/LibraryFolders";
import { finishSetup } from "../features/startup/startupApi";
import { useI18n } from "../i18n/i18n";
import {
  defaultInterfaceLanguage,
  interfaceLanguageNames,
  interfaceLanguages,
  systemInterfaceLanguage,
} from "../i18n/languages";
import { systemBarIcons, useBackCloser } from "../mobile/system";

const steps = [
  { title: "setup.welcome", Content: WelcomeStep },
  { title: "settings.dictionary", Content: DictionaryStep },
  { title: "shell.library", Content: BooksStep },
] as const;

/**
 * A new installation's first page: the interface language and theme, whether words are looked
 * up while reading and in which language, with its starter dictionaries, and the book folders.
 * Each choice is the setting itself, saved as it is made, so skipping keeps what was chosen.
 */
export function SetupPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const { title, Content } = steps[step]!;
  const last = step === steps.length - 1;
  const heading = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    if (content.current) content.current.scrollTop = 0;
    heading.current?.focus();
  }, [step]);
  const back = () => setStep((current) => Math.max(0, current - 1));
  // Android's Back returns to the step before, and the bars' icons follow the theme.
  useBackCloser(step > 0, back);
  const lightTheme = useAppearance().themeBase === "light";
  useEffect(() => (isAndroid ? systemBarIcons(lightTheme) : undefined), [lightTheme]);
  useSystemLanguage();

  const leaving = useRef(false);
  async function leave() {
    if (leaving.current) return;
    leaving.current = true;
    // A setup that cannot be marked as finished is offered again at the next start.
    await finishSetup().catch(() => {});
    navigate("/library", { replace: true });
  }

  return (
    <div className={isAndroid ? "setup setup--phone mobile-settings" : "setup"}>
      {isAndroid ? null : (
        <header className="setup__bar" data-tauri-drag-region>
          <WindowControls />
        </header>
      )}
      <main className="setup__content" ref={content}>
        <div className="setup__page">
          <div className="setup__heading">
            <BrandMark />
            <h1 ref={heading} tabIndex={-1}>
              {t(title)}
            </h1>
          </div>
          <Content />
        </div>
      </main>
      <footer className="setup__footer">
        {step > 0 ? (
          <Button onClick={back} tone="secondary">
            {t("common.back")}
          </Button>
        ) : (
          <Button onClick={() => void leave()} tone="quiet">
            {t("setup.skip")}
          </Button>
        )}
        <p className="setup__step">{t("setup.step", { step: step + 1, count: steps.length })}</p>
        <Button onClick={() => (last ? void leave() : setStep(step + 1))}>
          {t(last ? "common.done" : "setup.continue")}
        </Button>
      </footer>
    </div>
  );
}

/** Chooses the system's language as the setup opens, where Komori has it. */
function useSystemLanguage() {
  const { interfaceLanguage, setInterfaceLanguage } = useAppearance();
  const opening = useRef({ interfaceLanguage, setInterfaceLanguage });
  useEffect(() => {
    const system = systemInterfaceLanguage(navigator.languages);
    if (opening.current.interfaceLanguage === defaultInterfaceLanguage && system)
      opening.current.setInterfaceLanguage(system);
  }, []);
}

function WelcomeStep() {
  const { t } = useI18n();
  const { interfaceLanguage, setInterfaceLanguage } = useAppearance();
  return (
    <>
      <div className="settings-list">
        <div className="settings-field">
          <Select
            label={t("appearance.language")}
            onChange={setInterfaceLanguage}
            options={interfaceLanguages.map((value) => ({
              value,
              label: interfaceLanguageNames[value],
            }))}
            value={interfaceLanguage}
          />
        </div>
      </div>
      <AppThemeGrid />
    </>
  );
}

function DictionaryStep() {
  const { t } = useI18n();
  const {
    lookupLanguage,
    readerPopupEnabled,
    setLookupLanguage,
    setReaderPopupEnabled,
    setStarterDefinitions,
    starterDefinitions,
  } = useAppearance();
  const starter = useStarterDictionaries();
  const installed = useInstalledDictionaries();
  return (
    <>
      <div className="settings-list">
        <ToggleSetting
          checked={readerPopupEnabled}
          label={t("setup.lookUp")}
          onChange={setReaderPopupEnabled}
        />
        {readerPopupEnabled ? (
          <div className="settings-field">
            <Select
              label={t("popupSettings.lookupLanguage")}
              onChange={setLookupLanguage}
              options={lookupLanguages.map((value) => ({
                value,
                label: t(`lookupLanguage.${value}`),
              }))}
              value={lookupLanguage}
            />
          </div>
        ) : null}
      </div>
      {readerPopupEnabled ? (
        <StarterDictionaries
          busy={false}
          empty
          installed={installed}
          language={lookupLanguage}
          onDefinitionsChange={setStarterDefinitions}
          savedDefinitions={starterDefinitions}
          starter={starter}
        />
      ) : null}
    </>
  );
}

/** The installed dictionaries' titles, read again as downloads are added. */
function useInstalledDictionaries(): readonly string[] {
  const [titles, setTitles] = useState<readonly string[]>([]);
  useEffect(() => {
    let latest = 0;
    const read = () => {
      const request = ++latest;
      void listDictionaries().then(
        (dictionaries) => {
          if (request === latest) setTitles(dictionaries.map(({ title }) => title));
        },
        () => {},
      );
    };
    read();
    window.addEventListener(dictionariesChanged, read);
    return () => {
      latest = -1;
      window.removeEventListener(dictionariesChanged, read);
    };
  }, []);
  return titles;
}

function BooksStep() {
  return (
    <div className="setup__books mobile-settings--library">
      <LibraryFolders />
    </div>
  );
}
