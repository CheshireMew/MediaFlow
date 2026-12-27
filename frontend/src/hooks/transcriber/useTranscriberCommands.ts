import { handleExecutionSetupError } from "../../services/ui/executionSetupError";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { useTaskActions } from "../../context/taskContext";
import {
  createNavigationMediaPayload,
  NavigationService,
} from "../../services/ui/navigation";
import {
  applyExecutionOutcome,
  enqueueExecutionTask,
  isDesktopRuntime,
  settingsService,
  type NullableExecutionMode,
} from "../../services/domain";
import { executionService } from "../../services/domain/executionService";
import { fileService } from "../../services/fileService";
import { getDesktopApi } from "../../services/desktop";
import { normalizeMediaReference } from "../../services/ui/mediaReference";
import type { ElectronFile } from "../../types/electron";
import type { TranscribeResult, TranscriptionEngine } from "../../types/transcriber";
import { saveDerivedSubtitle } from "../../services/persistence/subtitleWrite";
import { smartSplitSubtitleSegments } from "../../utils/subtitleSmartSplit";
import { toast } from "../../utils/toast";
import { useOperationScope } from "../useOperationScope";

type UseTranscriberCommandsArgs = {
  file: ElectronFile | null;
  engine: TranscriptionEngine;
  model: string;
  device: string;
  result: TranscribeResult | null;
  setResult: (value: TranscribeResult | null) => void;
  setFile: (value: ElectronFile | null) => void;
  setCurrentTranscriptionTaskId: (taskId: string | null) => void;
  setExecutionMode: (value: NullableExecutionMode) => void;
  setIsUploading: (value: boolean) => void;
  setIsSmartSplitting: (value: boolean) => void;
};

type TranslatorNavigationPayload = {
  video_ref?: TranscribeResult["video_ref"] | null;
  subtitle_ref?: TranscribeResult["subtitle_ref"] | null;
};

export function createTranscriberTranslationNavigationPayload(
  payload: TranslatorNavigationPayload,
) {
  return createNavigationMediaPayload({
    videoRef: payload.video_ref ?? null,
    subtitleRef: payload.subtitle_ref ?? null,
  });
}

export function createTranscriberEditorNavigationPayload(params: {
  file: ElectronFile & { path: string };
  result: TranscribeResult | null;
}) {
  const { file, result } = params;
  return createNavigationMediaPayload({
    videoRef: normalizeMediaReference(file),
    subtitleRef: result?.subtitle_ref ?? null,
  });
}

