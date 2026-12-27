import { Cpu, Download, FolderOpen, X } from "lucide-react";
import { ActionMenu } from "../../../components/ui/ActionMenu";
import { fileService } from "../../../services/fileService";
import type { SettingsController, SettingsT } from "../settingsTypes";
import { SettingCard } from "./SettingCard";
import { SettingsActionButton } from "./SettingsActionButton";

type FasterWhisperCliSettingProps = {
  controller: SettingsController;
  t: SettingsT;
};

export function FasterWhisperCliSetting({ controller, t }: FasterWhisperCliSettingProps) {
  const {
    fasterWhisperCliInstallProgress,
    handleInstallFasterWhisperCli,
    isInstallingFasterWhisperCli,
    fasterWhisperCliPathInput,
    setFasterWhisperCliPathInput,
    settings,
    updatePreferences,
  } = controller;

  return (
    <SettingCard
      icon={<Cpu size={18} className="text-indigo-400" />}
      title={t("general.cliPath")}
      description={t("general.cliPathDesc")}
    >
      <div className="mt-3 flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <input
            aria-label={t("general.cliPathPlaceholder")}
            value={fasterWhisperCliPathInput}
            onChange={(event) => {
              if (!settings) return;
              setFasterWhisperCliPathInput(event.target.value);
            }}
            placeholder={t("general.cliPathPlaceholder")}
            className="w-full bg-[var(--surface-input)] border border-white/10 rounded-lg pl-3 pr-11 py-2 text-sm text-white focus:border-indigo-500/50"
          />
          <button type="button" title={t("general.chooseFile")} aria-label={t("general.chooseFile")}
            className="absolute right-1 top-1 grid size-[30px] place-items-center rounded-md text-indigo-300 hover:bg-white/10"
            onClick={async () => {
              if (!settings) return;
              const selected = await fileService.openFile({ profile: "executable" });
              if (!selected?.path) return;
              setFasterWhisperCliPathInput(selected.path);
              await updatePreferences({ faster_whisper_cli_path: selected.path });
            }}>
            <FolderOpen size={17} />
          </button>
        </div>
        <SettingsActionButton
          className="shrink-0"
          onClick={() => settings && void updatePreferences({
            faster_whisper_cli_path: fasterWhisperCliPathInput.trim() || null,
          })}
        >
          {t("general.savePath")}
        </SettingsActionButton>
        <ActionMenu items={[
          { label: t("general.cliInstall"), disabled: isInstallingFasterWhisperCli, icon: <Download size={16} />, onClick: handleInstallFasterWhisperCli },
          { label: t("general.clearFolder"), icon: <X size={16} />, disabled: !settings || (!fasterWhisperCliPathInput && !settings.faster_whisper_cli_path),
            onClick: () => {
              setFasterWhisperCliPathInput("");
              void updatePreferences({ faster_whisper_cli_path: null });
            },
          },
        ]} />
      </div>
      {fasterWhisperCliInstallProgress && (
        <div className="mt-3 space-y-2">
          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-indigo-400 transition-all"
              style={{
                width: `${Math.max(0, Math.min(100, fasterWhisperCliInstallProgress.progress))}%`,
              }}
            />
          </div>
          <p className="text-xs text-slate-400">
            {Math.round(fasterWhisperCliInstallProgress.progress)}% - {fasterWhisperCliInstallProgress.message}
          </p>
        </div>
      )}
    </SettingCard>
  );
}
