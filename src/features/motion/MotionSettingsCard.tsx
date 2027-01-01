import { FilmStripIcon } from "@phosphor-icons/react";

import { Card } from "../../components/ui/Card";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Stepper } from "../../components/ui/Stepper";
import { ToggleSetting } from "../../components/ui/ToggleSetting";
import {
  motionDuration,
  motionSupported,
  updateMotionSettings,
  useMotionSettings,
} from "./motionSettings";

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
            <div className="settings-row motion-row">
              <div aria-hidden="true">
                <strong>Page turns</strong>
              </div>
              <SegmentedControl
                label="Page turns"
                value={settings.turns}
                options={[
                  { value: "slide", label: "Slide" },
                  { value: "fade", label: "Fade" },
                  { value: "none", label: "Off" },
                ]}
                onChange={(turns) => updateMotionSettings({ turns })}
              />
            </div>
            <ToggleSetting
              label="Smooth scrolling"
              checked={settings.scrolling}
              onChange={(scrolling) => updateMotionSettings({ scrolling })}
            />
            <ToggleSetting
              label="Opening and closing books"
              checked={settings.books}
              onChange={(books) => updateMotionSettings({ books })}
            />
            <ToggleSetting
              label="Changing pages"
              checked={settings.pages}
              onChange={(pages) => updateMotionSettings({ pages })}
            />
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
