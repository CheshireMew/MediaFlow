import { request } from "./http";
import type { EditorPreviewProgress } from "../types/generatedApi";
import { parsePreviewStream, parseWaveformResponse } from "./editorResponses";
import type {
  EditorPreviewMediaRequest,
  EditorPreviewMediaResponse,
  EditorWaveformPeaksResponse,
  HighlightDetectionRequest,
  HighlightDetectionResponse,
  ImagePreviewResponse,
  MediaExportTimelineRequest,
  MediaExportTimelineResponse,
} from "../types/api";

export const editorEndpoints = {
  uploadWatermark: (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return request<ImagePreviewResponse>("/editor/preview/upload-watermark", {
      method: "POST",
      body: formData,
    });
  },

  getLatestWatermark: () => {
    return request<ImagePreviewResponse | null>(
      "/editor/preview/watermark/latest",
    );
  },

  getMediaExportTimeline: (payload: MediaExportTimelineRequest) => {
    return request<MediaExportTimelineResponse>("/editor/preview/media/export-timeline", {
      method: "POST",
      body: JSON.stringify(payload),
    }, 300_000);
  },

  resolveEditorPreviewMediaSource: (payload: EditorPreviewMediaRequest, options?: {
    signal?: AbortSignal; onProgress?: (progress: EditorPreviewProgress) => void;
  }) => {
    const stream = Boolean(options?.onProgress);
    return request<EditorPreviewMediaResponse>(`/editor/preview/media/source${stream ? '/events' : ''}`, {
      method: "POST",
      signal: options?.signal,
      body: JSON.stringify(payload),
    }, stream ? 1_800_000 : 300_000, stream ? response => parsePreviewStream(response, options?.onProgress) : undefined);
  },

  getEditorWaveformPeaks: (payload: EditorPreviewMediaRequest, maxPoints: number, options?: { signal?: AbortSignal }) => {
    const query = new URLSearchParams({ max_points: String(maxPoints) });
    return request<EditorWaveformPeaksResponse>(`/editor/preview/media/waveform?${query}`, {
      method: "POST",
      signal: options?.signal,
      body: JSON.stringify(payload),
    }, 300_000, parseWaveformResponse);
  },

  detectHighlightCandidates: (payload: HighlightDetectionRequest, options?: { signal?: AbortSignal }) => {
    return request<HighlightDetectionResponse>("/editor/highlights/detect", {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }, 300_000);
  },
};
