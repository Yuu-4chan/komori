import type { ComponentType } from "react";
import type { IconProps } from "@phosphor-icons/react";

import { Card } from "../../components/ui/Card";
import { useI18n, type MessageKey } from "../../i18n/i18n";
import type { SettingsMatch, SettingsSectionId } from "./settingsSearch";

/** What a search on the Settings page found; choosing one opens it where it lives. */
export function SettingsSearchResults({
  matches,
  onChoose,
  sections,
}: {
  matches: readonly SettingsMatch[];
  onChoose: (match: SettingsMatch) => void;
  sections: readonly {
    id: SettingsSectionId;
    label: MessageKey;
    icon: ComponentType<IconProps>;
  }[];
}) {
  const { t } = useI18n();
  return (
    <Card className="settings-card settings-card--wide">
      {matches.length === 0 ? (
        <p className="settings-rows__empty" role="status">
          {t("search.none")}
        </p>
      ) : (
        <ul className="settings-results" aria-label={t("settings.search")}>
          {matches.map((match) => {
            const section = sections.find(({ id }) => id === match.section)!;
            const Icon = section.icon;
            return (
              <li key={`${match.section} ${match.setting}`}>
                <button type="button" onClick={() => onChoose(match)}>
                  <span className="settings-navigation__icon" aria-hidden="true">
                    <Icon size={18} weight="fill" />
                  </span>
                  <strong>{t(match.setting ?? section.label)}</strong>
                  {match.setting ? <span>{t(section.label)}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
