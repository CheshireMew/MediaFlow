import { useEffect } from "react";
import { useTaskDetailDemand } from '../../context/taskDetailsContext';

import type { Task } from "../../types/task";
import { hasCurrentTaskDetails } from "../../services/tasks/taskRuntimeState";
import type { TranscribeResult } from "../../types/transcriber";
import type { NullableExecutionMode } from "../../services/domain";
import {
  findCompletedTranscribeTask,
  findActiveTranscribeTask,
  mapTaskToTranscribeResult,
  selectTaskById,
} from "../tasks/taskSelectors";

type UseTranscriberTaskSyncParams = {
  tasks: Task[];
  tasksSettled: boolean;
  currentTranscriptionTaskId: string | null;
  fileRef: NonNullable<TranscribeResult["video_ref"]> | null;
  currentResult: TranscribeResult | null;
  setCurrentTranscriptionTaskId: (taskId: string | null) => void;
  setResult: (result: TranscribeResult | null) => void;
  setExecutionMode: (mode: NullableExecutionMode) => void;
};

export function useTranscriberTaskSync({
  tasks,
  tasksSettled,
  currentTranscriptionTaskId,
  fileRef,
  currentResult,
  setCurrentTranscriptionTaskId,
  setResult,
  setExecutionMode,
}: UseTranscriberTaskSyncParams) {
  const recoveryTask = !currentTranscriptionTaskId && !currentResult
    ? findCompletedTranscribeTask(tasks, fileRef, false) : undefined;
  useTaskDetailDemand([currentTranscriptionTaskId, recoveryTask?.id]);
  useEffect(() => {
    if (currentTranscriptionTaskId) return;
    const runningTask = findActiveTranscribeTask(tasks, fileRef);
    if (runningTask) {
      setExecutionMode("task_submission");
      setCurrentTranscriptionTaskId(runningTask.id);
    }
  }, [tasks, currentTranscriptionTaskId, fileRef, setCurrentTranscriptionTaskId, setExecutionMode]);

  useEffect(() => {
    if (currentTranscriptionTaskId || currentResult || !tasksSettled) {
      return;
    }

    const completedTask = findCompletedTranscribeTask(tasks, fileRef);
    if (!completedTask) {
      return;
    }

    const mappedResult = mapTaskToTranscribeResult(completedTask, fileRef);
    if (mappedResult) {
      setResult(mappedResult);
    }
  }, [tasks, tasksSettled, currentTranscriptionTaskId, currentResult, fileRef, setResult]);

  useEffect(() => {
    if (!currentTranscriptionTaskId) return;

    const task = selectTaskById(tasks, currentTranscriptionTaskId);
    if (task) {
      if (task.status === "completed") {
        if (!hasCurrentTaskDetails(task)) return;
        const mappedResult = mapTaskToTranscribeResult(task, fileRef);
        if (mappedResult) {
          setResult(mappedResult);
        }
        setExecutionMode("task_submission");
        setCurrentTranscriptionTaskId(null);
      } else if (task.status === "failed" || task.status === "cancelled") {
        setExecutionMode("task_submission");
      }
    } else if (tasksSettled) {
      setExecutionMode(null);
      setCurrentTranscriptionTaskId(null);
    }
  }, [tasks, currentTranscriptionTaskId, tasksSettled, fileRef, setCurrentTranscriptionTaskId, setExecutionMode, setResult]);
}