export function useTranscriberCommands({
  file,
  engine,
  model,
  device,
  result,
  setResult,
  setCurrentTranscriptionTaskId,
  setExecutionMode,
  setIsUploading,
  setIsSmartSplitting,
}: UseTranscriberCommandsArgs) {
  const { t } = useTranslation("transcriber");
  const { addTask } = useTaskActions();
  const beginSubmission = useOperationScope(file, () => setIsUploading(false));
  const beginSplit = useOperationScope(result, () => setIsSmartSplitting(false));

  const startTranscription = useCallback(async () => {
    if (!file) return;
    const operation = beginSubmission();
    setResult(null);

    try {
      setIsUploading(true);
      setExecutionMode(null);

      let filePath = file.path;
      if (!filePath && isDesktopRuntime()) {
        filePath = fileService.getPathForFile(file);
      }

      if (!filePath) {
        toast.error(t("feedback.filePathMissing"));
        setIsUploading(false);
        return;
      }

      const submissionAudioRef = normalizeMediaReference({ ...file, path: filePath })!;

      const executionResult = await executionService.transcribe({
        audio_ref: submissionAudioRef,
        task_name: t("feedback.taskName", { name: file.name }),
        engine,
        model,
        device,
      });
      const submission = enqueueExecutionTask({
        addTask,
        outcome: executionResult,
        descriptor: {
          type: "pipeline",
          name: t("feedback.taskName", { name: file.name }),
        },
      });
      if (!operation.isCurrent()) return;
      applyExecutionOutcome({ outcome: executionResult, setExecutionMode });
      setCurrentTranscriptionTaskId(submission.task_id);
    } catch (err: unknown) {
      if (!operation.isCurrent()) return;
      console.error("[Transcriber] Error submitting task:", err);
      if (handleExecutionSetupError(err)) {
        setExecutionMode(null);
        return;
      }
      if (err instanceof Error && /paused|cancelled/i.test(err.message)) {
        return;
      }
      setExecutionMode(null);
      const msg = err instanceof Error ? err.message : JSON.stringify(err);
      toast.error(t("feedback.startFailed", { detail: msg }));
    } finally {
      if (operation.ownsLatest()) setIsUploading(false);
      operation.finish();
    }
  }, [
    device,
    beginSubmission,
    engine,
    file,
    model,
    addTask,
    setCurrentTranscriptionTaskId,
    setExecutionMode,
    setIsUploading,
    setResult,
    t,
  ]);

  const sendToTranslator = useCallback(
    (payload?: TranslatorNavigationPayload) => {
      const targetResult: TranslatorNavigationPayload | null =
        payload ||
        (result?.subtitle_ref?.path
          ? {
              video_ref:
                result.video_ref ??
                (file?.path
                  ? normalizeMediaReference(file)
                  : null),
              subtitle_ref: result.subtitle_ref,
            }
          : null);

      if (!targetResult) {
        console.warn(
          "[Transcriber] handleSendToTranslator: No valid result/path available",
          targetResult,
        );
        toast.warning(t("feedback.noSubtitleForTranslation"));
        return;
      }

      NavigationService.navigate(
        "translator",
        createTranscriberTranslationNavigationPayload(targetResult),
      );
    },
    [file, result, t],
  );

  const sendToEditor = useCallback(() => {
    if (file?.path) {
      const normalizedFile = file as ElectronFile & { path: string };
      NavigationService.navigate(
        "editor",
        createTranscriberEditorNavigationPayload({
          file: normalizedFile,
          result,
        }),
      );
    }
  }, [file, result]);

  const smartSplitSegments = useCallback(async () => {
    if (!result) {
      return;
    }

    const operation = beginSplit();
    setIsSmartSplitting(true);
    try {
      const textLimit = await settingsService.getSmartSplitTextLimit();
      if (!operation.isCurrent()) return;
      const { segments, splitCount } = smartSplitSubtitleSegments(result.segments, {
        textLimit,
        recursive: true,
      });

      if (splitCount === 0) {
        toast.info(t("results.smartSplitNoChanges"));
        return;
      }

      const nextResult = {
        ...result,
        segments,
        text: segments.map((segment) => segment.text).join(" ").trim(),
      };
      const targetPath = nextResult.subtitle_ref?.path ?? null;

      if (targetPath && isDesktopRuntime()) {
        const status = await saveDerivedSubtitle(targetPath, result.segments, nextResult.segments, operation.isCurrent);
        if (status !== "saved") {
          if (status === "conflict" && operation.isCurrent()) toast.warning(t("editor:document.externalChange"));
          return;
        }
        // The translator checks the disk version. The original transcription
        // now describes the file before the split.
        if (nextResult.subtitle_ref && operation.isCurrent()) {
          const saved = await getDesktopApi()?.inspectMedia?.(targetPath).catch(() => null);
          nextResult.subtitle_ref = {
            ...nextResult.subtitle_ref,
            size: saved?.size ?? null,
            file_version: saved?.file_version ?? null,
          };
        }
      } else if (isDesktopRuntime()) {
        throw new Error("Smart split requires a structured subtitle_ref path");
      }

      if (!operation.isCurrent()) return;
      setResult(nextResult);
      toast.success(t("results.smartSplitSuccess", { count: splitCount }));
    } catch (error) {
      if (!operation.isCurrent()) return;
      console.error("[Transcriber] Failed to smart split segments", error);
      toast.error(t("results.smartSplitError"));
    } finally {
      if (operation.ownsLatest()) setIsSmartSplitting(false);
      operation.finish();
    }
  }, [beginSplit, result, setIsSmartSplitting, setResult, t]);

  return {
    startTranscription,
    sendToTranslator,
    sendToEditor,
    smartSplitSegments,
  };
}
