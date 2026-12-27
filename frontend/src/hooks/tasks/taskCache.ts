import type { Task } from "../../types/task";

export type TaskStoreApi = {
  getSnapshot: () => Task[];
  getTask: (taskId: string | null | undefined) => Task | null;
  subscribe: (listener: () => void) => () => void;
  retainTaskDetails: (taskId: string) => () => void;
  getRequestedTaskIds: () => ReadonlySet<string>;
  subscribeDetailRequests: (listener: (retryId?: string) => void) => () => void;
  setDetailFailure: (id: string, failed: boolean) => void;
  detailFailed: (id: string) => boolean;
  subscribeDetailStatus: (listener: () => void) => () => void;
  retryDetails: (id: string) => void;
};

export type MutableTaskStore = TaskStoreApi & {
  setTasks: (updater: (previous: Task[]) => Task[]) => void;
};

export function createTaskStore(): MutableTaskStore {
  let tasks: Task[] = [];
  let tasksById = new Map<string, Task>();
  const listeners = new Set<() => void>();
  const detailListeners = new Set<(retryId?: string) => void>();
  const statusListeners = new Set<() => void>();
  const failures = new Set<string>();
  const detailReferences = new Map<string, number>();
  // Keep a small recent set for navigation. Mounted consumers pin their details.
  const recent = new Set<string>();
  function boundDetails(next: Task[]) {
    const present = new Set(next.map(task => task.id));
    for (const id of recent) if (!present.has(id)) recent.delete(id);
    for (const task of next) {
      if (detailReferences.has(task.id) || recent.has(task.id)) continue;
      if (task.result !== undefined || task.request_params !== undefined) recent.add(task.id);
    }
    if (recent.size <= 3) return next;
    const evict = new Set([...recent].slice(0, -3));
    for (const id of evict) recent.delete(id);
    return next.map(task => {
      if (!evict.has(task.id)) return task;
      const summary = { ...task };
      delete summary.request_params;
      delete summary.result;
      delete summary.detail_revision;
      return summary;
    });
  }
  return {
    detailFailed: id => failures.has(id),
    setDetailFailure(id, failed) {
      if (failed === failures.has(id)) return;
      if (failed) failures.add(id);
      else failures.delete(id);
      statusListeners.forEach(listener => listener());
    },
    subscribeDetailStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    retryDetails: id => detailListeners.forEach(listener => listener(id)),
    retainTaskDetails: (taskId) => {
      recent.delete(taskId);
      detailReferences.set(taskId, (detailReferences.get(taskId) ?? 0) + 1);
      detailListeners.forEach(listener => listener());
      return () => {
        const count = (detailReferences.get(taskId) ?? 1) - 1;
        if (count > 0) detailReferences.set(taskId, count);
        else {
          detailReferences.delete(taskId);
          const next = boundDetails(tasks);
          if (next !== tasks) {
            tasks = next;
            tasksById = new Map(tasks.map(task => [task.id, task]));
            listeners.forEach(listener => listener());
          }
        }
        detailListeners.forEach(listener => listener());
      };
    },
    getRequestedTaskIds: () => new Set(detailReferences.keys()),
    subscribeDetailRequests: (listener) => {
      detailListeners.add(listener);
      return () => detailListeners.delete(listener);
    },
    getSnapshot: () => tasks,
    getTask: (taskId) => taskId ? tasksById.get(taskId) ?? null : null,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setTasks: (updater) => {
      const updated = updater(tasks);
      const next = updated === tasks ? tasks : boundDetails(updated);
      if (Object.is(next, tasks)) return;
      tasks = next;
      for (const id of failures) if (!next.some(task => task.id === id)) failures.delete(id);
      tasksById = new Map(next.map((task) => [task.id, task]));
      listeners.forEach((listener) => listener());
    },
  };
}
