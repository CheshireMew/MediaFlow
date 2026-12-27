import { request } from "./http";
import type { ApiOperations, TaskBulkDeleteResponse, TaskQueueSummary } from "../types/generatedApi";
import type { TaskDetail, TaskSummary } from "../types/task";
import type {
  TaskCountActionResponse,
  TaskDeleteActionResponse,
  TaskStatusActionResponse,
  TaskResponse,
  PipelineRequest,
} from "../types/api";

export const taskEndpoints = {
  getTaskStatus: (taskId: string) => {
    return request<ApiOperations["get_task_api_v1_tasks__task_id__get"]["response"]>(`/tasks/${taskId}`)
      .then((task) => task as TaskDetail);
  },

  getQueueSummary: () => request<TaskQueueSummary>("/tasks/queue/summary"),

  listTasks: (onStream?: (id: string) => void) => {
    return request<ApiOperations["list_tasks_api_v1_tasks__get"]["response"]>("/tasks/", {}, 15_000, async response => {
      const stream = response.headers?.get?.("X-Task-Stream");
      if (stream) onStream?.(stream);
      return response.json();
    })
      .then((tasks) => tasks as TaskSummary[]);
  },

  runPipeline: (req: PipelineRequest) => {
    return request<TaskResponse>("/pipeline/run", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  pauseAllTasks: () => {
    return request<TaskCountActionResponse>("/tasks/pause-all", { method: "POST" });
  },

  pauseTask: (taskId: string) => {
    return request<TaskStatusActionResponse>(`/tasks/${taskId}/pause`, {
      method: "POST",
    });
  },

  resumeTask: (taskId: string) => {
    return request<TaskStatusActionResponse>(`/tasks/${taskId}/resume`, {
      method: "POST",
    });
  },

  retryTask: (taskId: string) => {
    return request<TaskResponse>(`/tasks/${taskId}/retry`, {
      method: "POST",
    });
  },

  deleteTask: (taskId: string) => {
    return request<TaskDeleteActionResponse>(`/tasks/${taskId}`, {
      method: "DELETE",
    });
  },

  deleteAllTasks: () => {
    return request<TaskBulkDeleteResponse>("/tasks/", { method: "DELETE" });
  },
};
