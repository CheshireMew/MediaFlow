import { useCallback, useRef, useState, useSyncExternalStore } from "react";

import type { Task } from "../../types/task";
import { normalizeTaskForRenderer } from "../../context/taskSources/shared";

export type TaskSocketMessage =
  | { type: "snapshot"; tasks: Task[]; stream_id: string; sequence: number }
  | { type: "update"; task: Task; stream_id: string; sequence: number }
  | { type: "queue_positions"; positions: Record<string, number>; stream_id: string; sequence: number }
  | { type: "delete"; task_id: string; revision: number; stream_id: string; sequence: number }
  | { type: "merge"; tasks: Task[] }
  | { type: "history"; tasks: Task[]; knownRevisions: Record<string, number> }
  | { type: "merge_one"; task: Task };

export function isTaskSocketMessage(value: unknown): value is Extract<
  TaskSocketMessage,
  { sequence: number }
> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const message = value as Record<string, unknown>;
  if (
    typeof message.stream_id !== "string" ||
    typeof message.sequence !== "number" ||
    !Number.isSafeInteger(message.sequence) ||
    message.sequence < 1
  ) {
    return false;
  }
  if (message.type === "snapshot") {
    return Array.isArray(message.tasks);
  }
  if (message.type === "update") {
    return Boolean(message.task && typeof message.task === "object");
  }
  if (message.type === "queue_positions") {
    if (!message.positions || typeof message.positions !== "object" || Array.isArray(message.positions)) {
      return false;
    }
    return Object.values(message.positions).every(
      (position) =>
        typeof position === "number"
        && Number.isSafeInteger(position)
        && position >= 1,
    );
  }
  if (message.type === "delete") {
    return (
      typeof message.task_id === "string" &&
      typeof message.revision === "number" &&
      Number.isSafeInteger(message.revision) &&
      message.revision >= 0
    );
  }
  return false;
}

function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => b.created_at - a.created_at);
}

function mergeTaskDetail(existing: Task | undefined, incoming: Task): Task {
  if (!existing) return incoming;
  const existingRevision = existing.revision ?? 0;
  const incomingRevision = incoming.revision ?? 0;
  if (incomingRevision < existingRevision) return existing;
  if (incomingRevision === existingRevision) {
    const addsRequestParams =
      existing.request_params === undefined && incoming.request_params !== undefined;
    const addsResult = existing.result === undefined && incoming.result !== undefined;
    const addsDetailRevision = (incoming.detail_revision ?? -1) > (existing.detail_revision ?? -1);
    if (!addsRequestParams && !addsResult && !addsDetailRevision) {
      return existing;
    }
  }
  return {
    ...existing,
    ...incoming,
    request_params:
      incoming.request_params === undefined
        ? existing.request_params
        : incoming.request_params,
    result: incoming.result === undefined ? existing.result : incoming.result,
  };
}

export type TaskStoreApi = {
  getSnapshot: () => Task[];
  getTask: (taskId: string | null | undefined) => Task | null;
  subscribe: (listener: () => void) => () => void;
  retainTaskDetails: (taskId: string) => () => void;
  getRequestedTaskIds: () => ReadonlySet<string>;
  subscribeDetailRequests: (listener: () => void) => () => void;
};

type MutableTaskStore = TaskStoreApi & {
  setTasks: (updater: (previous: Task[]) => Task[]) => void;
};

