import { STEP_OPERATIONS, type PipelineStepName } from "../../contracts/generatedTaskCatalog";
import { sameMediaPath } from "../ui/mediaReference";
import type { Task, TaskArtifact } from "../../types/task";
import type { MediaReference } from "../ui/mediaReference";

const artifactsOf = (task: Task): TaskArtifact[] => task.artifacts ?? [];

export function hasTaskStep(task: Task, step: PipelineStepName) {
  return task.primary_operation === STEP_OPERATIONS[step] ||
    artifactsOf(task).some(artifact => artifact.producer_step === step);
}

export function isVideoExportOperation(operation: Task["primary_operation"]) {
  return operation === STEP_OPERATIONS.synthesize || operation === STEP_OPERATIONS.clip_export
    || operation === "synthesize"; // Legacy local history
}

function isVideoExportTask(task: Task) {
  return isVideoExportOperation(task.primary_operation)
    || artifactsOf(task).some(a => a.producer_step === "synthesize" || a.producer_step === "clip_export");
}

const firstArtifactRef = (
  task: Task,
  predicate: (artifact: TaskArtifact) => boolean,
): MediaReference | null => artifactsOf(task).find(predicate)?.ref ?? null;

const firstSortedArtifactRef = (
  task: Task,
  predicate: (artifact: TaskArtifact) => boolean,
): MediaReference | null => sortedArtifacts(task, predicate)[0]?.ref ?? null;

const artifactPaths = (
  task: Task,
  predicate: (artifact: TaskArtifact) => boolean,
) =>
  sortedArtifacts(task, predicate)
    .map((artifact) => artifact.ref.path);

const producerPriority = (item: TaskArtifact) => {
  if (item.role !== "output") return 0;
  switch (item.producer_step) {
    case "synthesize": case "clip_export": return 0;
    case "translate": return 1;
    case "transcribe": return 2;
    case "download": return 3;
    default: return 4;
  }
};

const sortedArtifacts = (
  task: Task,
  predicate: (artifact: TaskArtifact) => boolean,
) =>
  artifactsOf(task)
    .filter(predicate)
    .sort(
      (left, right) =>
        rolePriority(left.role) - rolePriority(right.role) ||
        producerPriority(left) - producerPriority(right) ||
        outputKindPriority(task, left) - outputKindPriority(task, right),
    );

const rolePriority = (role: TaskArtifact["role"]) => {
  switch (role) {
    case "output":
      return 0;
    case "input":
      return 1;
    case "context":
      return 2;
    default:
      return 3;
  }
};

const outputKindPriority = (task: Task, artifact: TaskArtifact) => {
  if (artifact.role !== "output") {
    return fallbackKindPriority(artifact.kind);
  }

  if (isVideoExportOperation(task.primary_operation)) {
    return artifact.kind === "video" ? 0 : fallbackKindPriority(artifact.kind) + 1;
  }
  switch (task.primary_operation) {
    case STEP_OPERATIONS.transcribe:
    case STEP_OPERATIONS.translate:
      return artifact.kind === "subtitle" ? 0 : fallbackKindPriority(artifact.kind) + 1;
    case STEP_OPERATIONS.download:
      if (artifact.kind === "video") return 0;
      if (artifact.kind === "audio") return 1;
      return fallbackKindPriority(artifact.kind) + 1;
    default:
      return fallbackKindPriority(artifact.kind);
  }
};

const fallbackKindPriority = (kind: TaskArtifact["kind"]) => {
  switch (kind) {
    case "video":
      return 0;
    case "audio":
      return 1;
    case "subtitle":
      return 2;
    case "image":
      return 3;
    default:
      return 4;
  }
};

