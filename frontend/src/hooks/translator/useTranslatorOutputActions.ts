import { sameMediaPath } from "../../services/ui/mediaReference";
import { commitDocumentDrafts } from "../../services/persistence/documentDrafts";
import { saveDerivedSubtitle } from "../../services/persistence/subtitleWrite";
import { hasSubtitleText, toSRT } from "../../utils/subtitleParser";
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

// Dialogs can finish out of order. Only serialize the writes, never the user interaction.
let latestOutput = 0;
let pendingWrite = Promise.resolve();

function beginOutput() {
  commitDocumentDrafts();
  const { sourceFileRef, targetSubtitleRef, resultLanguage, resultMode, targetSegments, setTargetSubtitleRef }
    = useTranslatorStore.getState();
  const sourceFilePath = sourceFileRef?.path;
  if (!sourceFilePath || !hasSubtitleText(targetSegments) || !isDesktopRuntime()) return null;

  const operation = ++latestOutput;
  const matchesDocument = captureTranslatorDocumentVersion();
  const isCurrent = () => operation === latestOutput && matchesDocument()
    && useTranslatorStore.getState().targetSubtitleRef === targetSubtitleRef;
  const language = resultLanguage ?? getTranslationTargetLanguageFromPath(targetSubtitleRef?.path);
  const outputSuffix = resultMode === "proofread" ? "_PR"
    : language ? getTranslatorOutputSuffix(language, resultMode ?? "standard") : "_translated";
  const existingSubtitle = targetSubtitleRef?.path.toLowerCase().endsWith(".srt") ? targetSubtitleRef : null;
  const defaultPath = existingSubtitle?.path ?? buildTranslatorOutputPath(sourceFilePath, outputSuffix);

  function write(path: string, intent: "export" | "editor") {
    const publish = pendingWrite.then(async () => {
      if (!isCurrent()) return "stale";
      if (sameMediaPath(path, sourceFilePath)) return "conflict";

      if (intent === "export" && !sameMediaPath(path, existingSubtitle?.path)) {
        const selected = await fileService.readFileSnapshot(path);
        if (!isCurrent()) return "stale";
        const content = path.toLowerCase().endsWith(".txt")
          ? targetSegments.map((seg) => seg.text).join("\n") : toSRT(targetSegments);
        const result = await fileService.writeFileIfUnchanged(path, content, selected?.version ?? null);
        if (result.status === "error") throw new Error(result.message);
        return result.status;
      }

      const before = existingSubtitle ? useTranslatorStore.getState().originalTarget ?? targetSegments : null;
      const status = await saveDerivedSubtitle(path, before, targetSegments, isCurrent);
      // An edit during the write keeps its text but must compare against what actually reached disk.
      if (status === "saved" && before) {
        const current = useTranslatorStore.getState();
        if (current.sourceFileRef === sourceFileRef && current.targetSubtitleRef === existingSubtitle
            && current.originalTarget === before) {
          useTranslatorStore.setState({ originalTarget: current.targetSegments === targetSegments ? undefined : targetSegments });
        }
      }
      return status;
    });
    pendingWrite = publish.then(() => undefined, () => undefined);
    return publish;
  }

  return { sourceFileRef, sourceFilePath, defaultPath, existingSubtitle, setTargetSubtitleRef, isCurrent, write };
}

export function useTranslatorOutputActions() {
  const { t } = useTranslation("translator");
  const exportSRT = useCallback(async () => {
    const output = beginOutput();
    if (!output) return;
    const { isCurrent, defaultPath, setTargetSubtitleRef } = output;
    try {
      const savePath = await fileService.showSaveDialog({
        defaultPath,
        filters: [
          { name: t("feedback.subtitleFileFilter"), extensions: ["srt"] },
          { name: t("feedback.textFileFilter"), extensions: ["txt"] },
        ],
      });

      if (savePath.canceled || !savePath.filePath || !isCurrent()) return;

      const status = await output.write(savePath.filePath, "export");
      if (!isCurrent()) return;
      if (status !== "saved") {
        if (status === "conflict") toast.warning(t("editor:document.externalChange"));
        return;
      }
      if (!savePath.filePath.toLowerCase().endsWith(".txt")) setTargetSubtitleRef(
        mediaReferenceFromPath(savePath.filePath, {
          type: "application/x-subrip",
          origin: "translator-export",
        }),
      );
      toast.success(t("feedback.exportSuccess", { path: savePath.filePath }));
    } catch (error) {
      if (!isCurrent()) return;
      console.error(error);
      toast.error(t("feedback.exportFailed"));
    }
  }, [t]);

  const handleOpenInEditor = useCallback(async () => {
    const output = beginOutput();
    if (!output) return;
    const { sourceFilePath, sourceFileRef, isCurrent, existingSubtitle, defaultPath: targetSrtPath, setTargetSubtitleRef } = output;
    const videoPath = await findRelatedVideoForSubtitle(sourceFilePath, sourceFileRef?.source_path);
    if (!isCurrent()) return;
    try {
      const status = await output.write(targetSrtPath, "editor");
      if (status !== "saved") {
        if (status === "conflict" && isCurrent()) toast.warning(t("editor:document.externalChange"));
        return;
      }
    } catch (error) {
      if (!isCurrent()) return;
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
  }, [t]);

  return {
    exportSRT,
    handleOpenInEditor,
  };
}
