import { Captions, ChevronDown, Clapperboard, FileType2, FolderOpen, Languages, Save, SaveAll, Scissors, Upload, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PageHeader, ToolbarButton } from "../ui/PageChrome";
import { ActionMenu } from "../ui/ActionMenu";

import type { EditorWorkspaceMode } from "../../stores/editorClipState";
export type { EditorWorkspaceMode } from "../../stores/editorClipState";

interface EditorHeaderProps {
  mode: EditorWorkspaceMode;
  onModeChange: (mode: EditorWorkspaceMode) => void;
  onOpenFile: () => void;
  onOpenSubtitle: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onExport: () => void;
  onTranslate: () => void;
  canExport: boolean;
  canSave: boolean;
  canTranslate: boolean;
  selectedCount: number;
  isExporting: boolean;
  onConfigureExport: () => void;
  onQuickExport: () => void;
}

export function EditorHeader({
  mode, onModeChange, onOpenFile, onOpenSubtitle, onSave, onSaveAs,
  onExport, onTranslate, canExport, canSave, canTranslate, selectedCount,
  isExporting, onConfigureExport, onQuickExport,
}: EditorHeaderProps) {
  const { t } = useTranslation("editor");
  const clips = mode === "clips";
  const clipDisabled = selectedCount === 0 || isExporting;
  const openLabel = t("header.openMenu");
  const modes = [
    { id: "subtitles", label: t("header.subtitleMode"), title: t("header.subtitleModeTooltip"), icon: Captions },
    { id: "clips", label: t("header.clipMode"), title: t("header.clipModeTooltip"), icon: Scissors },
  ] as const;

  return (
    <PageHeader
      icon={Clapperboard}
      title={t("header.title")}
      className="editor-header"
      titleMeta={
        <div className="mode-strip no-drag">
          {modes.map(({ id, label, title, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={mode === id} title={title} onClick={() => onModeChange(id)}>
              <Icon size={15} />{label}
            </button>
          ))}
        </div>
      }
      actions={
        <>
          <ActionMenu label={openLabel} className="open-menu" items={[
            { label: t("header.openButton"), title: t("header.openFileTooltip"), icon: <FolderOpen size={16} />, shortcut: "Ctrl+O", onClick: onOpenFile },
            { label: t("header.openSubtitleButton"), title: t("header.openSubtitleTooltip"), icon: <FileType2 size={16} />, onClick: onOpenSubtitle },
          ]}>
            <FolderOpen size={16} />{openLabel}<ChevronDown size={14} />
          </ActionMenu>
          {!clips && (
            <ToolbarButton icon={Save} onClick={onSave} disabled={!canSave} aria-keyshortcuts="Control+S"
              aria-label={t("header.saveButton")}
              title={canSave ? `${t("header.saveButton")} (Ctrl+S)` : t("header.saveRequiresVideoTooltip")}>
              {t("header.saveButton")}
            </ToolbarButton>
          )}
          {clips ? (
            <div className="export-pair">
              <ToolbarButton icon={Upload} variant="primary" onClick={onConfigureExport} disabled={clipDisabled}
                aria-label={t("clips.configureExportButton", { count: selectedCount })} title={t("clips.configureExportTooltip")}>
                {isExporting ? t("clips.submittingButton") : t("header.clipExport", { count: selectedCount })}
              </ToolbarButton>
              <ActionMenu label={t("clips.quickExportButton")} disabled={clipDisabled} items={[
                { label: t("clips.quickExportButton"), title: t("clips.quickExportTooltip"), icon: <Zap size={16} />, onClick: onQuickExport },
              ]}><ChevronDown size={15} /></ActionMenu>
            </div>
          ) : (
            <>
              <ActionMenu items={[
                { label: t("header.saveAsTooltip"), disabled: !canSave, shortcut: "Ctrl+Shift+S", icon: <SaveAll size={16} />, onClick: onSaveAs },
                { label: t("header.translateButton"), title: canTranslate ? t("header.translateTooltip") : t("header.translateRequiresSubtitlesTooltip"), disabled: !canTranslate, icon: <Languages size={16} />, onClick: onTranslate },
              ]} />
              <ToolbarButton icon={Upload} variant="primary" onClick={onExport} disabled={!canExport}
                aria-label={t("header.exportButton")} title={canExport ? t("header.exportTooltip") : t("header.exportRequiresVideoTooltip")}>
                {t("header.exportButton")}
              </ToolbarButton>
            </>
          )}
        </>
      }
    />
  );
}
