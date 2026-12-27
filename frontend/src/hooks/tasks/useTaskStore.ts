import { useState, useSyncExternalStore } from "react";
import { createTaskStore } from "./taskCache";
import { createTaskUpdates } from "./taskUpdates";

export type { TaskStoreApi } from "./taskCache";
export { isTaskSocketMessage, type TaskSocketMessage } from "./taskMessages";

export function useTaskStore() {
  const [store] = useState(createTaskStore);
  const [updates] = useState(() => createTaskUpdates(store));
  const tasks = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { tasks, store, ...updates };
}
