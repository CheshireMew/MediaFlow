import type { Task } from "../../types/task";
import { normalizeTaskForRenderer } from "../../context/taskSources/shared";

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

export function reconcileTasks(
  previous: Task[],
  incoming: Task[],
  source: string,
  tombstones: ReadonlyMap<string, number>,
): Task[] {
  const normalized = incoming
    .map((task) => normalizeTaskForRenderer(
      task.result !== undefined && task.request_params !== undefined
        ? { ...task, detail_revision: task.revision ?? 0 } : task,
      source,
    ))
    .filter((task): task is Task => task !== null);
  const next = [...previous];
  const indexById = new Map(previous.map((task, index) => [task.id, index]));
  let changed = false;
  let added = false;
  normalized.forEach((task) => {
    const revision = task.revision ?? 0;
    const tombstoneRevision = tombstones.get(task.id) ?? -1;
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
}
