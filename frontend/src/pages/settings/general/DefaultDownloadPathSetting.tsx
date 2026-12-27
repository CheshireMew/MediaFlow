import { HardDrive } from "lucide-react";
import type { SettingsController, SettingsT } from "../settingsTypes";
import { SettingCard } from "./SettingCard";

type DefaultDownloadPathSettingProps = {
  controller: SettingsController;
  t: SettingsT;
};

export function DefaultDownloadPathSetting({ controller, t }: DefaultDownloadPathSettingProps) {
  const { settings } = controller;

  return (
    <SettingCard
      icon={<HardDrive size={18} className="text-indigo-400" />}
      title={t("general.defaultDownloadPath")}
      description={t("general.defaultDownloadPathDesc")}
    >
      <p className="text-xs text-slate-400 font-mono break-all">
        {settings?.default_download_path || t("general.defaultDownloadPathUnset")}
      </p>
    </SettingCard>
  );
}
