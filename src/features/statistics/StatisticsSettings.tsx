import { ChartBarIcon, TrashIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";

import { Card } from "../../components/ui/Card";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Select } from "../../components/ui/Select";
import { Stepper } from "../../components/ui/Stepper";
import { ToggleSetting } from "../../components/ui/ToggleSetting";
import { useAppearance } from "../appearance/AppearanceProvider";
import { deleteReadingSessions, getStatisticsCounts, type StatisticsCounts } from "./statisticsApi";
import { statisticsCache } from "./statisticsCache";
import {
  sessionStartModes,
  statisticsIdleMinutes,
  statisticsJumpLimit,
} from "./statisticsPreferences";
import { useI18n, type MessageKey } from "../../i18n/i18n";
import { RemoveButton } from "../../components/ui/RemoveButton";
import { SettingsLoadError } from "../../components/ui/SettingsLoadError";

const startHints = {
  auto: "statisticsSettings.startAutoHint",
  "first-read": "statisticsSettings.startFirstReadHint",
  manual: "statisticsSettings.startManualHint",
} as const;

/**
 * Settings > Statistics: whether and how the Reader records reading sessions, and deleting
 * what was recorded (left out with `recorded` false, as on the phone). Every choice saves at
 * once with the appearance record; deletions are confirmed and done by native code.
 */
export function StatisticsSettings({ recorded = true }: { recorded?: boolean } = {}) {
  const {
    statisticsEnabled,
    statisticsSessionStart,
    statisticsJumpLimit: jumpLimit,
    statisticsIdleMinutes: idleMinutes,
    setStatistics,
  } = useAppearance();
  const [counts, setCounts] = useState<StatisticsCounts | null>(null);
  const [confirming, setConfirming] = useState<"orphans" | "all" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { t, tp, number } = useI18n();
  const [dialogError, setDialogError] = useState<MessageKey | null>(null);
  const [deleted, setDeleted] = useState<number | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);

  const readCounts = useCallback(async () => {
    if (!recorded) return;
    try {
      setCounts(await getStatisticsCounts());
      setError(null);
    } catch {
      setError("statisticsSettings.readFailed");
    }
  }, [recorded]);
  useEffect(() => {
    void readCounts();
  }, [readCounts]);

  async function confirmDelete() {
    if (!confirming) return;
    setDeleting(true);
    setDialogError(null);
    try {
      const deleted = await deleteReadingSessions(confirming === "orphans");
      statisticsCache.forget();
      setDeleted(deleted);
      setConfirming(null);
      await readCounts();
    } catch {
      setDialogError("statisticsSettings.deleteFailed");
    } finally {
      setDeleting(false);
    }
  }

  const orphans = counts?.orphanSessions ?? 0;
  return (
    <>
      <Card className="settings-card settings-card--wide">
        <div className="settings-card__heading">
          <span className="settings-card__icon">
            <ChartBarIcon aria-hidden="true" weight="duotone" />
          </span>
          <div>
            <h2>{t("statisticsSettings.title")}</h2>
            <p>{t("statisticsSettings.description")}</p>
          </div>
        </div>
        <div className="settings-list">
          <ToggleSetting
            label={t("statisticsSettings.record")}
            description={t("statisticsSettings.recordHint")}
            checked={statisticsEnabled}
            onChange={(enabled) => setStatistics({ statisticsEnabled: enabled })}
          />
          <div className="settings-field">
            <Select
              label={t("statisticsSettings.sessionStart")}
              value={statisticsSessionStart}
              options={sessionStartModes.map((mode) => ({ ...mode, label: t(mode.label) }))}
              onChange={(mode) => setStatistics({ statisticsSessionStart: mode })}
            />
            <p className="settings-field__hint">{t(startHints[statisticsSessionStart])}</p>
          </div>
          <div className="settings-field">
            <Stepper
              label={t("statisticsSettings.jumpLimit")}
              value={jumpLimit}
              {...statisticsJumpLimit}
              format={(value) => number(value)}
              onChange={(value) => setStatistics({ statisticsJumpLimit: value })}
            />
            <p className="settings-field__hint">{t("statisticsSettings.jumpLimitHint")}</p>
          </div>
          <div className="settings-field">
            <Stepper
              label={t("statisticsSettings.idleLimit")}
              value={idleMinutes}
              {...statisticsIdleMinutes}
              format={(value) => number(value)}
              unit={t("unit.minutes")}
              onChange={(value) => setStatistics({ statisticsIdleMinutes: value })}
            />
            <p className="settings-field__hint">{t("statisticsSettings.idleLimitHint")}</p>
          </div>
        </div>
      </Card>

      {recorded ? (
        <>
          <Card className="settings-card settings-card--wide">
            <div className="settings-card__heading">
              <span className="settings-card__icon">
                <TrashIcon aria-hidden="true" weight="duotone" />
              </span>
              <div>
                <h2>{t("statisticsSettings.recordedTitle")}</h2>
                <p>
                  {counts
                    ? tp("statisticsSettings.holds", counts.sessions)
                    : t("statisticsSettings.keeps")}{" "}
                  {t("statisticsSettings.neverDeleted")}
                </p>
              </div>
            </div>
            {deleted !== null ? (
              <div className="library-notice" role="status">
                <span>{tp("statisticsSettings.deleted", deleted)}</span>
              </div>
            ) : null}
            <div className="settings-list">
              {/* The counts could not be read: one row with Try again, as every card fails. */}
              {error ? (
                <SettingsLoadError message={t(error)} onRetry={() => void readCounts()} />
              ) : (
                <>
                  <div className="settings-row">
                    <div>
                      <strong>{t("statisticsSettings.deleteOrphans")}</strong>
                      <span>
                        {orphans > 0
                          ? tp("statisticsSettings.orphans", counts?.orphanBooks ?? 0, {
                              sessions: tp("statisticsSettings.sessions", orphans),
                            })
                          : t("statisticsSettings.noOrphans")}
                      </span>
                    </div>
                    <RemoveButton
                      disabled={orphans === 0}
                      onClick={() => {
                        setDialogError(null);
                        setConfirming("orphans");
                      }}
                    >
                      {t("common.delete")}
                    </RemoveButton>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>{t("statisticsSettings.deleteAll")}</strong>
                      <span>{t("statisticsSettings.deleteAllHint")}</span>
                    </div>
                    <RemoveButton
                      disabled={!counts?.sessions}
                      onClick={() => {
                        setDialogError(null);
                        setConfirming("all");
                      }}
                    >
                      {t("statisticsSettings.deleteAllButton")}
                    </RemoveButton>
                  </div>
                </>
              )}
            </div>
          </Card>

          <ConfirmDialog
            busy={deleting}
            busyLabel={t("statisticsSettings.deleting")}
            confirmLabel={
              confirming === "all" ? t("statisticsSettings.deleteAllConfirm") : t("common.delete")
            }
            description={
              confirming === "all"
                ? tp("statisticsSettings.deleteAllDescription", counts?.sessions ?? 0)
                : tp("statisticsSettings.deleteOrphansDescription", orphans)
            }
            error={dialogError && t(dialogError)}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void confirmDelete()}
            open={confirming !== null}
            title={
              confirming === "all"
                ? t("statisticsSettings.deleteAllTitle")
                : t("statisticsSettings.deleteOrphansTitle")
            }
          />
        </>
      ) : null}
    </>
  );
}
