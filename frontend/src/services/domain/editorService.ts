import { requireExecutionMediaReference } from "./executionPayload";
import type { MediaReference } from "../ui/mediaReference";
import type {
  EditorPreviewMediaResponse,
  EditorWaveformPeaksResponse,
  HighlightDetectionRequest,
  HighlightDetectionResponse,
  ImagePreviewResponse,
  MediaExportTimelineResponse,
  TranscribeSegmentResponse,
  TranslationRequest,
  ImmediateTranslationResponse,
} from "../../types/api";
import { executeBackendDirectCall } from "./executionExecutor";
import {
  ensureAiTranslationConfigured,
  ensureCliTranscriptionConfigured,
} from "./executionAccess";
import { apiClient } from "../../api/client";

// Keep the persistent selection in the same order as user choices.
let pendingWatermark: Promise<ImagePreviewResponse> | undefined;

export const editorService = {
  async transcribeSegment(payload: {
    audio_ref: MediaReference;
    start: number;
    end: number;
    engine?: "builtin" | "cli";
    model?: string;
    device?: string;
    language?: string;
    initial_prompt?: string;
  }, options?: { signal?: AbortSignal }): Promise<TranscribeSegmentResponse> {
    await ensureCliTranscriptionConfigured(payload.engine);

    return await executeBackendDirectCall({
      payload,
      normalizePayload: (nextPayload) => ({
        ...nextPayload,
        audio_ref: requireExecutionMediaReference(nextPayload.audio_ref, "Audio"),
      }),
      backendCall: (normalizedPayload) => apiClient.transcribeSegment(normalizedPayload, options),
    });
  },

  async translateSegments(payload: TranslationRequest, options?: { signal?: AbortSignal }): Promise<ImmediateTranslationResponse> {
    await ensureAiTranslationConfigured();

    return await executeBackendDirectCall({
      payload,
      backendCall: (nextPayload) => apiClient.translateSegments(nextPayload, options),
    });
  },

  async uploadWatermark(file: File): Promise<ImagePreviewResponse> {
    const previous = pendingWatermark;
    const operation = (async () => {
      if (previous) await previous.catch(() => undefined);
      return apiClient.uploadWatermark(file);
    })();
    pendingWatermark = operation;
    try {
      return await operation;
    } finally {
      if (pendingWatermark === operation) pendingWatermark = undefined;
    }
  },

  async getLatestWatermark(): Promise<ImagePreviewResponse | null> {
    if (pendingWatermark) return await pendingWatermark;
    return await executeBackendDirectCall({
      payload: undefined,
      backendCall: () => apiClient.getLatestWatermark(),
    });
  },

  async getMediaExportTimeline(payload: {
    video_ref: MediaReference;
    speech_segments: import("../../types/task").SubtitleSegment[];
  }): Promise<MediaExportTimelineResponse> {
    return await executeBackendDirectCall({
      payload,
      normalizePayload: (nextPayload) => ({
        ...nextPayload,
        video_ref: requireExecutionMediaReference(nextPayload.video_ref, "Video"),
      }),
      backendCall: (normalizedPayload) => apiClient.getMediaExportTimeline(normalizedPayload),
    });
  },

  async resolvePreviewMediaSource(payload: {
    video_ref: MediaReference;
  }, options?: { signal?: AbortSignal; onProgress?: (progress: import('../../types/generatedApi').EditorPreviewProgress) => void }): Promise<EditorPreviewMediaResponse> {
    return await executeBackendDirectCall({
      payload,
      normalizePayload: (nextPayload) => ({
        ...nextPayload,
        video_ref: requireExecutionMediaReference(nextPayload.video_ref, "Video"),
      }),
      backendCall: (normalizedPayload) =>
        apiClient.resolveEditorPreviewMediaSource(normalizedPayload, options),
    });
  },

  async getWaveformPeaks(payload: {
    video_ref: MediaReference;
    max_points: number;
  }, options?: { signal?: AbortSignal }): Promise<EditorWaveformPeaksResponse> {
    return await executeBackendDirectCall({
      payload,
      normalizePayload: (nextPayload) => ({
        ...nextPayload,
        video_ref: requireExecutionMediaReference(nextPayload.video_ref, "Video"),
      }),
      backendCall: (normalizedPayload) =>
        apiClient.getEditorWaveformPeaks(
          { video_ref: normalizedPayload.video_ref },
          normalizedPayload.max_points,
          options,
        ),
    });
  },

  async detectHighlightCandidates(
    payload: HighlightDetectionRequest,
    options?: { signal?: AbortSignal },
  ): Promise<HighlightDetectionResponse> {
    await ensureAiTranslationConfigured();

    return await executeBackendDirectCall({
      payload,
      normalizePayload: (nextPayload) => ({
        ...nextPayload,
        video_ref: requireExecutionMediaReference(nextPayload.video_ref, "Video"),
      }),
      backendCall: (normalizedPayload) =>
        apiClient.detectHighlightCandidates(normalizedPayload, options),
    });
  },
};
