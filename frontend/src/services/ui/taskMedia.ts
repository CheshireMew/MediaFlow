import { sameMediaPath } from "./mediaReference";
import { parseSRT } from "../../utils/subtitleParser";
import type { Task } from "../../types/task";
import {
  createNavigationMediaPayload,
  type NavigationPayload,
} from "./navigation";
import {
  getTaskMediaCandidates as buildTaskMediaCandidates,
  getTaskStructuredMediaRefs,
  hasTranscribeStep,
  isVideoExportOperation,
  type MediaDestination,
} from "../tasks/taskMediaResolver";
import type { MediaReference } from "./mediaReference";
import { resolvePreferredMediaPaths } from "./mediaPathResolver";

export function getTaskMediaRefs(task: Task) {
  return getTaskStructuredMediaRefs(task);
}

export function getTaskMediaCandidates(task: Task) {
  return buildTaskMediaCandidates(task);
}

export function hasTaskVideoMedia(task: Task) {
  return (task.artifacts ?? []).some((artifact) => artifact.kind === "video" && artifact.ref.path);
}

export function hasTaskTranscribableMedia(task: Task) {
  return (task.artifacts ?? []).some(
    (artifact) => (artifact.kind === "video" || artifact.kind === "audio") && artifact.ref.path,
  );
}

export function hasTaskSubtitleMedia(task: Task) {
  const candidates = getTaskMediaCandidates(task);
  return candidates.subtitle.some((candidate) => typeof candidate === "string" && candidate.length > 0);
}

export async function resolveTaskMediaPaths(task: Task) {
  return await resolvePreferredMediaPaths(getTaskMediaCandidates(task));
}

export async function resolveTaskOutputPath(task: Task) {
  const target = await resolveTaskRevealTarget(task);
  return target.path;
}

export async function resolveTaskRevealTarget(task: Task) {
  const candidates = getTaskMediaCandidates(task);
  const paths = await resolvePreferredMediaPaths(candidates);
  const path = paths.outputPath
    ?? paths.videoPath
    ?? paths.subtitlePath
    ?? paths.contextPath;
  const resolvedArtifact = path
    ? (task.artifacts ?? []).find((artifact) => sameMediaPath(artifact.ref.path, path))
    : undefined;
  return {
    path,
    usedFallback: Boolean(
      path
      && candidates.output.length > 0
      && resolvedArtifact?.role !== "output",
    ),
  };
}

export async function resolveTaskMediaReferences(task: Task, destination?: MediaDestination): Promise<{
  videoRef: MediaReference | null;
  subtitleRef: MediaReference | null;
  contextRef: MediaReference | null;
  outputRef: MediaReference | null;
}> {
  const paths = await resolvePreferredMediaPaths(buildTaskMediaCandidates(task, destination));
  const artifacts = task.artifacts ?? [];
  const refForPath = (path: string | null) =>
    path ? artifacts.find((artifact) => sameMediaPath(artifact.ref.path, path))?.ref ?? null : null;

  return {
    videoRef: refForPath(paths.videoPath),
    subtitleRef: refForPath(paths.subtitlePath),
    contextRef: refForPath(paths.contextPath),
    outputRef: refForPath(paths.outputPath),
  };
}

export async function resolveTaskNavigationPayload(
  task: Task, destination?: MediaDestination,
): Promise<NavigationPayload> {
  const primaryMedia = await resolveTaskMediaReferences(task, destination);

  // A rendered file is still editable if its source is missing. It may be
  // trimmed or have burned-in captions, so open it on its own timeline.
  const output = primaryMedia.outputRef;
  if (destination === "editor" && !primaryMedia.videoRef && output &&
      task.artifacts?.some(a => a.role === "output" && a.kind === "video" && sameMediaPath(a.ref.path, output.path))) {
    return { ...createNavigationMediaPayload({ videoRef: output }), task_id: task.id };
  }

  const payload = createNavigationMediaPayload({
    videoRef: primaryMedia.videoRef,
    subtitleRef: primaryMedia.subtitleRef,
  });
  if (destination === "editor" || (destination === "transcriber" && hasTranscribeStep(task)) ||
    (destination === "translator" && task.artifacts?.some(a => a.producer_step === "translate"))) {
    payload.task_id = task.id;
  }
  if (destination === "editor" && payload.video_ref &&
      isVideoExportOperation(task.primary_operation)) {
    const detail = task.request_params !== undefined ? task
      : await (await import("../../api/client")).apiClient.getTaskStatus(task.id);
    for (const step of detail.request_params?.steps ?? []) {
      if ("subtitle_snapshot" in step.params && step.params.subtitle_snapshot) {
        const segments = parseSRT(step.params.subtitle_snapshot);
        if (!segments.length) throw new Error("Invalid task subtitle snapshot");
        payload.subtitle_segments = segments;
        payload.subtitle_ref = null;
        break;
      }
    }
  }
  return payload;
}
