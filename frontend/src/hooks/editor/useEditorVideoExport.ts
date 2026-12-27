import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  enqueueExecutionTask,
  type VideoExportScope,
  type VideoExportSubmission,
} from "../../services/domain";
import { executionService } from "../../services/domain/executionService";
import type { EditorDocument } from "../../stores/editorDocument";
import type { SubtitleSegment, Task } from "../../types/task";
import { toast } from "../../utils/toast";
import { editorSubtitleInput } from "./editorFileHelpers";

const FULL_VIDEO_EXPORT_SCOPE = {
  kind: "full-video",
} as const satisfies VideoExportScope;

export function useEditorVideoExport({
  clipExportScope,
  video,
  subtitle,
  regions,
  addTask,
  submitClipExport,
  closeClipExport,
}: {
  clipExportScope: VideoExportScope | null;
  video: EditorDocument["video"];
  subtitle: EditorDocument["subtitle"];
  regions: SubtitleSegment[];
  addTask: (task: Task) => void;
  submitClipExport: (
    segments: Extract<VideoExportScope, { kind: "clips" }>["segments"],
    submission: VideoExportSubmission,
  ) => Promise<boolean>;
  closeClipExport: () => void;
}) {
  const { t } = useTranslation("editor");
  const [fullVideoExportOpen, setFullVideoExportOpen] = useState(false);
  const exportScope = clipExportScope ??
    (fullVideoExportOpen ? FULL_VIDEO_EXPORT_SCOPE : null);

  const submitVideoExport = async (
    submission: VideoExportSubmission,
  ): Promise<boolean> => {
    if (!exportScope) return false;
    if (exportScope.kind === "clips") {
      return await submitClipExport(exportScope.segments, submission);
    }
    if (!video) {
      toast.error(t("synthesis.missingFilesError"));
      return false;
    }

    const input = editorSubtitleInput(submission.subtitleEnabled, subtitle, regions);
    try {
      const outcome = await executionService.synthesize({
        video_ref: video,
        ...input,
        watermark_ref: submission.watermarkRef,
        output_ref: submission.outputRef,
        overwrite_version: submission.overwriteVersion,
        options: submission.options,
      });
      enqueueExecutionTask({
        addTask, outcome,
        descriptor: { type: "pipeline", name: video.name || t("common:taskNames.exportVideo") },
      });
      return true;
    } catch (error) {
      console.error("[EditorPage] Failed to submit video export", error);
      toast.error(t("synthesis.exportError"));
      return false;
    }
  };

  const closeVideoExport = () => {
    setFullVideoExportOpen(false);
    closeClipExport();
  };

  return {
    exportScope,
    openFullVideoExport: () => setFullVideoExportOpen(true),
    submitVideoExport,
    closeVideoExport,
  };
}
