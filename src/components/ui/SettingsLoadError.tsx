import { useI18n } from "../../i18n/i18n";
import { Button } from "./Button";

/**
 * What a Settings card shows when its saved values could not be read: one row of its grouped
 * list, the failure on the left and Try again on the right.
 */
export function SettingsLoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="settings-row settings-load-error">
      <div>
        <strong role="alert">{message}</strong>
      </div>
      <Button tone="secondary" onClick={onRetry}>
        {t("common.tryAgain")}
      </Button>
    </div>
  );
}
