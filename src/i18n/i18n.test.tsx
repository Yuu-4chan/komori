import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider, useAppearance } from "../features/appearance/AppearanceProvider";
import { AppThemeSettings } from "../features/appearance/AppThemeSettings";
import {
  defaultAppearance,
  normalizeAppearancePreferences,
  type AppearancePreferences,
} from "../features/appearance/appearancePreferences";
import { ReaderShell } from "../features/reader/ReaderShell";
import type { ReaderRendererFactory } from "../features/reader/renderer";
import { catalogs, i18n, I18nProvider, translatorFor, useI18n } from "./i18n";
import { interfaceLanguageNames, interfaceLanguages, type InterfaceLanguage } from "./languages";
import { en } from "./messages/en";

// The module-level translator follows the last provider rendered; start each test in English.
afterEach(() => {
  render(<I18nProvider language="en">{null}</I18nProvider>).unmount();
  document.documentElement.lang = "";
  document.documentElement.dir = "";
});

const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();
const pluralBase = (key: string) => /^(.*)_(zero|one|two|few|many|other)$/.exec(key)?.[1];
const englishKeys = Object.keys(en);

describe("interface language catalogs", () => {
  it.each(interfaceLanguages.filter((language) => language !== "en"))(
    "%s translates every English message with the same placeholders",
    (language) => {
      const catalog = catalogs[language] as Record<string, string>;
      const rules = new Intl.PluralRules(language);
      for (const key of englishKeys) {
        const base = pluralBase(key);
        if (base) {
          // Each plural form the language uses is present; English's _one is optional otherwise.
          const form = key.slice(base.length + 1) as Intl.LDMLPluralRule;
          const needed =
            form === "other" || rules.resolvedOptions().pluralCategories.includes(form);
          if (needed) expect(catalog[key], `${language} ${key}`).toBeTruthy();
          else continue;
        } else {
          expect(catalog[key], `${language} ${key}`).toBeTruthy();
        }
        // A plural form may also hold the count, as Russian's _one does for 21.
        const allowed = [en[key as keyof typeof en], base && en[`${base}_other` as keyof typeof en]]
          .filter((text) => text !== undefined && text !== "")
          .map((text) => placeholders(text).join());
        expect(allowed, `${language} ${key}`).toContain(placeholders(catalog[key]).join());
      }
      for (const key of Object.keys(catalog)) {
        const base = pluralBase(key);
        expect(base ? `${base}_other` in en : key in en, `${language} has unknown ${key}`).toBe(
          true,
        );
      }
    },
  );

  it.each(interfaceLanguages.filter((language) => language !== "en"))(
    "%s has every plural form its language uses, each with the count's placeholders",
    (language) => {
      const catalog = catalogs[language] as Record<string, string>;
      const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
      const bases = englishKeys.flatMap((key) =>
        key.endsWith("_other") ? [pluralBase(key)!] : [],
      );
      const missing: string[] = [];
      const wrong: string[] = [];
      for (const base of bases) {
        const other = placeholders(en[`${base}_other` as keyof typeof en]);
        // A form may leave the count out where its word says it ("one book", Arabic's dual).
        const allowed = [other.join(), other.filter((name) => name !== "count").join()];
        for (const form of forms) {
          const text = catalog[`${base}_${form}`];
          if (text === undefined) missing.push(`${base}_${form}`);
          else if (!allowed.includes(placeholders(text).join())) wrong.push(`${base}_${form}`);
        }
      }
      expect(missing, `${language} misses plural forms`).toEqual([]);
      expect(wrong, `${language} plural placeholders`).toEqual([]);
    },
  );

  it.each(interfaceLanguages)("%s names the book text menu's items apart", (language) => {
    const catalog = catalogs[language] as Record<string, string>;
    const items = [
      "textMenu.lookUp",
      "sidebar.find",
      "textMenu.copy",
      "textMenu.note",
      "textMenu.highlight",
      "textMenu.wikipedia",
    ].map((key) => catalog[key]);
    expect(new Set(items).size, items.join(" | ")).toBe(items.length);
  });

  it("names each language in itself", () => {
    expect(interfaceLanguages).toEqual([
      "en",
      "ja",
      "zh-CN",
      "zh-TW",
      "ko",
      "de",
      "es",
      "fr",
      "it",
      "pt-BR",
      "ru",
      "nl",
      "pl",
      "sv",
      "nb",
      "da",
      "fi",
      "el",
      "tr",
      "ar",
      "hi",
      "th",
      "vi",
      "id",
    ]);
    expect(interfaceLanguageNames).toEqual({
      en: "English",
      ja: "日本語",
      "zh-CN": "简体中文",
      "zh-TW": "繁體中文",
      ko: "한국어",
      de: "Deutsch",
      es: "Español",
      fr: "Français",
      it: "Italiano",
      "pt-BR": "Português (Brasil)",
      ru: "Русский",
      nl: "Nederlands",
      pl: "Polski",
      sv: "Svenska",
      nb: "Norsk",
      da: "Dansk",
      fi: "Suomi",
      el: "Ελληνικά",
      tr: "Türkçe",
      ar: "العربية",
      hi: "हिन्दी",
      th: "ไทย",
      vi: "Tiếng Việt",
      id: "Bahasa Indonesia",
    });
  });

  it("falls back to English for a missing message", () => {
    const ja = catalogs.ja as Record<string, string | undefined>;
    const saved = ja["common.cancel"];
    delete ja["common.cancel"];
    try {
      expect(translatorFor("ja").t("common.cancel")).toBe(en["common.cancel"]);
      expect(translatorFor("ja").t("common.close")).toBe("閉じる");
    } finally {
      ja["common.cancel"] = saved;
    }
  });

  it("chooses plural forms and formats numbers and dates per language", () => {
    const tp = (language: InterfaceLanguage, count: number) =>
      translatorFor(language).tp("images.count", count);
    expect([tp("en", 1), tp("en", 0), tp("en", 1234)]).toEqual([
      "1 image",
      "0 images",
      "1,234 images",
    ]);
    // Brazilian interfaces read zero as plural.
    expect([tp("pt-BR", 1), tp("pt-BR", 0), tp("pt-BR", 1234)]).toEqual([
      "1 imagem",
      "0 imagens",
      "1.234 imagens",
    ]);
    expect(tp("ja", 1)).toBe("1枚の画像");
    expect(tp("ko", 3)).toBe("이미지 3개");
    expect(tp("zh-CN", 2)).toBe("2张图片");
    expect(tp("zh-TW", 2)).toBe("2張圖片");
    // French reads zero as singular; Russian has a form for 2–4 and another for 5–20.
    expect([tp("fr", 0), tp("fr", 2)]).toEqual(["0 image", "2 images"]);
    expect([tp("de", 1), tp("es", 3), tp("it", 3)]).toEqual(["1 Bild", "3 imágenes", "3 immagini"]);
    expect([tp("ru", 1), tp("ru", 3), tp("ru", 5), tp("ru", 21)]).toEqual([
      "1 изображение",
      "3 изображения",
      "5 изображений",
      "21 изображение",
    ]);
    const day = new Date(2026, 9, 5);
    const options = { year: "numeric", month: "long", day: "numeric" } as const;
    expect(translatorFor("en").date(day, options)).toBe("October 5, 2026");
    expect(translatorFor("ja").date(day, options)).toBe("2026年10月5日");
    expect(translatorFor("pt-BR").date(day, options)).toBe("5 de outubro de 2026");
    // Latin-script counts use English suffixes, with localized decimal separators.
    expect(translatorFor("en").compact(12_345_678, 1)).toBe("12.3M");
    const latin = [
      "pt-BR",
      "de",
      "es",
      "fr",
      "it",
      "nl",
      "pl",
      "sv",
      "nb",
      "da",
      "fi",
      "tr",
      "vi",
      "id",
    ] as const;
    for (const language of latin)
      expect(translatorFor(language).compact(12_345_678, 1), language).toBe("12,3M");
    // Other scripts keep their own short forms; Arabic writes Western digits.
    expect(translatorFor("el").compact(12_345_678, 1)).toMatch(/^12,3\sεκ\.$/);
    expect(translatorFor("ar").compact(12_345_678, 1)).toMatch(/^12\.3\sمليون$/);
    expect(translatorFor("ar").number(1_234_567)).toBe("1,234,567");
    expect(translatorFor("hi").number(1_234_567)).toBe("12,34,567");
    expect(translatorFor("es").compact(1_234, 1)).toBe("1,2K");
    expect(translatorFor("ru").compact(12_345_678, 1)).toBe("12,3 млн");
    expect(translatorFor("pt-BR").compact(1_234_567_890, 1)).toBe("1,2B");
    // Durations use each language's own units, a non-breaking space between number and unit
    // (Brazilian Portuguese joins them); English keeps one letter a unit.
    const durations = {
      en: "8h 20m",
      "pt-BR": "8h 20min",
      es: "8 h 20 min",
      fr: "8 h 20 min",
      it: "8 h 20 min",
      de: "8 Std. 20 Min.",
      nl: "8 u 20 min",
      sv: "8 tim 20 min",
      nb: "8 t 20 min",
      da: "8 t. 20 min.",
      fi: "8 t 20 min",
      pl: "8 godz. 20 min",
      tr: "8 sa 20 dk",
      vi: "8 giờ 20 phút",
      id: "8 j 20 mnt",
      ru: "8 ч 20 мин",
    } as const;
    for (const [language, duration] of Object.entries(durations))
      expect(
        translatorFor(language as InterfaceLanguage).t("duration.hoursMinutes", {
          hours: 8,
          minutes: 20,
        }),
        language,
      ).toBe(duration.replace(/(\d) /g, "$1\u00a0"));
    // The approved short units: two letters and a stop in Latin scripts, the language's own
    // words elsewhere.
    const units = {
      nl: "Te.",
      pl: "Zn.",
      sv: "Te.",
      nb: "Te.",
      da: "Te.",
      fi: "Me.",
      tr: "Ka.",
      vi: "Kt.",
      id: "Kr.",
      el: "χαρ.",
      ar: "حرف",
      hi: "अक्षर",
      th: "ตัว",
    } as const;
    for (const [language, unit] of Object.entries(units))
      expect(
        translatorFor(language as InterfaceLanguage).t("amount.characters", { count: 5 }),
      ).toBe(`5 ${unit}`);
    // Percentages: Turkish leads with the sign; Arabic marks keep it beside the digits after
    // Arabic words, as in its catalog.
    expect(translatorFor("en").percentLabel(42)).toBe("42%");
    expect(translatorFor("de").percentLabel(42)).toBe("42%");
    expect(translatorFor("tr").percentLabel(42)).toBe("%42");
    expect(translatorFor("ar").percentLabel(42)).toBe("42‎%‎");
    expect(translatorFor("ar").t("libraryCard.percentRead", { percent: 42 })).toContain(
      translatorFor("ar").percentLabel(42),
    );
    expect(translatorFor("pt-BR").compact(12_345, 1)).toBe("12,3K");
    expect(translatorFor("pt-BR").compact(23_000, 0)).toBe("23K");
    expect(translatorFor("pt-BR").compact(219_000_000, 0)).toBe("219M");
    expect(translatorFor("pt-BR").compact(999, 0)).toBe("999");
    // Language names start capitalized even where the language writes them in lowercase, and
    // take that lowercase back inside a sentence.
    const portuguese = translatorFor("pt-BR");
    expect(portuguese.languageName("ja")).toBe("Japonês");
    expect(
      portuguese.t("popup.noLanguageDictionary", {
        language: portuguese.inSentence(portuguese.languageName("ja")!),
      }),
    ).toBe("Nenhum dicionário de japonês foi importado.");
    expect(translatorFor("vi").inSentence("Tiếng Nhật")).toBe("tiếng Nhật");
    for (const language of ["en", "de", "nl", "tr", "id"] as const) {
      const translator = translatorFor(language);
      const name = translator.languageName("ja")!;
      expect(translator.inSentence(name), language).toBe(name);
    }
  });

  it("joins Japanese and Chinese counts and Latin names without extra spaces", () => {
    for (const language of ["ja", "zh-CN", "zh-TW"] as const) {
      const translator = translatorFor(language);
      const cjk = "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]";
      for (const [key, value] of Object.entries(catalogs[language])) {
        expect(value, `${language} ${key}`).not.toMatch(new RegExp(`${cjk} | ${cjk}`, "u"));
      }
      const books = translator.tp("librarySummary.books", 1);
      const characters = translator.t("amount.characters", {
        count: translator.compact(94_000, 1),
      });
      expect(books).toBe({ ja: "1冊", "zh-CN": "1本书", "zh-TW": "1本書" }[language]);
      expect(characters).toBe(language === "zh-TW" ? "9.4萬字" : "9.4万字");
      expect(translator.t("settings.description")).toContain(
        { ja: "てKomoriを", "zh-CN": "让Komori适合", "zh-TW": "讓Komori適合" }[language],
      );
    }
    // Korean uses word spacing, but count suffixes and grammatical particles stay attached.
    expect(translatorFor("ko").tp("librarySummary.books", 1)).toBe("책 1권");
    expect(translatorFor("ko").t("settings.description")).toContain("Komori를");
  });

  it("formats a values placeholder in the language", () => {
    expect(translatorFor("pt-BR").t("search.tooLong", { count: 1200 })).toBe(
      "Use no máximo 1.200 caracteres.",
    );
    expect(i18n().language).toBe("en");
  });

  it("keeps hints to one clause and drops those their label already says", () => {
    const hints = [
      "autoscroll.hint",
      "librarySettings.cardSizeHint",
      "dictionaryPage.emptyDescription",
      "statistics.dailyHint",
      "ankiSettings.duplicatesHint",
      "reader.escapeAgain",
      "library.removeDescription",
      "library.bulkDescription_other",
    ];
    for (const language of interfaceLanguages) {
      const catalog = catalogs[language] as Record<string, string>;
      for (const key of hints) {
        // One sentence: no sentence break before the closing stop.
        expect(catalog[key].replace(/[.。]$/, ""), `${language} ${key}`).not.toMatch(
          /[.。?？](\s|$)|[.?] /,
        );
      }
      for (const key of [
        "startup.launchAtStartupHint",
        "startup.restoreLastBookHint",
        "startup.rememberWindowSizeHint",
        "fonts.available",
        "series.metadataHint",
      ])
        expect(catalog[key], `${language} ${key}`).toBeUndefined();
    }
  });

  it("never opens a sentence with a language name written in lowercase", () => {
    const keys = [
      "popup.noLanguageDictionary",
      "dictionarySources.movedToLanguage",
      "starter.wiktionaryDescription",
      "starter.wiktionaryIpaDescription",
      "reader.fontChanged",
    ];
    for (const language of interfaceLanguages) {
      const translator = translatorFor(language);
      if (translator.inSentence("Xx") === "Xx") continue;
      const catalog = catalogs[language] as Record<string, string>;
      for (const key of keys) expect(catalog[key], `${language} ${key}`).not.toMatch(/^\{/);
    }
  });

  it("writes titles in title case in every language with capital letters", () => {
    // Page, category, card, section, panel and dialog titles that name something. Row labels,
    // descriptions, messages and questions stay in sentence case.
    const titles = [
      "settings.title",
      "settings.general",
      "settings.storage",
      "settings.shortcuts",
      "settings.popup",
      "settings.dictionary",
      "settings.statistics",
      "settings.anki",
      "settings.discord",
      "settings.devices",
      "settings.groupApplication",
      "settings.groupReading",
      "settings.groupIntegrations",
      "settings.generalTitle",
      "settings.storageTitle",
      "settings.shortcutsTitle",
      "settings.popupTitle",
      "settings.dictionaryTitle",
      "settings.statisticsTitle",
      "settings.ankiTitle",
      "settings.discordTitle",
      "settings.devicesTitle",
      "setup.welcome",
      "shell.library",
      "shell.statistics",
      "shell.settings",
      "shell.dictionary",
      "ankiSettings.connectionTitle",
      "ankiSettings.cardTitle",
      "ankiSettings.fieldContents",
      "ankiSettings.duplicates",
      "ankiSettings.newDeck",
      "appearance.title",
      "backup.title",
      "backup.snapshotsTitle",
      "devices.title",
      "devices.paired",
      "dictionarySources.title",
      "dictionarySources.installed",
      "starter.title",
      "wordAudio.title",
      "discord.title",
      "folders.cardTitle",
      "folders.title",
      "popupSettings.appearanceTitle",
      "popupSources.title",
      "popupSources.select",
      "appearancePanel.typography",
      "appearancePanel.pageFlow",
      "appearancePanel.footer",
      "appearancePanel.textBehavior",
      "appearancePanel.thisBook",
      "appearancePanel.touch",
      "background.title",
      "fonts.managerTitle",
      "popupPreview.title",
      "popupSettings.title",
      "popupSettings.triggers",
      "popupSettings.scanning",
      "reader.title",
      "readerTheme.title",
      "readingStatus.thisSession",
      "readingStatus.thisBook",
      "readingStatus.toFinish",
      "shortcuts.title",
      "shortcuts.shortcut",
      "shortcuts.action",
      "shortcuts.availability",
      "shortcuts.contextLibrary",
      "shortcuts.contextPages",
      "shortcuts.contextReader",
      "shortcuts.contextPopup",
      "shortcuts.contextLibrarySelection",
      "shortcuts.contextDictionarySelection",
      "shortcuts.contextLookup",
      "shortcuts.contextImageViewer",
      "shortcuts.contextControls",
      "startup.title",
      "statisticsCards.languages",
      "statisticsCards.completion",
      "statisticsCards.explorer",
      "statisticsCards.booksRead",
      "statistics.daily",
      "statistics.chart",
      "statistics.activity",
      "statistics.overview",
      "statisticsSettings.title",
      "statisticsSettings.recordedTitle",
      "storage.title",
      "sync.continueFrom",
      "sync.connection",
      "sync.dictionaries",
      "sync.placeAll",
      "sync.placePhone",
      "sync.placePc",
      "sync.show",
      "sidebar.appearance",
      "sidebar.chapters",
      "sidebar.images",
      "sidebar.bookmarks",
      "sidebar.notes",
      "sidebar.search",
      "libraryToolbar.statusFilter",
      "libraryToolbar.groupBooks",
      "libraryToolbar.sortBooks",
      "libraryToolbar.layout",
      "dailyEdit.title",
      "edit.title",
      "series.title",
      "libraryToolbar.visibleOnCards",
      "popupSources.selectDefinitions",
      "popupSources.selectFrequency",
      "popupSources.selectPitch",
      "popupSources.selectPronunciation",
    ];
    // Articles, conjunctions and short prepositions stay lowercase after the first word.
    const small = new Set(
      "a aan ab ad af agli ai al albo alla alle allo am an and ao aos as at atau au auf aus aux av avec bei beim bij bis but by chez cho com con các của da dagli dai dal dalla dalle dallo dan dans dari das de degli dei del della delle dello dem den dengan depuis der des desde di die dla do dos du durch e ed een ein eine einem einen einer eines el eller em en entre et ett for fra from från för für gegen gibi gli hacia hasta het i il ile im in ins into için ja ke la las le les lo los lub med met mit na naar nach nas negli nei nel nella nelle nello những no nor nos o och od oder of og ohne om on op or oraz os ou over pada par para pela pelas pelo pelos per po por pour przy på sans seit sem sin sobre sous su sugli sui sul sulla sulle sullo sur tai the theo til till to tot tra u uit um uma un una und une uno unter untuk van vanaf ve vers veya via vom von voor vs và với w we with y ya yang z za ze zu zum zur à às över über ένα έναν ή ανά από για η και μία με μια ο οι που σε στα στη στην στις στο στον στους τα την της το τον του των без в во для за и из или к между на над о об от по под при про с со у через ở".split(
        " ",
      ),
    );
    for (const language of interfaceLanguages) {
      const catalog = catalogs[language] as Record<string, string>;
      for (const key of titles)
        catalog[key]!.split(/\s+/).forEach((word, index) => {
          // An elided article (d’, l’, dell’) stays lowercase before the word it joins.
          const letters = word
            .replace(/^[^\p{L}{]+/u, "")
            .replace(/^\p{Ll}{1,5}[’'](?=\p{L})/u, "");
          if (letters.startsWith("{") || (index > 0 && small.has(letters.toLowerCase()))) return;
          expect(letters, `${language} ${key}: ${catalog[key]}`).not.toMatch(/^\p{Ll}/u);
        });
    }
  });
  it("never names Yomitan in interface text", () => {
    for (const language of interfaceLanguages)
      for (const [key, text] of Object.entries(catalogs[language]))
        expect(text, `${language} ${key}`).not.toMatch(/yomitan/i);
  });
});

describe("interface language preference", () => {
  it("keeps English by default and rejects anything but a listed language", () => {
    expect(defaultAppearance.interfaceLanguage).toBe("en");
    for (const language of interfaceLanguages)
      expect(normalizeAppearancePreferences({ interfaceLanguage: language })).toEqual({
        interfaceLanguage: language,
      });
    for (const invalid of ["zh-HK", "fr-FR", "xx", "no", "JA", "", null, 1, {}])
      expect(normalizeAppearancePreferences({ interfaceLanguage: invalid })).toEqual({});
  });

  it("restores the saved language before anything renders, without saving", async () => {
    let finish!: (value: Partial<AppearancePreferences>) => void;
    const save = vi.fn(async () => {});
    render(
      <AppearanceProvider
        store={{ load: () => new Promise((resolve) => (finish = resolve)), save }}
      >
        <AppThemeSettings />
      </AppearanceProvider>,
    );
    expect(screen.queryByLabelText(en["appearance.language"])).not.toBeInTheDocument();
    await act(async () => finish({ interfaceLanguage: "ko" }));
    expect(screen.getByLabelText(catalogs.ko["appearance.language"]!)).toHaveValue("ko");
    expect(document.documentElement.lang).toBe("ko");
    expect(i18n().language).toBe("ko");
    expect(save).not.toHaveBeenCalled();
  });

  it("switches the interface at once from Settings and saves the choice", async () => {
    const user = userEvent.setup();
    let saved: Partial<AppearancePreferences> = {};
    const save = vi.fn(async (value: AppearancePreferences) => {
      saved = value;
    });
    render(
      <AppearanceProvider store={{ load: async () => saved, save }}>
        <AppThemeSettings />
      </AppearanceProvider>,
    );
    const select = await screen.findByLabelText("Application language");
    expect(select).toHaveValue("en");
    expect(document.documentElement.lang).toBe("en");
    for (const language of [...interfaceLanguages.slice(1), "en"] as const) {
      await user.selectOptions(
        screen.getByRole("combobox", {
          name: translatorFor(i18n().language).t("appearance.language"),
        }),
        language,
      );
      const label = translatorFor(language).t("appearance.language");
      expect(screen.getByLabelText(label)).toHaveValue(language);
      expect(
        screen.getByRole("heading", { name: translatorFor(language).t("appearance.title") }),
      ).toBeInTheDocument();
      expect(document.documentElement.lang).toBe(language);
      // Arabic mirrors the interface.
      expect(document.documentElement.dir).toBe(language === "ar" ? "rtl" : "ltr");
      await waitFor(() => expect(saved.interfaceLanguage).toBe(language));
    }
  });

  it("changes the Reader's language in place, keeping the open book", async () => {
    const mount = vi.fn(async (...args: Parameters<ReturnType<ReaderRendererFactory>["mount"]>) => {
      args[6]?.({ unit: "characters", current: 25, total: 100, chapter: { current: 3, total: 9 } });
      return "ready" as const;
    });
    const dispose = vi.fn();
    const setPresentation = vi.fn(async () => {});
    const factory: ReaderRendererFactory = () => ({
      mount,
      setPresentation,
      advancePage: vi.fn(async () => {}),
      retreatPage: vi.fn(async () => {}),
      dispose,
    });
    function Switch({ language }: { language: InterfaceLanguage }) {
      const { setInterfaceLanguage } = useAppearance();
      return <button onClick={() => setInterfaceLanguage(language)}>{`to ${language}`}</button>;
    }
    function Status() {
      return <span data-testid="status">{useI18n().t("readerStatus.ready")}</span>;
    }
    render(
      <MemoryRouter>
        <AppearanceProvider store={{ load: async () => ({}), save: vi.fn(async () => {}) }}>
          <Switch language="ja" />
          <Status />
          <ReaderShell rendererFactory={factory} />
        </AppearanceProvider>
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    await screen.findAllByText("Reader ready");
    expect(screen.getByRole("button", { name: "Reader appearance" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "to ja" }));
    expect(
      screen.getByRole("button", { name: catalogs.ja["sidebar.readerAppearance"]! }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("status")).toHaveTextContent(catalogs.ja["readerStatus.ready"]!);
    expect(mount).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
    expect(setPresentation).not.toHaveBeenCalled();
  });
});
