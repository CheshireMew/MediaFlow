import { useCallback, useEffect } from "react";
import { useTaskDetailDemand } from '../../context/taskDetailsContext';

import type { Task } from "../../types/task";
import { hasCurrentTaskDetails } from "../../services/tasks/taskRuntimeState";
import type { SubtitleSegment } from "../../types/task";
import type {
  TranslatorExecutionMode,
  TranslatorMode,
  TranslatorTaskResult,
} from "../../stores/translatorStore";
import type { NullableExecutionMode } from "../../services/domain";
import {
  findCompletedTranslationTask,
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
  const matchingResult = findCompletedTranslationTask(tasks, sourceFileRef, sourceSegments);
  const matchingActive = findActiveTranslationTask(tasks, sourceFileRef, sourceSegments);
  const detailCandidate = !taskId ? tasks.find(task => {
    if (task.primary_operation !== 'translate' || hasCurrentTaskDetails(task)) return false;
    if (getTranslationTaskMediaRefs(task).sourceSubtitleRef?.path !== sourceFileRef?.path) return false;
    if (task.status === 'pending' || task.status === 'running' || task.status === 'paused') return !matchingActive;
    return task.status === 'completed' && !currentTargetSegments.length && !matchingResult;
  }) : undefined;
  useTaskDetailDemand([taskId, detailCandidate?.id]);
  const applyCompletedTask = useCallback((task: Task) => {
    if (!hasCurrentTaskDetails(task)) return;
    const output = getTranslationTaskOutput(task);
    if (!output || output.segments.length === 0) {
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
  }, [activeTaskModeRef, applyTaskResult, setActiveMode, setExecutionMode, setLocalError, setTaskId]);

  useEffect(() => {
    if (taskId) return;

    const runningTask = findActiveTranslationTask(tasks, sourceFileRef, sourceSegments);
    if (!runningTask) return;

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
    sourceFileRef,
    sourceSegments,
    taskId,
    tasks,
  ]);

  useEffect(() => {
    if (taskId || currentTargetSegments.length > 0 || !tasksSettled) {
      return;
    }

    const completedTask = findCompletedTranslationTask(tasks, sourceFileRef, sourceSegments);
    if (!completedTask) {
      return;
    }
    applyCompletedTask(completedTask);
  }, [applyCompletedTask, currentTargetSegments.length, sourceFileRef, sourceSegments, taskId, tasks, tasksSettled]);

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

  // Do not expose an editable result while an active task is still being
  // identified from the reconnect snapshot or its requested details.
  return Boolean(sourceSegments?.length && (!tasksSettled || matchingActive ||
    detailCandidate && ['pending', 'running', 'paused'].includes(detailCandidate.status)));
}
