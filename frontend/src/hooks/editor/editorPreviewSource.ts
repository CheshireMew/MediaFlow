import { editorService, isDesktopRuntime } from "../../services/domain";
import {
  type MediaReference,
} from "../../services/ui/mediaReference";
import { pathToFileURL } from "./editorFileHelpers";

export async function resolveEditorPreviewMediaUrl(
  video: MediaReference,
  options?: { signal?: AbortSignal; onProgress?: (progress: import('../../types/generatedApi').EditorPreviewProgress) => void },
): Promise<string> {
  const videoPath = video.path;
  if (!isDesktopRuntime()) {
    return pathToFileURL(videoPath);
  }

  const preview = await editorService.resolvePreviewMediaSource({ video_ref: video }, options);
  return pathToFileURL(preview.media_ref.path);
}
