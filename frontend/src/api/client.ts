import { mediaEndpoints } from "./mediaEndpoints";
import { taskEndpoints } from "./taskEndpoints";
import { settingsEndpoints } from "./settingsEndpoints";
import { editorEndpoints } from "./editorEndpoints";

export { ApiError, isApiError } from "./errors";

// Re-export all API types for consumers
export type {
  TaskCountActionResponse,
  TaskDeleteActionResponse,
  TaskStatusActionResponse,
  TaskResponse,
  PipelineStep,
  PipelineRequest,
  PlaylistItem,
  AnalyzeResult,
  ElectronCookie,
  CookieStatusResponse,
  GlossaryTerm,
  GlossaryDeleteResponse,
  LLMProvider,
  UserSettings,
  UserPreferencesPatch,
  UiStatePatch,
  ActiveProviderResponse,
  ProviderConnectionRequest,
  ProviderConnectionResponse,
  ToolUpdateResponse,
  FasterWhisperCliInstallResponse,
  FasterWhisperCliPrewarmRequest,
  FasterWhisperCliPrewarmResponse,
  CudaReadinessResponse,
  EditorPreviewMediaRequest,
  EditorPreviewMediaResponse,
  EditorWaveformPeaksResponse,
  HighlightDetectionRequest,
  HighlightDetectionResponse,
  ClipExportRequest,
  ImagePreviewResponse,
  MediaExportTimelineRequest,
  MediaExportTimelineResponse,
  SynthesizeOptions,
  TranscribeSegmentRequest,
  TranscribeSegmentResponse,
  TranslationRequest,
  ImmediateTranslationResponse,
} from "../types/api";

export const apiClient = {
  ...mediaEndpoints,
  ...taskEndpoints,
  ...settingsEndpoints,
  ...editorEndpoints,
};
