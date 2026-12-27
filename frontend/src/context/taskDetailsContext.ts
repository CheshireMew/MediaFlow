import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

import type { TaskStoreApi } from "../hooks/tasks/useTaskStore";
export type TaskDetailDemand = Pick<TaskStoreApi, "retainTaskDetails"> &
  Partial<Pick<TaskStoreApi, "subscribeDetailStatus" | "detailFailed" | "retryDetails">>;

const noop = () => () => {};
export function useTraceDemand(taskId: string | null) {
  useTaskDetailDemand([taskId]);
  const store = useContext(TaskDetailsContext);
  const failed = useSyncExternalStore(taskId && store?.subscribeDetailStatus || noop,
    () => Boolean(taskId && store?.detailFailed?.(taskId)));
  return { failed, retry: () => taskId && store?.retryDetails?.(taskId) };
}
export const TaskDetailsContext = createContext<TaskDetailDemand | null>(null);

/** Request full results only for work the mounted screen actually needs. */
export function useTaskDetailDemand(taskIds: Array<string | null | undefined>) {
  const demand = useContext(TaskDetailsContext);
  const idsKey = JSON.stringify([...new Set(taskIds.filter((id): id is string => Boolean(id)))].sort());
  useEffect(() => {
    if (!demand) return;
    const release = (JSON.parse(idsKey) as string[]).map(id => demand.retainTaskDetails(id));
    return () => release.forEach(dispose => dispose());
  }, [demand, idsKey]);
}
