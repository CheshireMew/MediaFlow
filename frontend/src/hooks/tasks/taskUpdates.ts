import type { Task } from "../../types/task";
import type { MutableTaskStore } from "./taskCache";
import type { TaskSocketMessage } from "./taskMessages";
import { reconcileTasks } from "./taskReconciliation";

export function createTaskUpdates(store: MutableTaskStore) {
  const { setTasks } = store;
  let streamId: string | null = null;
  let sequence = 0;
  const tombstoneRevisions = new Map<string, number>();
  const retiredStreams = new Set<string>();

  const recordTombstone = (taskId: string, revision: number) => {
    const knownRevision = tombstoneRevisions.get(taskId) ?? -1;
    if (revision > knownRevision) {
      tombstoneRevisions.set(taskId, revision);
    }
  };

  const selectStream = (id: string) => {
    if (retiredStreams.has(id)) return false;
    if (streamId !== id) {
      if (streamId) {
        retiredStreams.add(streamId);
        // Progress can roll back after restart. A committed deletion remains
        // authoritative across streams, including late history snapshots.
        setTasks(() => []);
      }
      streamId = id;
      sequence = 0;
    }
    return true;
  };

  const acceptSocketMessage = (message: Extract<TaskSocketMessage, { sequence: number }>) => {
    if (!selectStream(message.stream_id)) return false;
    if (message.sequence <= sequence) {
      return false;
    }
    sequence = message.sequence;
    return true;
  };

  const mergeTasks = (incoming: Task[], source: string) => {
    setTasks(previous => reconcileTasks(previous, incoming, source, tombstoneRevisions));
  };

  const applyMessage = (message: TaskSocketMessage) => {
    if ("sequence" in message && !acceptSocketMessage(message)) {
      return false;
    }

    if (message.type === "snapshot") {
      // Runtime snapshots omit historical records. Absence is resolved by the
      // history endpoint or an explicit delete, never by an older projection.
      mergeTasks(message.tasks, "event:snapshot");
      return true;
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
        if (message.stream_id && !selectStream(message.stream_id)) return false;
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

    const knownRevision = tombstoneRevisions.get(message.task_id) ?? -1;
    const currentRevision = store.getTask(message.task_id)?.revision ?? -1;
    if (message.revision < knownRevision || message.revision < currentRevision) {
      return;
    }
    tombstoneRevisions.set(message.task_id, message.revision);
    setTasks((prev) => prev.filter((task) => task.id !== message.task_id));
  };

  const addTask = (task: Task) => mergeTasks([task], "local:add");

  const deleteTask = (taskId: string) => {
    setTasks((prev) => {
      const task = prev.find((item) => item.id === taskId);
      recordTombstone(taskId, (task?.revision ?? 0) + 1);
      return prev.filter((item) => item.id !== taskId);
    });
  };

  const applyDeletedRevisions = (deleted: Record<string, number>) => {
    for (const [id, revision] of Object.entries(deleted)) recordTombstone(id, revision);
    setTasks(tasks => tasks.filter(task => !Object.hasOwn(deleted, task.id) ||
      (task.revision ?? 0) > deleted[task.id]));
  };

  const clearTasks = (predicate?: (task: Task) => boolean) => {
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
  };

  return {
    applyMessage,
    addTask,
    deleteTask,
    applyDeletedRevisions,
    clearTasks,
  };
}
