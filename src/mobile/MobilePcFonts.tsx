import { CheckIcon, CircleNotchIcon, DownloadSimpleIcon } from "@phosphor-icons/react";
import { useState } from "react";

import { useAppearance } from "../features/appearance/AppearanceProvider";
import { languageName } from "../features/library/libraryView";
import {
  fontChoiceKey,
  type ReaderFontChoice,
  type ReaderFontRole,
} from "../features/reader/fontChoices";
import { refreshReaderFonts } from "../features/reader/readerFonts";
import { formatSize } from "../features/storage/formatSize";
import { useI18n, type MessageKey } from "../i18n/i18n";
import { copyPcFont, pcErrorKey, type PcFont } from "./pcLinkApi";

/**
 * Settings > Sync's Fonts on the PC: each Reader font the PC reads with that Komori owns (a
 * Google download or an added font), where the PC uses it, and On this phone once the phone has
 * it and uses it there too; Copy brings its files over and uses it in the same places.
 */
export function MobilePcFonts({
  connected,
  fonts,
  onProblem,
  pcName,
}: {
  connected: boolean;
  fonts: PcFont[];
  onProblem: (problem: MessageKey | null) => void;
  pcName: string;
}) {
  const { t } = useI18n();
  const appearance = useAppearance();
  const [copied, setCopied] = useState<string[]>([]);
  const [copying, setCopying] = useState<string | null>(null);

  const usedHere = (role: ReaderFontRole): ReaderFontChoice | undefined =>
    role === "asian"
      ? appearance.readerAsianFont
      : role === "western"
        ? appearance.readerWesternFont
        : role === "popup"
          ? appearance.readerPopupFont
          : appearance.readerAsianFontByLanguage[role];
  const roleName = (role: ReaderFontRole) =>
    role === "asian"
      ? t("fonts.asian")
      : role === "western"
        ? t("fonts.western")
        : role === "popup"
          ? t("settings.popup")
          : languageName(role);

  async function copy(font: PcFont) {
    const key = fontChoiceKey(font.choice);
    setCopying(key);
    onProblem(null);
    try {
      if (!font.onPhone) await copyPcFont(font.choice);
      await refreshReaderFonts();
      appearance.setReaderFontRoles(font.roles, font.choice);
      setCopied((current) => [...current, key]);
    } catch (error) {
      onProblem(pcErrorKey(error));
    } finally {
      setCopying(null);
    }
  }

  if (!fonts.length) return null;
  return (
    <section className="mobile-sync__section" aria-labelledby="mobile-sync-fonts">
      <h2 className="mobile-section-heading" id="mobile-sync-fonts">
        {t("sync.fonts", { name: pcName })}
      </h2>
      <ul className="mobile-group mobile-sync__dictionaries">
        {fonts.map((font) => {
          const key = fontChoiceKey(font.choice);
          const size = font.files.reduce((total, file) => total + file.size, 0);
          const here =
            (font.onPhone || copied.includes(key)) &&
            font.roles.every((role) => {
              const used = usedHere(role);
              return !!used && fontChoiceKey(used) === key;
            });
          return (
            <li className="mobile-sync__dictionary" key={key}>
              <span className="mobile-row__text">
                <span className="mobile-row__label">{font.family}</span>
                <span className="mobile-row__detail">
                  {`${font.roles.map(roleName).join(", ")} · ${formatSize(size)}`}
                </span>
              </span>
              {here ? (
                <span className="mobile-sync__saved">
                  <CheckIcon aria-hidden="true" weight="bold" />
                  {t("sync.onPhone")}
                </span>
              ) : (
                <button
                  aria-busy={copying === key}
                  className="mobile-sync__copy"
                  disabled={!connected || copying !== null}
                  onClick={() => void copy(font)}
                  type="button"
                >
                  {copying === key ? (
                    <CircleNotchIcon
                      aria-hidden="true"
                      className="mobile-sync__spinner"
                      weight="bold"
                    />
                  ) : (
                    <DownloadSimpleIcon aria-hidden="true" weight="bold" />
                  )}
                  {t("sync.copy")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
