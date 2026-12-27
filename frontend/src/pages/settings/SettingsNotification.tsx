import { AlertCircle, CheckCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Notification } from "./useSettingsData";

type SettingsNotificationProps = {
  notification: Notification;
  inline?: boolean;
  onDismiss?: () => void;
};

export function SettingsNotification({ notification, inline = false, onDismiss }: SettingsNotificationProps) {
  const { t } = useTranslation("common");
  return (
    <div
      role={notification.type === "error" ? "alert" : "status"}
      aria-atomic="true"
      className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${inline
        ? "mx-6 mb-3 max-h-[25vh] shrink-0 overflow-y-auto"
        : "mx-4 mb-3 shrink-0 max-h-[18vh] overflow-y-auto"} ${
        notification.type === "error"
          ? "bg-red-500/10 text-red-400 border border-red-500/20"
          : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
      }`}
    >
      {notification.type === "success" ? <CheckCircle size={18} className="shrink-0" /> : <AlertCircle size={18} className="shrink-0" />}
      <span className="min-w-0 flex-1 break-words font-medium [overflow-wrap:anywhere]">{notification.message}</span>
      {onDismiss && <button type="button" aria-label={t("close")} onClick={onDismiss} className="shrink-0 rounded opacity-70 hover:opacity-100"><X size={16} /></button>}
    </div>
  );
}
