import { sameMediaPath } from "../../services/ui/mediaReference";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import {
  getTranslationTargetLanguageBySuffix,
  isDesktopRuntime,
} from "../../services/domain";
import { commitDocumentDrafts } from "../../services/persistence/documentDrafts";
import type { SubtitleSegment } from "../../types/task";
import { getDesktopApi } from "../../services/desktop";
import { sameSubtitleSource, sameSubtitleTiming } from "../../utils/subtitleSource";
import { openTranslatorDocument, preserveTranslatorDraft, useTranslatorStore } from "../../stores/translatorStore";
import {
  mediaReferenceFromPath,
  normalizeMediaReference,
  type MediaReference,
} from "../../services/ui/mediaReference";
import {
  buildTranslatorOutputPath,
  getTranslatorAutoloadSuffixes,
  isSupportedTranslatorSubtitlePath,
  loadTranslatorSubtitle,
} from "./translatorFileHelpers";
import { hasSubtitleText } from "../../utils/subtitleParser";
import { toast } from "../../utils/toast";
import { useShallow } from "zustand/react/shallow";
import { beginTranslatorDocumentLoad, captureTranslatorDocumentVersion } from "./translatorDocumentOperation";

export function useTranslatorFileLoader() {
  const { t } = useTranslation("translator");
  const {
    sourceFileRef,
    sourceSegments,
    targetLang,
    mode,
    setTargetSegments,
    setTargetLang,
    setTargetSubtitleRef,
  } = useTranslatorStore(useShallow((state) => ({
    sourceFileRef: state.sourceFileRef,
    sourceSegments: state.sourceSegments,
    targetLang: state.targetLang,
    mode: state.mode,
    setTargetSegments: state.setTargetSegments,
    setTargetLang: state.setTargetLang,
    setTargetSubtitleRef: state.setTargetSubtitleRef,
  })));
  const sourceFilePath = sourceFileRef?.path ?? null;

  const tryLoadExistingTarget = useCallback(async (sourcePath: string, source: SubtitleSegment[],
    sourceVersion: string | null, isCurrent: () => boolean) => {
    if (!isDesktopRuntime()) return;

    const priorities = getTranslatorAutoloadSuffixes(targetLang, mode);
    for (const suffix of priorities) {
      const targetPath = buildTranslatorOutputPath(sourcePath, suffix);

      try {
        const stat = await getDesktopApi()?.inspectMedia?.(targetPath);
        if (sourceVersion && (!stat || BigInt(stat.file_version.split(":")[1]) < BigInt(sourceVersion.split(":")[1]))) continue;
        const parsed = await loadTranslatorSubtitle(targetPath);
        if (!isCurrent()) return;
        if (parsed && hasSubtitleText(parsed) && parsed.length === source.length
          && parsed.every((row, index) => sameSubtitleTiming(row, source[index]))) {
          const foundLang = getTranslationTargetLanguageBySuffix(suffix);
          if (foundLang) setTargetLang(foundLang);
          setTargetSegments(parsed, { mode: suffix === "_PR" ? "proofread" : mode, language: foundLang });
          setTargetSubtitleRef(mediaReferenceFromPath(targetPath));
          break;
        }
      } catch {
        continue
      }
    }
  }, [mode, setTargetLang, setTargetSegments, setTargetSubtitleRef, targetLang]);

  const handleFileUpload = useCallback(async (input: MediaReference, snapshot?: SubtitleSegment[], taskId?: string) => {
    if (!isDesktopRuntime()) return;
    const resolvedRef = normalizeMediaReference(input);
    if (!resolvedRef) return;
    const path = resolvedRef.path;
    if (!isSupportedTranslatorSubtitlePath(path)) {
      toast.warning(t("feedback.unsupportedSubtitle"));
      return;
    }
    commitDocumentDrafts();
    const operation = beginTranslatorDocumentLoad();
    try {
      const stat = snapshot ? null : await getDesktopApi()?.inspectMedia?.(path);
      if (stat && resolvedRef.file_version && resolvedRef.file_version !== stat.file_version) {
        throw new Error("Task subtitle has changed");
      }
      const parsed = snapshot ?? await loadTranslatorSubtitle(path);
      if (!operation.isCurrent()) return;
      if (!parsed || parsed.length === 0) {
        toast.warning(t("feedback.emptySubtitle", { path }));
        return;
      }
      const same = sameMediaPath(sourceFilePath, path) && sameSubtitleSource(sourceSegments, parsed);
      const previous = useTranslatorStore.getState();
      if (same && previous.originalTarget) return;
      await preserveTranslatorDraft();
      if (!operation.isCurrent()) return;
      const restored = openTranslatorDocument(stat ? { ...resolvedRef, ...stat } : resolvedRef, parsed);
      if (!restored && taskId) {
        useTranslatorStore.getState().setTaskId(taskId);
        return;
      }
      if (!snapshot && !restored && (sourceFilePath !== path || same)) {
        const isCurrent = captureTranslatorDocumentVersion();
        await tryLoadExistingTarget(path, parsed, stat?.file_version ?? null, () => operation.isLatest() && isCurrent());
      }
    } catch (error) {
      console.error("File load error:", error);
      toast.error(t("feedback.loadFailed", { path }));
    }
  }, [
    sourceSegments,
    sourceFilePath,
    t,
    tryLoadExistingTarget,
  ]);

  return {
    handleFileUpload,
  };
}
