import { isTaskActive } from "../../services/tasks/taskRuntimeState";
import { useTranslatorStore } from "../../stores/translatorStore";
import { hasSubtitleText } from "../../utils/subtitleParser";
import { useCallback, useEffect } from "react";
import { useTaskDetailDemand } from '../../context/taskDetailsContext';

import type { Task } from "../../types/task";
import { hasCurrentTaskDetails } from "../../services/tasks/taskRuntimeState";
import type { SubtitleSegment } from "../../types/task";
import type {
  TranslatorExecutionMode,
  TranslatorMode,
  TranslatorResultMode,
  TranslatorTaskResult,
} from "../../stores/translatorStore";
import type { NullableExecutionMode } from "../../services/domain";
import {
  findCompletedTranslationTask,
  matchesTranslationDocument,
  matchesTranslationSource,
  findActiveTranslationTask,
  getTranslationTaskMediaRefs,
  getTranslationTaskMode,
  getTranslationTaskTargetLanguage,
  getTranslationTaskOutput,
  selectTaskById,
} from "../tasks/taskSelectors";
import type { MediaReference } from "../../services/ui/mediaReference";

const MISSING_TRANSLATION_RESULT_ERROR =
  "Translation task completed without a valid translation result";

type UseTranslationTaskSyncParams = {
  tasks: Task[];
  tasksSettled: boolean;
  sourceFileRef: MediaReference | null;
  sourceSegments?: SubtitleSegment[];
  mode: TranslatorMode;
  taskId: string | null;
  currentTargetSegments: SubtitleSegment[];
  resultMode: TranslatorResultMode;
  applyTaskResult: (result: TranslatorTaskResult) => void;
  setTaskId: (id: string | null) => void;
  setLocalError: (error: string | null) => void;
  setExecutionMode: (mode: NullableExecutionMode) => void;
  setSourceFileRef: (reference: MediaReference | null) => void;
  setTargetSubtitleRef: (reference: MediaReference | null) => void;
  setActiveMode: (mode: TranslatorExecutionMode | null) => void;
  activeTaskModeRef: React.MutableRefObject<TranslatorExecutionMode>;
  previousTranslateModeRef: React.MutableRefObject<TranslatorMode>;
};

export function useTranslationTaskSync({
  tasks,
  tasksSettled,
  sourceFileRef,
  sourceSegments,
  mode,
  taskId,
  currentTargetSegments,
  resultMode,
  applyTaskResult,
  setTaskId,
  setLocalError,
  setExecutionMode,
  setSourceFileRef,
  setTargetSubtitleRef,
  setActiveMode,
  activeTaskModeRef,
  previousTranslateModeRef,
}: UseTranslationTaskSyncParams) {
  // A deliberately cleared document already has an edit identity. A fresh placeholder does not.
  const hasTarget = hasSubtitleText(currentTargetSegments) || (resultMode !== null && currentTargetSegments.length > 0);
  const matchingResult = findCompletedTranslationTask(tasks, sourceFileRef, sourceSegments);
  const matchingActive = findActiveTranslationTask(tasks, sourceFileRef, sourceSegments);
  // The newest candidate owns the lookup even if its contents turn out to
  // differ. Evicting older detail must not start a loop of history requests.
  const detailCandidate = !taskId && !useTranslatorStore.getState().originalTarget ? tasks.find(task => {
    if (!matchesTranslationDocument(task, sourceFileRef)) return false;
    if (isTaskActive(task)) return !matchingActive;
    return task.status === 'completed' && !hasTarget && !matchingResult;
  }) : undefined;
  useTaskDetailDemand([taskId, detailCandidate?.id]);
  const applyCompletedTask = useCallback((task: Task) => {
    if (!hasCurrentTaskDetails(task)) return;
    if (sourceSegments?.length && task.request_params && !matchesTranslationSource(task, sourceSegments)) {
      setTaskId(null);
      setActiveMode(null);
      return;
    }
    const output = getTranslationTaskOutput(task);
    if (!output || !hasSubtitleText(output.segments)) {
      setTaskId(task.id);
      setLocalError(MISSING_TRANSLATION_RESULT_ERROR);
      setExecutionMode("task_submission");
      setActiveMode(null);
      return;
    }
    const refs = getTranslationTaskMediaRefs(task);
    applyTaskResult({
      key: `${task.id}:${task.revision ?? 0}`,
      taskId: task.id,
      segments: output.segments,
      ...refs,
      mode: getTranslationTaskMode(task) ?? activeTaskModeRef.current,
      language: getTranslationTaskTargetLanguage(task),
    });
    setExecutionMode("task_submission");
  }, [activeTaskModeRef, applyTaskResult, setActiveMode, setExecutionMode, setLocalError, setTaskId, sourceSegments]);

  useEffect(() => {
    if (taskId) return;

    const runningTask = matchingActive;
    if (!runningTask || useTranslatorStore.getState().originalTarget) return;

    const taskMode = getTranslationTaskMode(runningTask);
    const taskMediaRefs = getTranslationTaskMediaRefs(runningTask);
    if (taskMode === "proofread") {
      previousTranslateModeRef.current = mode;
    }

    activeTaskModeRef.current = taskMode ?? previousTranslateModeRef.current;
    if (taskMediaRefs.sourceSubtitleRef) {
      setSourceFileRef(taskMediaRefs.sourceSubtitleRef);
    }
    setTargetSubtitleRef(taskMediaRefs.targetSubtitleRef);
    setActiveMode(taskMode ?? null);
    setTaskId(runningTask.id);
    setLocalError(null);
    setExecutionMode("task_submission");
  }, [
    activeTaskModeRef,
    mode,
    previousTranslateModeRef,
    setActiveMode,
    setLocalError,
    setExecutionMode,
    setSourceFileRef,
    setTaskId,
    setTargetSubtitleRef,
    matchingActive,
    taskId,
  ]);

  useEffect(() => {
    if (taskId || hasTarget || !tasksSettled || useTranslatorStore.getState().originalTarget) {
      return;
    }

    const completedTask = matchingResult;
    if (!completedTask) {
      return;
    }
    applyCompletedTask(completedTask);
  }, [applyCompletedTask, hasTarget, matchingResult, taskId, tasksSettled]);

  useEffect(() => {
    if (!taskId) return;

    const task = selectTaskById(tasks, taskId);
    if (!task) {
      if (tasksSettled) {
        setActiveMode(null);
        setExecutionMode(null);
        setTaskId(null);
        setLocalError(null);
      }
      return;
    }

    const taskMode = getTranslationTaskMode(task);
    if (taskMode) {
      activeTaskModeRef.current = taskMode;
    }

    if (task.status === "running" || task.status === "pending") {
      setLocalError(null);
      setExecutionMode("task_submission");
      return;
    }

    if (task.status === "paused") {
      setExecutionMode("task_submission");
      return;
    }

    if (task.status === "completed") {
      applyCompletedTask(task);
      return;
    }

    if (task.status === "failed" || task.status === "cancelled") {
      setLocalError(null);
      setActiveMode(null);
      setExecutionMode("task_submission");
    }
  }, [activeTaskModeRef, applyCompletedTask, tasksSettled, setActiveMode, setLocalError,
    setExecutionMode, setTaskId, taskId, tasks]);

  // Only a matching live task locks editing. An unreachable backend cannot
  // take ownership of a local draft. Manual edits detach stale bindings.
  return Boolean(tasksSettled && sourceSegments?.length && (matchingActive ||
    detailCandidate && detailCandidate.request_params === undefined &&
      ['pending', 'running', 'paused'].includes(detailCandidate.status)));

}