export function getTaskStructuredMediaRefs(task: Task) {
  return {
    videoRef:
      firstSortedArtifactRef(task, (artifact) => artifact.kind === "video" && artifact.role === "output") ??
      firstArtifactRef(task, (artifact) => artifact.kind === "video" && artifact.role === "input"),
    subtitleRef:
      firstSortedArtifactRef(task, (artifact) => artifact.kind === "subtitle" && artifact.role === "output") ??
      firstArtifactRef(task, (artifact) => artifact.kind === "subtitle" && artifact.role === "input"),
    contextRef:
      firstArtifactRef(task, (artifact) => artifact.role === "context"),
    outputRef:
      firstSortedArtifactRef(task, (artifact) => artifact.role === "output"),
  };
}

export type MediaDestination = "transcriber" | "translator" | "editor";

export function getTaskMediaCandidates(task: Task, destination?: MediaDestination) {
  const candidates = {
    video: artifactPaths(task, (artifact) => artifact.kind === "video" || artifact.kind === "audio"),
    subtitle: artifactPaths(task, (artifact) => artifact.kind === "subtitle"),
    context: artifactPaths(task, (artifact) => artifact.role === "context"),
    output: artifactPaths(task, (artifact) => artifact.role === "output"),
  };
  if (destination === "editor") {
    // Editing is on the source timeline. Never pair a trimmed or burned video
    // with a subtitle authored for its parent.
    if (isVideoExportTask(task)) {
      candidates.video = artifactPaths(task, a => a.kind === "video" &&
        (a.role === "input" || a.producer_step === "download"));
    }
  }
  if (destination === "transcriber" || destination === "translator") {
    const media = resolveTranscribeTaskMedia(task);
    const source = resolveTranslationTaskMedia(task).sourceSubtitleRef;
    const prefer = (ref: MediaReference | null, paths: string[]) =>
      ref ? [ref.path, ...paths.filter(path => !sameMediaPath(path, ref.path))] : paths;
    candidates.video = prefer(media.sourceMediaRef, candidates.video);
    candidates.subtitle = prefer(destination === "translator" ? source : media.subtitleRef, candidates.subtitle);
  }
  return candidates;
}

export function resolvePrimaryTaskMedia(task: Task) {
  const structuredRefs = getTaskStructuredMediaRefs(task);

  return {
    videoRef: structuredRefs.videoRef,
    subtitleRef:
      structuredRefs.subtitleRef,
    contextRef: structuredRefs.contextRef,
    outputRef: structuredRefs.outputRef,
  };
}

export function resolveTranslationTaskMedia(task: Task) {
  const sourceSubtitleRef =
    firstArtifactRef(task, artifact => artifact.kind === "subtitle" && artifact.producer_step === "transcribe") ??
    firstArtifactRef(task, (artifact) => artifact.kind === "subtitle" && artifact.role === "context") ??
    firstArtifactRef(task, (artifact) => artifact.kind === "subtitle" && artifact.role === "input");

  const targetSubtitleRef = firstSortedArtifactRef(task, artifact =>
    artifact.kind === "subtitle" && artifact.role === "output" && (!artifact.producer_step || artifact.producer_step === "translate"));

  return {
    sourceSubtitleRef,
    targetSubtitleRef,
  };
}

export function hasTranscribeStep(task: Task): boolean {
  return hasTaskStep(task, "transcribe");
}

export function resolveTranscribeTaskMedia(task: Task) {
  const sourceMediaRef =
    firstArtifactRef(task, a => (a.kind === "video" || a.kind === "audio") && a.producer_step === "download") ??
    firstArtifactRef(task, (artifact) => artifact.kind === "video" && artifact.role === "input") ??
    firstArtifactRef(task, (artifact) => artifact.kind === "audio" && artifact.role === "input") ??
    firstSortedArtifactRef(task, (artifact) => artifact.kind === "video" && artifact.role === "output") ??
    firstArtifactRef(task, (artifact) => artifact.kind === "audio" && artifact.role === "output");
  const subtitleRef = firstArtifactRef(task, a => a.kind === "subtitle" && a.producer_step === "transcribe") ??
    firstSortedArtifactRef(task, (artifact) => artifact.kind === "subtitle" && artifact.role === "output");

  return {
    sourceMediaRef,
    subtitleRef,
    sourceCandidates: sourceMediaRef?.path ? [sourceMediaRef.path] : [],
  };
}
