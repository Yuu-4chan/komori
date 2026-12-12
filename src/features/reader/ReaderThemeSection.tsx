import { useI18n, type MessageKey } from "../../i18n/i18n";
import { TrashIcon } from "@phosphor-icons/react";
import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import { DeleteConfirm } from "./DeleteConfirm";

import { Button } from "../../components/ui/Button";
import { ColorField } from "../../components/ui/ColorField";
import { ContextMenu } from "../../components/ui/ContextMenu";
import { TextField } from "../../components/ui/TextField";
import {
  isThemeName,
  defaultReaderTheme,
  readerCustomThemeLimit,
  presetThemeLabel,
  readerPresetThemes,
  readerThemeNameMaxLength,
  type ReaderCustomTheme,
  type ReaderThemeColors,
} from "./readerThemes";

type ReaderCustomThemeChange = Partial<ReaderThemeColors & { name: string }>;

export interface ReaderThemeSectionProps {
  /** The chosen theme's ID: a preset's or a custom theme's. */
  theme: string;
  customThemes: readonly ReaderCustomTheme[];
  onThemeChange: (theme: string) => void;
  /** Creates a custom theme from the shown theme's colors and chooses it. */
  onCreateCustomTheme: () => void;
  onCustomThemeChange: (id: string, change: ReaderCustomThemeChange) => void;
  onDeleteCustomTheme: (id: string) => void;
}

const colorFields: { key: keyof ReaderThemeColors; label: MessageKey }[] = [
  { key: "background", label: "appearance.background" },
  { key: "text", label: "appearance.text" },
  { key: "highlight", label: "readerTheme.highlight" },
  { key: "selection", label: "readerTheme.selection" },
  { key: "footerText", label: "readerTheme.footerText" },
];

/**
 * A custom theme's name and colors; with `onDelete`, also a button deleting it, for the
 * phone, which has no context menu.
 */
export function ReaderCustomThemeEditor({
  theme,
  onChange,
  onDelete,
}: {
  theme: ReaderCustomTheme;
  onChange: (change: ReaderCustomThemeChange) => void;
  onDelete?: () => void;
}) {
  const { t } = useI18n();
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="reader-custom-theme">
      <div className="reader-custom-theme-grid">
        <TextField
          label={t("readerTheme.name")}
          value={theme.name}
          maxLength={readerThemeNameMaxLength}
          accepts={isThemeName}
          onChange={(name) => onChange({ name })}
        />
        {colorFields.map(({ key, label }) => (
          <ColorField
            key={key}
            label={t(label)}
            value={theme[key]}
            onChange={(color) => onChange({ [key]: color })}
          />
        ))}
      </div>
      {onDelete && (
        <Button
          className="reader-custom-theme__delete"
          icon={<TrashIcon aria-hidden="true" />}
          onClick={() => setDeleting(true)}
          tone="danger"
        >
          {t("readerTheme.delete")}
        </Button>
      )}
      {onDelete && deleting && (
        <DeleteConfirm
          title={t("readerTheme.deleteTitle")}
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setDeleting(false);
            onDelete();
          }}
        />
      )}
    </div>
  );
}

/**
 * The Theme section: its preset swatches, a swatch for each saved custom theme,
 * and the Custom swatch, which creates a new theme. The chosen custom theme is edited and
 * renamed below them; a custom swatch's context menu deletes its theme.
 */
export function ReaderThemeSection({
  theme,
  customThemes,
  onThemeChange,
  onCreateCustomTheme,
  onCustomThemeChange,
  onDeleteCustomTheme,
}: ReaderThemeSectionProps) {
  const custom = customThemes.find((candidate) => candidate.id === theme);
  // A chosen theme that no longer exists shows the default, as the Reader does.
  const chosen =
    custom || readerPresetThemes.some((preset) => preset.id === theme) ? theme : defaultReaderTheme;
  const full = customThemes.length >= readerCustomThemeLimit;
  const defaultThemeRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ theme: ReaderCustomTheme; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [deleting, setDeleting] = useState<ReaderCustomTheme | null>(null);
  const { t } = useI18n();
  // Shift+F10 or the context-menu key opens a custom swatch's menu under it.
  const swatchKeyDown = (event: KeyboardEvent<HTMLButtonElement>, option: ReaderCustomTheme) => {
    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    // Under the swatch, from its start: its right edge in the mirrored interface.
    const start = document.documentElement.dir === "rtl" ? bounds.right : bounds.left;
    setMenu({ theme: option, x: start, y: bounds.bottom + 4 });
  };
  return (
    <section className="reader-appearance-card" aria-labelledby="reader-appearance-theme">
      <h3 className="reader-appearance-card__title" id="reader-appearance-theme">
        {t("readerTheme.title")}
      </h3>
      <div className="reader-theme-grid">
        {[...readerPresetThemes, ...customThemes].map((option) => {
          const name = "label" in option ? presetThemeLabel(option) : option.name;
          return (
            <button
              title={name}
              key={option.id}
              ref={option.id === defaultReaderTheme ? defaultThemeRef : undefined}
              type="button"
              className={
                option.id === chosen
                  ? "reader-theme-swatch reader-theme-swatch--active"
                  : "reader-theme-swatch"
              }
              aria-pressed={option.id === chosen}
              aria-keyshortcuts={"label" in option ? undefined : "Shift+F10"}
              onClick={() => onThemeChange(option.id)}
              onContextMenu={(event) => {
                if ("label" in option) return;
                event.preventDefault();
                setMenu({ theme: option, x: event.clientX, y: event.clientY });
              }}
              onKeyDown={"label" in option ? undefined : (event) => swatchKeyDown(event, option)}
            >
              <span
                className="reader-theme-swatch__preview"
                style={{ background: option.background, color: option.text }}
                aria-hidden="true"
              >
                あ
              </span>
              <small>{name}</small>
            </button>
          );
        })}
        <button
          type="button"
          className="reader-theme-swatch reader-theme-swatch--new"
          disabled={full}
          title={
            full ? t("readerTheme.limit", { count: readerCustomThemeLimit }) : t("readerTheme.new")
          }
          onClick={onCreateCustomTheme}
        >
          <span className="reader-theme-swatch__preview" aria-hidden="true">
            あ
          </span>
          <small>
            {t("appearance.custom")}
            <span className="visually-hidden">{t("readerTheme.newSuffix")}</span>
          </small>
        </button>
      </div>
      {custom && (
        <ReaderCustomThemeEditor
          key={custom.id}
          theme={custom}
          onChange={(change) => onCustomThemeChange(custom.id, change)}
        />
      )}
      <ContextMenu
        items={
          menu
            ? [
                {
                  label: t("readerTheme.delete"),
                  icon: <TrashIcon aria-hidden="true" />,
                  tone: "danger",
                  onSelect: () => setDeleting(menu.theme),
                },
              ]
            : []
        }
        label={t("readerTheme.actions", { name: menu?.theme.name ?? "" })}
        onClose={closeMenu}
        position={menu && { x: menu.x, y: menu.y }}
      />
      {deleting && (
        <DeleteConfirm
          title={t("readerTheme.deleteTitle")}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            setDeleting(null);
            onDeleteCustomTheme(deleting.id);
            // Focus follows the Reader's default theme once the dialog has handed it back.
            requestAnimationFrame(() => defaultThemeRef.current?.focus());
          }}
        />
      )}
    </section>
  );
}
