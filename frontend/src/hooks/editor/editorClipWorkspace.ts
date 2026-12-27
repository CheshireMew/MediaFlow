import type { ClipExportSegment } from "../../types/api";
import type { ClipCandidate, SubtitleSegment, Task } from "../../types/task";

export {
  createEditorClipWorkspaceState,
  editorClipWorkspaceReducer,
  type ClipExportScope,
  type EditorClipWorkspaceState,
  type EditorClipWorkspaceAction,
} from "../../stores/editorClipState";

export function getSelectedClipSegments(
  candidates: ClipCandidate[],
): ClipExportSegment[] {
  return candidates
    .filter((candidate) => candidate.selected)
    .map((candidate) => ({
      id: candidate.id,
      start: candidate.start,
      end: candidate.end,
      title: candidate.title,
    }));
}

export function getClipTimelineRegions(
  candidates: ClipCandidate[],
): SubtitleSegment[] {
  return candidates.map((candidate) => ({
    id: candidate.id,
    start: candidate.start,
    end: candidate.end,
    text: candidate.title || candidate.reason || "",
  }));
}

export function resolveManualClipRange(
  currentTime: number,
  duration: number,
  defaultDuration = 15,
): { start: number; end: number } | null {
  if (!Number.isFinite(duration) || duration <= 0) return null;

  const playhead = Number.isFinite(currentTime) ? currentTime : 0;
  let start = Math.max(0, Math.min(playhead, duration));
  const end = Math.min(duration, start + defaultDuration);
  if (end - start < 1) {
    start = Math.max(0, end - defaultDuration);
  }
  if (end <= start) return null;
  return {
    start: Number(start.toFixed(3)),
    end: Number(end.toFixed(3)),
  };
}

export function countClipExportOutputs(task: Pick<Task, "artifacts">): number {
  return task.artifacts?.filter(
    (artifact) => artifact.kind === "video" && artifact.role === "output",
  ).length ?? 0;
}
