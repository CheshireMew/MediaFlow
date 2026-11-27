import { handleExecutionSetupError } from "../../services/ui/executionSetupError";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  editorService,
} from "../../services/domain";
import { restoreStoredAsrExecutionPreferences } from "../../services/persistence/asrExecutionPreferences";
import { restoreStoredTranslationPreferences } from "../../services/persistence/translationPreferences";
import type { MediaReference } from "../../services/ui/mediaReference";
import type { TranscribeSegmentResponse } from "../../types/api";
import type { SubtitleSegment } from "../../types/task";
import { toast } from "../../utils/toast";
import { beginEditorAsyncOperation } from "./editorDocumentLoad";

type SegmentTranscriptionPayload = {
  segments?: Array<Pick<SubtitleSegment, "start" | "end" | "text">>;
  text?: string;
};

export function useSegmentProcessingActions({
  video,
  addSegments,
}: {
  video: MediaReference | null;
  addSegments: (segments: SubtitleSegment[]) => void;
}) {
  const { t } = useTranslation("editor");
  const operationsRef = useRef(new Set<ReturnType<typeof beginEditorAsyncOperation>>());
  useEffect(() => {
    const operations = operationsRef.current;
    return () => { operations.forEach((operation) => operation.cancel()); operations.clear(); };
  }, []);
  const beginOperation = useCallback(() => {
    const operation = beginEditorAsyncOperation();
    operationsRef.current.add(operation);
    return { ...operation, finish: () => { operation.finish(); operationsRef.current.delete(operation); } };
  }, []);
  const videoReferenceRef = useRef(video);
  videoReferenceRef.current = video;

  const buildSegmentsFromTranscription = useCallback(
    (
      payload: SegmentTranscriptionPayload,
      fallbackRegion: { start: number; end: number },
    ): SubtitleSegment[] => {
      if (payload.segments && payload.segments.length > 0) {
        return payload.segments.map((segment, index) => ({
          id: String(Date.now() + index),
          start: segment.start,
          end: segment.end,
          text: String(segment.text || "").trim(),
        }));
      }
      return [{
        id: String(Date.now()),
        start: fallbackRegion.start,
        end: fallbackRegion.end,
        text: (payload.text || "").trim() || t("contextMenu.noSpeechFallback"),
      }];
    },
    [t],
  );

  const translateSegments = useCallback(async (segments: SubtitleSegment[]) => {
    const operation = beginOperation();
    const { targetLanguage, mode } = restoreStoredTranslationPreferences();
    try {
      const response = await editorService.translateSegments({
        segments,
        target_language: targetLanguage,
        mode,
      }, { signal: operation.signal });
      if (!operation.isCurrent()) return { segments: null, targetLanguage, aborted: true };
      return {
        segments: response.segments as SubtitleSegment[],
        targetLanguage,
      };
    } catch (error) {
      if (operation.signal.aborted) return { segments: null, targetLanguage, aborted: true };
      console.error(error);
      if (handleExecutionSetupError(error)) {
        return { segments: null, targetLanguage, aborted: true };
      }
      throw error;
    } finally {
      operation.finish();
    }
  }, [beginOperation]);

  const transcribeRegion = useCallback(
    async (region: { start: number; end: number }, translateAfterTranscribe: boolean) => {
      const currentMediaRef = videoReferenceRef.current;
      if (!currentMediaRef) {
        toast.warning(t("contextMenu.mediaRequired"));
        return;
      }

      const operation = beginOperation();

      toast.info(
        translateAfterTranscribe
          ? t("contextMenu.transcribeTranslateStarting")
          : t("contextMenu.transcribeStarting"),
        2000,
      );
      try {
        const preferences = restoreStoredAsrExecutionPreferences();
        const response = (await editorService.transcribeSegment({
          audio_ref: currentMediaRef,
          start: region.start,
          end: region.end,
          engine: preferences.engine,
          model: preferences.model,
          device: preferences.device,
        }, { signal: operation.signal })) as TranscribeSegmentResponse;
        if (!operation.isCurrent()) return;
        if (response.status !== "completed" || !response.data) {
          throw new Error(t("contextMenu.noSyncTranscription"));
        }

        const recognized = buildSegmentsFromTranscription(response.data, region);
        if (!translateAfterTranscribe) {
          addSegments(recognized);
          toast.success(
            recognized.length > 1
              ? t("contextMenu.transcribeMultipleSuccess", { count: recognized.length })
              : t("contextMenu.transcribeSuccess"),
          );
          return;
        }

        const translated = await translateSegments(recognized);
        if (!operation.isCurrent()) return;
        if (translated.segments) {
          addSegments(translated.segments);
          toast.success(t("contextMenu.transcribeTranslateComplete", {
            language: translated.targetLanguage,
          }));
        } else if (!translated.aborted) {
          addSegments(recognized);
          toast.success(t("contextMenu.translateQueued"));
        }
      } catch (error) {
        if (operation.signal.aborted || handleExecutionSetupError(error)) return;
        console.error(error);
        toast.error(t("contextMenu.transcribeFailed", {
          detail: error instanceof Error ? error.message : String(error),
        }));
      } finally {
        operation.finish();
      }
    },
    [addSegments, beginOperation, buildSegmentsFromTranscription, t, translateSegments],
  );

  return { transcribeRegion, translateSegments };
}
