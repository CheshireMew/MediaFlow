import { createContext, useContext, useEffect } from 'react';

export type TaskDetailDemand = { retainTaskDetails: (taskId: string) => () => void };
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
