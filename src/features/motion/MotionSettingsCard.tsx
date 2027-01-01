import { FilmStripIcon } from "@phosphor-icons/react";

import { Card } from "../../components/ui/Card";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Stepper } from "../../components/ui/Stepper";
import { ToggleSetting } from "../../components/ui/ToggleSetting";
import {
  motionDuration,
  motionSupported,
  type MotionSwitch,
  updateMotionSettings,
  useMotionSettings,
} from "./motionSettings";

const rows: readonly (readonly [MotionSwitch, string])[] = [
  ["drag", "Dragging pages"],
  ["scrolling", "Smooth scrolling"],
  ["pages", "Changing pages"],
  ["popup", "Lookup popup"],
  ["cards", "Sorting and filtering books"],
  ["covers", "Loading covers"],
  ["statistics", "Statistics"],
  ["themes", "Changing themes"],
];

interface ChoiceProps<Value extends string> {
  label: string;
  value: Value;
  options: Record<Value, string>;
  onChange: (value: Value) => void;
}

function Choice<Value extends string>({ label, value, options, onChange }: ChoiceProps<Value>) {
  return (
    <div className="settings-row motion-row">
      <div aria-hidden="true">
        <strong>{label}</strong>
      </div>
      <SegmentedControl
        label={label}
        value={value}
        options={(Object.keys(options) as Value[]).map((key) => ({
          value: key,
          label: options[key],
        }))}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * Settings > General's Animations card. Its text is in English only, and the settings search does
 * not list it, while the animations are an experiment.
 */
export function MotionSettingsCard() {
  const settings = useMotionSettings();
  if (!motionSupported) return null;
  return (
    <Card className="settings-card settings-card--wide motion-card">
      <div className="settings-card__heading">
        <span className="settings-card__icon">
          <FilmStripIcon aria-hidden="true" weight="duotone" />
        </span>
        <div>
          <h2>Animations</h2>
        </div>
      </div>
      <div className="settings-list">
        <ToggleSetting
          label="Animations"
          checked={settings.enabled}
          onChange={(enabled) => updateMotionSettings({ enabled })}
        />
        {settings.enabled ? (
          <>
            <Choice
              label="Page turns"
              value={settings.turns}
              options={{ slide: "Slide", fade: "Fade", none: "Off" }}
              onChange={(turns) => updateMotionSettings({ turns })}
            />
            <Choice
              label="Opening and closing books"
              value={settings.books}
              options={{ page: "Page", cover: "Cover", fade: "Fade", none: "Off" }}
              onChange={(books) => updateMotionSettings({ books })}
            />
            {rows.map(([key, label]) => (
              <ToggleSetting
                key={key}
                label={label}
                checked={settings[key]}
                onChange={(on) => updateMotionSettings({ [key]: on })}
              />
            ))}
            <div className="settings-field">
              <Stepper
                label="Duration"
                value={settings.duration}
                {...motionDuration}
                unit="ms"
                onChange={(duration) => updateMotionSettings({ duration })}
              />
            </div>
          </>
        ) : null}
      </div>
    </Card>
  );
}
