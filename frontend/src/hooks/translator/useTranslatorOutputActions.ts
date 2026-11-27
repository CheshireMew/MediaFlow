import { toSRT } from "../../utils/subtitleParser";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { isDesktopRuntime } from "../../services/domain";
import { useTranslatorStore } from "../../stores/translatorStore";
import { fileService } from "../../services/fileService";
import {
  createNavigationMediaPayload,
  NavigationService,
} from "../../services/ui/navigation";
import {
  mediaReferenceFromPath,
  type MediaReference,
} from "../../services/ui/mediaReference";
import {
  buildTranslatorOutputPath,
  getTranslatorOutputSuffix,
} from "./translatorFileHelpers";
import {
  findRelatedVideoForSubtitle,
} from "../../services/ui/relatedMedia";
import { toast } from "../../utils/toast";
import { useShallow } from "zustand/react/shallow";
import { captureTranslatorDocumentVersion } from "./translatorDocumentOperation";

export function createTranslatorEditorNavigationPayload(params: {
  video: MediaReference | null;
  subtitle: MediaReference;
}) {
  return createNavigationMediaPayload({
    videoRef: params.video,
    subtitleRef: params.subtitle,
  });
}

export function useTranslatorOutputActions() {
  const { t } = useTranslation("translator");
  const {
    sourceFileRef,
    targetSubtitleRef,
    targetLang,
    mode,
    targetSegments,
    setTargetSubtitleRef,
  } = useTranslatorStore(useShallow((state) => ({
    sourceFileRef: state.sourceFileRef,
    targetSubtitleRef: state.targetSubtitleRef,
    targetLang: state.targetLang,
    mode: state.mode,
    targetSegments: state.targetSegments,
    setTargetSubtitleRef: state.setTargetSubtitleRef,
  })));
  const sourceFilePath = sourceFileRef?.path ?? null;

  const exportSRT = useCallback(async () => {
    if (!sourceFilePath || !isDesktopRuntime()) return;
    const isCurrent = captureTranslatorDocumentVersion();

    const suffix = getTranslatorOutputSuffix(targetLang, mode);
    const defaultPath = buildTranslatorOutputPath(sourceFilePath, suffix);

    try {
      const savePath = await fileService.showSaveDialog({
        defaultPath,
        filters: [
          { name: t("feedback.subtitleFileFilter"), extensions: ["srt"] },
          { name: t("feedback.textFileFilter"), extensions: ["txt"] },
        ],
      });

      if (savePath.canceled || !savePath.filePath || !isCurrent()) return;

      let content = "";
      if (savePath.filePath.toLowerCase().endsWith(".txt")) {
        content = targetSegments.map((seg) => seg.text).join("\n");
      } else {
        content = toSRT(targetSegments);
      }

      const didWrite = await fileService.writeFile(savePath.filePath, content);
      if (didWrite === false) {
        throw new Error(`Failed to write subtitle file: ${savePath.filePath}`);
      }

      if (!isCurrent()) return;
      if (!savePath.filePath.toLowerCase().endsWith(".txt")) setTargetSubtitleRef(
        mediaReferenceFromPath(savePath.filePath, {
          type: "application/x-subrip",
          origin: "translator-export",
        }),
      );
      toast.success(t("feedback.exportSuccess", { path: savePath.filePath }));
    } catch (error) {
      console.error(error);
      toast.error(t("feedback.exportFailed"));
    }
  }, [mode, setTargetSubtitleRef, sourceFilePath, t, targetLang, targetSegments]);

  const handleOpenInEditor = useCallback(async () => {
    if (!sourceFilePath || targetSegments.length === 0 || !isDesktopRuntime()) {
      return;
    }
    const isCurrent = captureTranslatorDocumentVersion();

    const videoPath = await findRelatedVideoForSubtitle(sourceFilePath, sourceFileRef?.source_path);
    if (!isCurrent()) return;

    const suffix = getTranslatorOutputSuffix(targetLang, mode);
    const fallbackTargetSrtPath = buildTranslatorOutputPath(sourceFilePath, suffix);
    const existingSubtitle = targetSubtitleRef?.path.toLowerCase().endsWith(".srt") ? targetSubtitleRef : null;
    const targetSrtPath = existingSubtitle?.path ?? fallbackTargetSrtPath;

    try {
      const content = toSRT(targetSegments);

      const didWrite = await fileService.writeFile(targetSrtPath, content);
      if (didWrite === false) {
        throw new Error(`Failed to write subtitle file: ${targetSrtPath}`);
      }
    } catch (error) {
      console.error("Failed to auto-save translation before opening editor", error);
      toast.error(t("feedback.editorAutoSaveFailed"));
      return;
    }

    if (!isCurrent()) return;
    const resolvedTargetSubtitleRef =
      existingSubtitle ??
      mediaReferenceFromPath(targetSrtPath, {
        type: "application/x-subrip",
        origin: "translator-editor-autosave",
      });
    setTargetSubtitleRef(resolvedTargetSubtitleRef);

    const resolvedVideoRef = videoPath ? mediaReferenceFromPath(videoPath, {
      type: "video/mp4",
      media_kind: "video",
      role: "source",
    }) : null;
    if (!resolvedTargetSubtitleRef) {
      return;
    }
    NavigationService.navigate(
      "editor",
      createTranslatorEditorNavigationPayload({
        video: resolvedVideoRef,
        subtitle: resolvedTargetSubtitleRef,
      }),
    );
  }, [mode, setTargetSubtitleRef, sourceFilePath, sourceFileRef, t, targetLang, targetSegments, targetSubtitleRef]);

  return {
    exportSRT,
    handleOpenInEditor,
  };
}
