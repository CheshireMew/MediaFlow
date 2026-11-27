import {
  getTaskQueueState,
  isRuntimeTaskActive,
  isRuntimeTaskRunning,
} from "../../contracts/runtimeContracts";
import type { Task } from "../../types/task";

export function isTaskActive(task: Task) {
  return isRuntimeTaskActive(task.status);
}

export function hasCurrentTaskDetails(task: Task) {
  return task.detail_revision === undefined
    ? task.result !== undefined
    : task.detail_revision >= (task.revision ?? 0);
}

export function isTaskQueued(task: Task) {
  return task.queue_state === "queued" || getTaskQueueState(task.status) === "queued";
}

export function isTaskRunning(task: Task) {
  return task.queue_state === "running" || isRuntimeTaskRunning(task.status);
}

export function canRetryTask(task: Task) {
  return task.status === "failed"
    && task.type === "pipeline"
    && (task.can_retry ?? (Array.isArray(task.request_params?.steps)
      && task.request_params.steps.length > 0));
}