function createTaskStore(): MutableTaskStore {
  let tasks: Task[] = [];
  let tasksById = new Map<string, Task>();
  const listeners = new Set<() => void>();
  const detailListeners = new Set<() => void>();
  const detailReferences = new Map<string, number>();
  return {
    retainTaskDetails: (taskId) => {
      detailReferences.set(taskId, (detailReferences.get(taskId) ?? 0) + 1);
      detailListeners.forEach(listener => listener());
      return () => {
        const count = (detailReferences.get(taskId) ?? 1) - 1;
        if (count > 0) detailReferences.set(taskId, count);
        else detailReferences.delete(taskId);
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
      const next = updater(tasks);
      if (Object.is(next, tasks)) return;
      tasks = next;
      tasksById = new Map(next.map((task) => [task.id, task]));
      listeners.forEach((listener) => listener());
    },
  };
}

export function useTaskStore() {
  const [store] = useState(createTaskStore);
  const tasks = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const setTasks = useCallback(
    (updater: (previous: Task[]) => Task[]) => store.setTasks(updater),
    [store],
  );
  const streamIdRef = useRef<string | null>(null);
  const sequenceRef = useRef(0);
  const tombstoneRevisionsRef = useRef(new Map<string, number>());
  const retiredStreamsRef = useRef(new Set<string>());

  const recordTombstone = useCallback((taskId: string, revision: number) => {
    const knownRevision = tombstoneRevisionsRef.current.get(taskId) ?? -1;
    if (revision > knownRevision) {
      tombstoneRevisionsRef.current.set(taskId, revision);
    }
  }, []);

  const acceptSocketMessage = useCallback((message: Extract<TaskSocketMessage, { sequence: number }>) => {
    if (retiredStreamsRef.current.has(message.stream_id)) return false;
    if (streamIdRef.current !== message.stream_id) {
      if (streamIdRef.current) retiredStreamsRef.current.add(streamIdRef.current);
      streamIdRef.current = message.stream_id;
      sequenceRef.current = 0;
    }
    if (message.sequence <= sequenceRef.current) {
      return false;
    }
    sequenceRef.current = message.sequence;
    return true;
  }, []);

  const mergeTasks = useCallback((incoming: Task[], source: string) => {
    const normalized = incoming
      .map((task) => normalizeTaskForRenderer(
        task.result !== undefined && task.request_params !== undefined
          ? { ...task, detail_revision: task.revision ?? 0 } : task,
        source,
      ))
      .filter((task): task is Task => task !== null);
    setTasks((previous) => {
      const next = [...previous];
      const indexById = new Map(previous.map((task, index) => [task.id, index]));
      let changed = false;
      let added = false;
      normalized.forEach((task) => {
        const revision = task.revision ?? 0;
        const tombstoneRevision = tombstoneRevisionsRef.current.get(task.id) ?? -1;
        const existingIndex = indexById.get(task.id);
        const existing = existingIndex === undefined ? undefined : next[existingIndex];
        const existingRevision = existing?.revision ?? -1;
        if (revision > tombstoneRevision && revision >= existingRevision) {
          if (existingIndex === undefined) {
            indexById.set(task.id, next.length);
            next.push(task);
            added = true;
            changed = true;
          } else {
            const merged = mergeTaskDetail(existing, task);
            if (!Object.is(existing, merged)) {
              next[existingIndex] = merged;
              changed = true;
            }
          }
        }
      });
      if (!changed) return previous;
      return added ? sortTasks(next) : next;
    });
  }, [setTasks]);

  const applyMessage = useCallback((message: TaskSocketMessage) => {
    if ("sequence" in message && !acceptSocketMessage(message)) {
      return;
    }

    if (message.type === "snapshot") {
      // Runtime snapshots omit historical records. Absence is resolved by the
      // history endpoint or an explicit delete, never by an older projection.
      mergeTasks(message.tasks, "event:snapshot");
      return;
    }

    if (message.type === "update" || message.type === "merge_one") {
      mergeTasks([message.task], message.type === "update" ? "event:update" : "http:task");
      return;
    }

    if (message.type === "queue_positions") {
      setTasks((previous) => {
        let changed = false;
        const next = previous.map((task) => {
          if (task.queue_state !== "queued") {
            return task;
          }
          const queuePosition = message.positions[task.id] ?? null;
          if (task.queue_position === queuePosition) {
            return task;
          }
          changed = true;
          return { ...task, queue_position: queuePosition };
        });
        return changed ? next : previous;
      });
      return;
    }

    if (message.type === "merge" || message.type === "history") {
      if (message.type === "history") {
        const ids = new Set(message.tasks.map((task) => task.id));
        setTasks((previous) => previous.filter((task) => {
          const known = message.knownRevisions[task.id];
          if (ids.has(task.id) || known === undefined || (task.revision ?? 0) > known) return true;
          recordTombstone(task.id, known + 1);
          return false;
        }));
      }
      mergeTasks(message.tasks, "http:history");
      return;
    }

    const knownRevision = tombstoneRevisionsRef.current.get(message.task_id) ?? -1;
    const currentRevision = store.getTask(message.task_id)?.revision ?? -1;
    if (message.revision < knownRevision || message.revision < currentRevision) {
      return;
    }
    tombstoneRevisionsRef.current.set(message.task_id, message.revision);
    setTasks((prev) => prev.filter((task) => task.id !== message.task_id));
  }, [acceptSocketMessage, mergeTasks, recordTombstone, setTasks, store]);

  const addTask = useCallback((task: Task) => {
    const normalizedTask = normalizeTaskForRenderer(task, "local:add");
    if (!normalizedTask) {
      return;
    }
    mergeTasks([normalizedTask], "local:add");
  }, [mergeTasks]);

  const deleteTask = useCallback((taskId: string) => {
    setTasks((prev) => {
      const task = prev.find((item) => item.id === taskId);
      recordTombstone(taskId, (task?.revision ?? 0) + 1);
      return prev.filter((item) => item.id !== taskId);
    });
  }, [recordTombstone, setTasks]);

  const clearTasks = useCallback((predicate?: (task: Task) => boolean) => {
    setTasks((prev) => {
      if (!predicate) {
        prev.forEach((task) => {
          recordTombstone(task.id, (task.revision ?? 0) + 1);
        });
        return [];
      }
      return prev.filter((task) => {
        if (!predicate(task)) {
          return true;
        }
        recordTombstone(task.id, (task.revision ?? 0) + 1);
        return false;
      });
    });
  }, [recordTombstone, setTasks]);

  return {
    tasks,
    store,
    applyMessage,
    addTask,
    deleteTask,
    clearTasks,
  };
}
