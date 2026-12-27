import {
  normalizeMediaReference,
  type MediaReference,
} from "./mediaReference";

const PENDING_MEDIA_KEY = "mediaflow:pending_file";

let pendingDocument: PendingMediaNavigationPayload | null = null;

export interface PendingMediaNavigationPayload {
  task_id?: string;
  subtitle_segments?: import("../../types/task").SubtitleSegment[];
  target?: "editor" | "translator" | "transcriber";
  video_ref?: MediaReference | null;
  subtitle_ref?: MediaReference | null;
}

function normalizePendingMediaNavigationPayload(
  payload: PendingMediaNavigationPayload,
): PendingMediaNavigationPayload {
  const videoRef =
    normalizeMediaReference(payload.video_ref);
  const subtitleRef =
    normalizeMediaReference(payload.subtitle_ref);

  return {
    target: payload.target,
    ...(payload.task_id && { task_id: payload.task_id }),
    ...(payload.subtitle_segments && { subtitle_segments: payload.subtitle_segments }),
    video_ref: videoRef,
    subtitle_ref: subtitleRef,
  };
}

export function writePendingMediaNavigation(
  payload: PendingMediaNavigationPayload,
): void {
  // Large unsaved drafts belong to the current renderer, never to sessionStorage.
  pendingDocument = payload.subtitle_segments ? normalizePendingMediaNavigationPayload(payload) : null;
  if (pendingDocument) {
    sessionStorage.removeItem(PENDING_MEDIA_KEY);
    return;
  }
  sessionStorage.setItem(
    PENDING_MEDIA_KEY,
    JSON.stringify(normalizePendingMediaNavigationPayload(payload)),
  );
}

export function consumePendingMediaNavigation(
  payload?: PendingMediaNavigationPayload | null,
): PendingMediaNavigationPayload | null {
  const candidate = payload ?? readPendingMediaNavigation();
  if (!candidate) {
    return null;
  }
  clearPendingMediaNavigation();
  return candidate;
}

export function readPendingMediaNavigation(): PendingMediaNavigationPayload | null {
  if (pendingDocument) return pendingDocument;
  const raw = sessionStorage.getItem(PENDING_MEDIA_KEY);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as PendingMediaNavigationPayload;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    if (
      (!parsed.video_ref || typeof parsed.video_ref !== "object") &&
      (!parsed.subtitle_ref || typeof parsed.subtitle_ref !== "object")
    ) {
      return null;
    }
    return normalizePendingMediaNavigationPayload(parsed);
  } catch {
    return null;
  }
}

export function clearPendingMediaNavigation(): void {
  pendingDocument = null;
  sessionStorage.removeItem(PENDING_MEDIA_KEY);
}
