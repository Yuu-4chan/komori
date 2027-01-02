import { FilmStripIcon } from "@phosphor-icons/react";
import { useSyncExternalStore } from "react";

import { Card } from "../../components/ui/Card";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Stepper } from "../../components/ui/Stepper";
import { ToggleSetting } from "../../components/ui/ToggleSetting";
import { useI18n, type MessageKey } from "../../i18n/i18n";
import { useAppearance } from "../appearance/AppearanceProvider";
import {
  motionDuration,
  onReducedMotion,
  reducedMotion,
  type BookStyle,
  type MotionSwitch,
  type TurnStyle,
} from "./motionSettings";

const turnStyles: readonly (readonly [TurnStyle, MessageKey])[] = [
  ["slide", "motion.slide"],
  ["fade", "motion.fade"],
  ["none", "common.off"],
];

const bookStyles: readonly (readonly [BookStyle, MessageKey])[] = [
  ["page", "motion.page"],
  ["cover", "motion.cover"],
  ["fade", "motion.fade"],
  ["none", "common.off"],
];

const switches: readonly MotionSwitch[] = [
  "drag",
  "scrolling",
  "pages",
  "popup",
  "cards",
  "covers",
  "statistics",
  "themes",
];

interface ChoiceProps<Value extends string> {
  label: string;
  value: Value;
  options: readonly (readonly [Value, MessageKey])[];
  onChange: (value: Value) => void;
}

function Choice<Value extends string>({ label, value, options, onChange }: ChoiceProps<Value>) {
  const { t } = useI18n();
  return (
    <div className="settings-row motion-row">
      <div aria-hidden="true">
        <strong>{label}</strong>
      </div>
      <SegmentedControl
        label={label}
        value={value}
        options={options.map(([option, name]) => ({ value: option, label: t(name) }))}
        onChange={onChange}
      />
    </div>
  );
}

/** Settings > General's Animations card. Its choices show while animations are on. */
export function MotionSettingsCard() {
  const { animations, setAnimations } = useAppearance();
  const { t } = useI18n();
  const reduced = useSyncExternalStore(onReducedMotion, reducedMotion);
  const enabled = animations.enabled ?? !reduced;
  return (
    <Card className="settings-card settings-card--wide motion-card">
      <div className="settings-card__heading">
        <span className="settings-card__icon">
          <FilmStripIcon aria-hidden="true" weight="duotone" />
        </span>
        <div>
          <h2>{t("motion.title")}</h2>
        </div>
      </div>
      <div className="settings-list">
        <ToggleSetting
          label={t("motion.enable")}
          checked={enabled}
          onChange={(on) => setAnimations({ enabled: on })}
        />
        {enabled ? (
          <>
            <Choice
              label={t("motion.turns")}
              value={animations.turns}
              options={turnStyles}
              onChange={(turns) => setAnimations({ turns })}
            />
            <Choice
              label={t("motion.books")}
              value={animations.books}
              options={bookStyles}
              onChange={(books) => setAnimations({ books })}
            />
            {switches.map((key) => (
              <ToggleSetting
                key={key}
                label={t(`motion.${key}`)}
                checked={animations[key]}
                onChange={(on) => setAnimations({ [key]: on })}
              />
            ))}
            <div className="settings-field">
              <Stepper
                label={t("motion.duration")}
                value={animations.duration}
                {...motionDuration}
                unit={t("unit.ms")}
                onChange={(duration) => setAnimations({ duration })}
              />
            </div>
          </>
        ) : null}
      </div>
    </Card>
  );
}
