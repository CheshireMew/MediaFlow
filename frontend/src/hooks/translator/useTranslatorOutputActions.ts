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
import { getTranslationTargetLanguageFromPath } from "../../services/domain";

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
    resultLanguage,
    resultMode,
    targetSegments,
    setTargetSubtitleRef,
  } = useTranslatorStore(useShallow((state) => ({
    sourceFileRef: state.sourceFileRef,
    targetSubtitleRef: state.targetSubtitleRef,
    resultLanguage: state.resultLanguage,
    resultMode: state.resultMode,
    targetSegments: state.targetSegments,
    setTargetSubtitleRef: state.setTargetSubtitleRef,
  })));
  const sourceFilePath = sourceFileRef?.path ?? null;
  const language = resultLanguage ?? getTranslationTargetLanguageFromPath(targetSubtitleRef?.path);
  const outputSuffix = resultMode === "proofread" ? "_PR"
    : language ? getTranslatorOutputSuffix(language, resultMode ?? "standard") : "_translated";

  const exportSRT = useCallback(async () => {
    if (!sourceFilePath || !isDesktopRuntime()) return;
    const isCurrent = captureTranslatorDocumentVersion();

    const defaultPath = targetSubtitleRef?.path.toLowerCase().endsWith(".srt")
      ? targetSubtitleRef.path : buildTranslatorOutputPath(sourceFilePath, outputSuffix);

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
  }, [outputSuffix, setTargetSubtitleRef, sourceFilePath, t, targetSegments, targetSubtitleRef]);

  const handleOpenInEditor = useCallback(async () => {
    if (!sourceFilePath || targetSegments.length === 0 || !isDesktopRuntime()) {
      return;
    }
    const isCurrent = captureTranslatorDocumentVersion();

    const videoPath = await findRelatedVideoForSubtitle(sourceFilePath, sourceFileRef?.source_path);
    if (!isCurrent()) return;

    const fallbackTargetSrtPath = buildTranslatorOutputPath(sourceFilePath, outputSuffix);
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
  }, [outputSuffix, setTargetSubtitleRef, sourceFilePath, sourceFileRef, t, targetSegments, targetSubtitleRef]);

  return {
    exportSRT,
    handleOpenInEditor,
  };
}
