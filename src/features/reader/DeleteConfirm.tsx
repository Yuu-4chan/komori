import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { useI18n } from "../../i18n/i18n";

/** Asks before the reader's own note, highlight, bookmark or Reader theme is deleted. */
export function DeleteConfirm({
  title,
  busy = false,
  error,
  onCancel,
  onConfirm,
}: {
  title: string;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <ConfirmDialog
      open
      title={title}
      confirmLabel={t("common.delete")}
      busy={busy}
      error={error}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
