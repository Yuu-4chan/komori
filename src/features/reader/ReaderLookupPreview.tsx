import { useI18n } from "../../i18n/i18n";
import { useNavigate } from "react-router-dom";
import { EyeIcon } from "@phosphor-icons/react";
import { Card } from "../../components/ui/Card";
import { useAppearance } from "../appearance/AppearanceProvider";
import { useDefinitionSources } from "../dictionary/definitionSources";
import type { LookupLanguage } from "../dictionary/lookupLanguage";
import { ReaderLookupPopup } from "./ReaderLookupPopup";

/** The word the popup preview looks up in each lookup language: "to read". */
export const previewQueries: Record<LookupLanguage, string> = {
  ja: "読む",
  en: "read",
  fr: "lire",
  pt: "ler",
  it: "leggere",
  es: "leer",
  ko: "읽다",
  zh: "读",
  de: "lesen",
  ru: "читать",
  nl: "lezen",
  pl: "czytać",
  sv: "läsa",
  nb: "lese",
  da: "læse",
  fi: "lukea",
  el: "διαβάζω",
  tr: "okumak",
  ar: "قرأ",
  hi: "पढ़ना",
  th: "อ่าน",
  vi: "đọc",
  id: "membaca",
};

/**
 * The real lookup popup for the lookup language's word for "read" (読む in Japanese), in the
 * saved popup design and content settings, with the imported dictionaries, even while Reader
 * lookup is disabled. With no dictionary to define it, it offers to get one, as the Reader's
 * popup does.
 */
export function ReaderLookupPreview() {
  const appearance = useAppearance();
  const navigate = useNavigate();
  const definitionSources = useDefinitionSources(true, appearance.lookupLanguage);
  const { t } = useI18n();
  const previewQuery = previewQueries[appearance.lookupLanguage];
  return (
    <Card className="settings-card settings-card--wide">
      <div className="settings-card__heading">
        <span className="settings-card__icon">
          <EyeIcon aria-hidden="true" weight="duotone" />
        </span>
        <div>
          <h2>{t("popupPreview.title")}</h2>
          <p>{t("popupPreview.description", { query: previewQuery })}</p>
        </div>
      </div>
      <ReaderLookupPopup
        preview
        query={previewQuery}
        definitionSources={definitionSources}
        placement={{
          left: 0,
          top: 0,
          width: appearance.readerPopupWidth,
          height: appearance.readerPopupHeight,
        }}
        onSearchTerm={(term) => navigate(`/dictionary?q=${encodeURIComponent(term)}`)}
      />
    </Card>
  );
}
