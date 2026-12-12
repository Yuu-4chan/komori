import { DeviceMobileIcon, DevicesIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ToggleSetting } from "../../components/ui/ToggleSetting";
import { useI18n } from "../../i18n/i18n";
import { timeAgo } from "../library/libraryView";
import {
  getDevices,
  groupedCode,
  newPairingCode,
  onDevicesChanged,
  removeDevice,
  setDevicesAllowed,
  setDevicesPort,
  type DevicesView,
} from "./devicesApi";
import { TextField } from "../../components/ui/TextField";
import { RemoveButton } from "../../components/ui/RemoveButton";
import { SettingsLoadError } from "../../components/ui/SettingsLoadError";

const validPort = (port: number) => Number.isInteger(port) && port >= 1024 && port <= 65535;

/**
 * Settings > Devices: whether phones may connect, where they find this PC, the code they pair
 * with, and the phones paired. Each change waits for native confirmation.
 */
export function DevicesSettings() {
  const { t } = useI18n();
  const [view, setView] = useState<DevicesView | null>(null);
  const [port, setPort] = useState("");
  // The phone whose removal waits for confirmation.
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"read" | "save" | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const load = () =>
      void getDevices().then(
        (loaded) => {
          if (!active) return;
          setView(loaded);
          setError(null);
        },
        () => {
          if (active) setError("read");
        },
      );
    load();
    const stop = onDevicesChanged(load);
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten());
    };
  }, [attempt]);

  const savedPort = view?.port;
  useEffect(() => {
    if (savedPort !== undefined) setPort(String(savedPort));
  }, [savedPort]);

  /** Runs a change and shows native's answer; whether it was saved. */
  async function change(action: () => Promise<DevicesView>) {
    setBusy(true);
    setError(null);
    try {
      setView(await action());
      return true;
    } catch {
      setError("save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /**
   * Saves a typed port. Enter on the same port tries it again while phones are allowed and
   * nothing listens (it was in use); a port that is refused or not saved shows the saved one.
   */
  function commitPort(retry: boolean) {
    if (!view) return;
    const value = Number(port);
    const stopped = view.allowed && view.status !== "listening";
    if (value === view.port && !(retry && stopped)) return;
    const saved = String(view.port);
    if (!validPort(value)) {
      setPort(saved);
      return;
    }
    void change(() => setDevicesPort(value)).then((ok) => {
      if (!ok) setPort(saved);
    });
  }

  const listening = view?.status === "listening";
  const problem = view?.status === "portInUse" || view?.status === "failed" ? view.status : null;
  return (
    <Card className="settings-card settings-card--wide" aria-busy={(!view && !error) || busy}>
      <div className="settings-card__heading">
        <span className="settings-card__icon">
          <DevicesIcon aria-hidden="true" weight="duotone" />
        </span>
        <div>
          <h2>{t("devices.title")}</h2>
          <p>{t("devices.description")}</p>
        </div>
      </div>
      {error === "save" && (
        <p className="library-notice library-notice--error" role="alert">
          {t("devices.saveError")}
        </p>
      )}
      {!view && error === "read" ? (
        <div className="settings-list">
          <SettingsLoadError
            message={t("devices.readError")}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        </div>
      ) : (
        <>
          <div className="settings-list">
            <ToggleSetting
              label={t("devices.allow")}
              checked={view?.allowed ?? false}
              disabled={!view || busy}
              onChange={(allowed) => void change(() => setDevicesAllowed(allowed))}
            />
            <div className="settings-row">
              <div>
                <strong>{t("devices.address")}</strong>
              </div>
              <span className="devices-value">{view?.address ?? t("devices.noNetwork")}</span>
            </div>
            <div className="settings-field">
              <TextField
                label={t("devices.port")}
                type="number"
                min={1024}
                max={65535}
                value={port}
                disabled={!view || busy}
                onChange={setPort}
                onBlur={() => commitPort(false)}
                onEnter={() => commitPort(true)}
              />
              {problem && (
                <p className="settings-field__hint devices-problem" role="status">
                  {t(problem === "portInUse" ? "devices.portInUse" : "devices.failed", {
                    port: String(view?.port ?? ""),
                  })}
                </p>
              )}
            </div>
            <div className="settings-row">
              <div>
                <strong>{t("devices.code")}</strong>
                {listening && view?.pairingLocked && (
                  <span role="status">{t("devices.pairingLocked")}</span>
                )}
              </div>
              <span className="devices-code">
                <span className="devices-value devices-value--code" aria-live="polite">
                  {listening && view?.code ? groupedCode(view.code) : "––– –––"}
                </span>
                <Button
                  tone="secondary"
                  disabled={!listening || busy}
                  onClick={() => void change(newPairingCode)}
                >
                  {t("devices.newCode")}
                </Button>
              </span>
            </div>
          </div>
          <h3 className="devices-heading">{t("devices.paired")}</h3>
          <div className="settings-list">
            {view && view.devices.length === 0 && (
              <p className="settings-rows__empty">{t("devices.none")}</p>
            )}
            {view?.devices.map((device) => {
              const seen = timeAgo(device.lastSeenAt);
              const synced = timeAgo(device.lastSyncedAt);
              return (
                <div className="settings-row devices-device" key={device.id}>
                  <div>
                    <strong>
                      <DeviceMobileIcon aria-hidden="true" className="devices-device__icon" />
                      {device.name}
                    </strong>
                    {synced ? (
                      <span>{t("devices.lastSynced", { time: synced })}</span>
                    ) : (
                      seen && <span>{t("devices.lastConnected", { time: seen })}</span>
                    )}
                  </div>
                  <RemoveButton
                    disabled={busy}
                    onClick={() => setRemoving({ id: device.id, name: device.name })}
                  >
                    {t("devices.remove")}
                  </RemoveButton>
                </div>
              );
            })}
          </div>
        </>
      )}
      <ConfirmDialog
        busy={busy}
        confirmLabel={t("devices.remove")}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          const { id } = removing;
          void change(() => removeDevice(id)).then(() => setRemoving(null));
        }}
        open={removing !== null}
        title={t("sync.unpairTitle", { name: removing?.name ?? "" })}
      />
    </Card>
  );
}
