import { STEP_OPERATIONS } from "../../contracts/generatedTaskCatalog";
import { sameSubtitleSource } from "../../utils/subtitleSource";
import type { PipelineRequest } from "../../types/api";
import type { TranslationOutput } from "../../types/generatedApi";
import type { SubtitleSegment, Task } from "../../types/task";
import type { TranscribeResult } from "../../types/transcriber";
import type { TranslatorExecutionMode } from "../../stores/translatorStore";
import { isTranslationTargetLanguage } from "../../services/domain";
import type { DownloadHistoryItem } from "../../stores/downloaderStore";
import {
  hasTaskStep,
  hasTranscribeStep,
  resolveTranscribeTaskMedia,
  resolveTranslationTaskMedia,
} from "../../services/tasks/taskMediaResolver";
import {
  type MediaReference,
  sameMediaPath,
  matchesRecordedMedia,
} from "../../services/ui/mediaReference";
import {
  isTaskActive,
  hasCurrentTaskDetails,
} from "../../services/tasks/taskRuntimeState";

export const isTranslatorMode = (value: unknown): value is TranslatorExecutionMode =>
  value === "standard" || value === "intelligent" || value === "proofread";

export const getTranslationTaskMode = (task: Task): TranslatorExecutionMode | null => {
  const steps = (task.request_params as PipelineRequest | undefined)?.steps;
  const rawMode = steps?.find((step) => step.step_name === "translate")?.params
    ? (steps.find((step) => step.step_name === "translate")?.params as { mode?: unknown }).mode
    : undefined;
  const mode = rawMode ?? task.result?.outputs?.translation?.mode;
  return isTranslatorMode(mode) ? mode : null;
};

export const getTranslationTaskTargetLanguage = (task: Task) => {
  const outputLanguage = task.result?.outputs?.translation?.language;
  if (isTranslationTargetLanguage(outputLanguage)) return outputLanguage;
  const step = task.request_params?.steps.find(step => step.step_name === "translate");
  const requested = step?.step_name === "translate" ? step.params.target_language : null;
  return isTranslationTargetLanguage(requested) ? requested : null;
};

export const getTranslationTaskOutput = (task: Task): TranslationOutput | null =>
  task.result?.outputs?.translation ?? null;

export const getTranslationTaskSegments = (task: Task): SubtitleSegment[] =>
  getTranslationTaskOutput(task)?.segments ?? [];

export const getTranslationTaskMediaRefs = (task: Task) => {
  const { sourceSubtitleRef, targetSubtitleRef } = resolveTranslationTaskMedia(task);
  return {
    sourceSubtitleRef,
    targetSubtitleRef,
  };
};

export const selectTaskById = (
  tasks: Task[],
  taskId: string | null | undefined,
): Task | null => {
  if (!taskId) return null;
  return tasks.find((task) => task.id === taskId) ?? null;
};

export const isDownloadTask = (task: Task): boolean => {
  return task.primary_operation === STEP_OPERATIONS.download;
};

export const getDownloadTaskUrl = (task: Task): string | null => {
  const steps = (task.request_params as PipelineRequest | undefined)?.steps;
  if (!Array.isArray(steps)) return null;

  const downloadStep = steps.find((step) => step.step_name === "download");
  const params = downloadStep?.params as Record<string, unknown> | undefined;
  return typeof params?.url === "string" ? params.url : null;
};

export type DownloadTaskEntry = DownloadHistoryItem & {
  task: Task | null;
};

export const buildDownloadTaskEntries = (
  tasks: Task[],
  history: DownloadHistoryItem[],
): DownloadTaskEntry[] =>
  history.map((item) => ({
    ...item,
    task:
      selectTaskById(tasks, item.id) ??
      tasks.find((task) => isDownloadTask(task) && getDownloadTaskUrl(task) === item.url) ??
      null,
  }));

export const getActiveDownloadTasks = (tasks: Task[]): Task[] =>
  tasks.filter(
    (task) =>
      isDownloadTask(task) &&
      isTaskActive(task),
  );

export function matchesTranslationDocument(task: Task, file: MediaReference | null) {
  return hasTaskStep(task, "translate") &&
    sameMediaPath(file?.path, getTranslationTaskMediaRefs(task).sourceSubtitleRef?.path);
}

function findTranslationTask(
  tasks: Task[],
  file: MediaReference | null,
  segments: SubtitleSegment[] | undefined,
  accept: (task: Task) => boolean,
) {
  return tasks.find(task =>
    accept(task) && matchesTranslationDocument(task, file) && matchesTranslationSource(task, segments));
}

export const findActiveTranslationTask = (
  tasks: Task[],
  sourceFileRef: MediaReference | null,
  sourceSegments?: SubtitleSegment[],
): Task | undefined =>
  findTranslationTask(tasks, sourceFileRef, sourceSegments, isTaskActive);

export const findCompletedTranslationTask = (
  tasks: Task[],
  sourceFileRef: MediaReference | null,
  sourceSegments?: SubtitleSegment[],
): Task | undefined =>
  findTranslationTask(tasks, sourceFileRef, sourceSegments,
    task => task.status === "completed" && hasCurrentTaskDetails(task));

export function matchesTranslationSource(task: Task, current?: SubtitleSegment[]) {
  if (current === undefined) return true;
  const step = task.request_params?.steps.find((item) => item.step_name === "translate");
  if (!step || step.step_name !== "translate") return false;
  const submitted = step.params.segments?.length ? step.params.segments : task.result?.outputs?.transcription?.segments;
  return !!submitted && sameSubtitleSource(submitted, current);
}

export const findActiveTranscribeTask = (
  tasks: Task[],
  fileRef: MediaReference | null,
): Task | undefined =>
  tasks.find((task) => {
    if (!isTaskActive(task)) return false;
    if (!hasTranscribeStep(task)) return false;

    return matchesRecordedMedia(fileRef, resolveTranscribeTaskMedia(task).sourceMediaRef, task.created_at);
  });

export const findCompletedTranscribeTask = (
  tasks: Task[],
  fileRef: MediaReference | null,
  requireDetails = true,
): Task | undefined =>
  tasks.find((task) => {
    if (task.status !== "completed") return false;
    if (requireDetails && !hasCurrentTaskDetails(task)) return false;
    if (!hasTranscribeStep(task)) return false;

    return matchesRecordedMedia(fileRef, resolveTranscribeTaskMedia(task).sourceMediaRef, task.created_at);
  });

export const mapTaskToTranscribeResult = (
  task: Task,
  fileRef: MediaReference | null,
): TranscribeResult | null => {
  if (!task.result) return null;

  const transcription = task.result.outputs?.transcription;
  if (!transcription) return null;
  const transcribeMediaRefs = resolveTranscribeTaskMedia(task);
  if (fileRef && transcribeMediaRefs.sourceMediaRef &&
    !matchesRecordedMedia(fileRef, transcribeMediaRefs.sourceMediaRef, task.created_at)) return null;
  const subtitleRef = transcribeMediaRefs.subtitleRef;
  const videoRef = transcribeMediaRefs.sourceMediaRef ?? fileRef;

  return {
    segments: transcription.segments,
    text: transcription.text,
    language: transcription.language,
    video_ref: videoRef,
    subtitle_ref: subtitleRef,
  };
};
