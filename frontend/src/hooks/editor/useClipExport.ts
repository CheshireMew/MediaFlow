import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Dispatch, RefObject } from "react";
import { useTranslation } from "react-i18next";

import { useTaskActions } from "../../context/taskContext";
import { useTaskById } from "../../context/taskStoreContext";
import {
  buildSynthesisOptionsFromPreferences,
  enqueueExecutionTask,
  executionService,
  resolveClipRenderMode,
  resolveSynthesisWatermarkReference,
  resolveVideoExportOutputDir,
  type VideoExportSubmission,
} from "../../services/domain";
import { fileService } from "../../services/fileService";
import { restoreStoredSynthesisExecutionPreferences } from "../../services/persistence/synthesisExecutionPreferences";
import type { MediaReference } from "../../services/ui/mediaReference";
import { resolveTaskOutputPath } from "../../services/ui/taskMedia";
import type { EditorDocument } from "../../stores/editorDocument";
import type { ClipExportSegment } from "../../types/api";
import { toast } from "../../utils/toast";
import { countClipExportOutputs, type EditorClipWorkspaceAction } from "./editorClipWorkspace";
import { editorSubtitleInput } from "./editorFileHelpers";

export function useClipExport({
  document,
  selectedSegments,
  hasSubtitleContent,
  videoElementRef,
  lastExportTaskId,
  dispatch,
}: {
  document: EditorDocument;
  selectedSegments: ClipExportSegment[];
  hasSubtitleContent: boolean;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  lastExportTaskId: string | null;
  dispatch: Dispatch<EditorClipWorkspaceAction>;
}) {
  const { t } = useTranslation("editor");
  const { addTask } = useTaskActions();
  const pendingNotification = useRef<string | null>(null);
  const currentVideoRef = useRef<MediaReference | null>(document.video);
  currentVideoRef.current = document.video;
  const lastExportTask = useTaskById(lastExportTaskId);
  const outputCount = lastExportTask ? countClipExportOutputs(lastExportTask) : 0;

  // A restored terminal task belongs in the history row, not in a new notification.
  useEffect(() => {
    if (!lastExportTask) return;
    const { id, status } = lastExportTask;
    if (status === "running" || status === "pending" || status === "paused") {
      pendingNotification.current = id;
      return;
    }
    if (pendingNotification.current !== id) return;
    pendingNotification.current = null;
    if (status === "completed") {
      toast.success(t("clips.exportCompleted", { count: outputCount }));
    } else if (status === "failed") {
      toast.error(lastExportTask.error || t("clips.exportError"));
    }
  }, [lastExportTask, outputCount, t]);

  const configure = useCallback(() => {
    if (!document.video) {
      toast.warning(t("clips.missingVideoError"));
    } else if (selectedSegments.length === 0) {
      toast.warning(t("clips.noSelectedClips"));
    } else {
      dispatch({ type: "open-export", segments: selectedSegments });
    }
  }, [dispatch, document.video, selectedSegments, t]);

  const close = useCallback(() => dispatch({ type: "close-export" }), [dispatch]);

  const submit = useCallback(async (
    segments: ClipExportSegment[],
    submission: VideoExportSubmission,
  ): Promise<boolean> => {
    const submittedVideo = document.video;
    if (!submittedVideo) {
      toast.error(t("clips.missingVideoError"));
      return false;
    }

    try {
      const params = {
        video_ref: submittedVideo,
        render_mode: resolveClipRenderMode(submission),
        ...editorSubtitleInput(submission.subtitleEnabled, document.subtitle, document.regions),
        watermark_ref: submission.watermarkRef,
        options: submission.options,
        output_dir: submission.outputDir,
        segments,
      };
      const outcome = await executionService.exportClips(params);
      const receipt = enqueueExecutionTask({
        addTask, outcome,
        descriptor: { type: "pipeline", name: submittedVideo.name || t("common:taskNames.exportClips") },
      });
      if (currentVideoRef.current === submittedVideo) {
        dispatch({ type: "track-export", taskId: receipt.task_id });
        pendingNotification.current = receipt.task_id;
        toast.success(t("clips.exportQueued", { count: segments.length }));
      }
      return true;
    } catch (error) {
      console.error("[EditorClips] Failed to export clips", error);
      toast.error(t("clips.exportError"));
      return false;
    }
  }, [addTask, dispatch, document.regions, document.subtitle, document.video, t]);

  const quickExport = useCallback(async () => {
    const video = document.video;
    if (!video) {
      toast.error(t("clips.missingVideoError"));
      return;
    }
    if (selectedSegments.length === 0) {
      toast.warning(t("clips.noSelectedClips"));
      return;
    }

    dispatch({ type: "set-quick-exporting", value: true });
    try {
      const preferences = restoreStoredSynthesisExecutionPreferences();
      const effectivePreferences = {
        ...preferences,
        subtitleEnabled: preferences.subtitleEnabled && hasSubtitleContent,
      };
      const videoElement = videoElementRef.current;
      const options = buildSynthesisOptionsFromPreferences(effectivePreferences, {
        targetResolution: effectivePreferences.targetResolution,
        videoSize: videoElement
          ? { w: videoElement.videoWidth, h: videoElement.videoHeight }
          : null,
      });
      const watermarkRef = preferences.watermarkEnabled
        ? await resolveSynthesisWatermarkReference(preferences)
        : null;
      await submit(selectedSegments, {
        options,
        outputRef: null,
        outputDir: resolveVideoExportOutputDir(
          video.path,
          preferences.lastOutputDir,
          "clips",
        ),
        watermarkRef,
        subtitleEnabled: effectivePreferences.subtitleEnabled,
        watermarkEnabled: preferences.watermarkEnabled,
      });
    } catch {
      toast.error(t("synthesis:feedback.watermarkProcessingFailed"));
    } finally {
      dispatch({ type: "set-quick-exporting", value: false });
    }
  }, [dispatch, document.video, hasSubtitleContent, selectedSegments, submit, t, videoElementRef]);

  const openLastOutput = useCallback(() => {
    if (!lastExportTask) return;
    void resolveTaskOutputPath(lastExportTask).then((path) => {
      if (path) return fileService.showInExplorer(path);
    });
  }, [lastExportTask]);

  const exportTask = useMemo(() => lastExportTask ? {
    status: lastExportTask.status,
    progress: lastExportTask.progress,
    message_code: lastExportTask.message_code,
    message_params: lastExportTask.message_params,
    error: lastExportTask.error,
    outputCount,
    onOpenOutput: openLastOutput,
  } : null, [lastExportTask, openLastOutput, outputCount]);

  return { configure, close, submit, quickExport, exportTask };
}
