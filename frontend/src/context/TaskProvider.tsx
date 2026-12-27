import { isTerminalTaskStatus } from "../contracts/runtimeContracts";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTaskSocket } from "../hooks/tasks/useTaskSocket";
import { useTaskStore } from "../hooks/tasks/useTaskStore";
import { TaskActionsContext, TaskStatusContext } from "./taskContext";
import { isTaskActive } from "../services/tasks/taskRuntimeState";
import { resetTaskSourceDiagnostics } from "./taskSources/diagnostics";
import type { TaskSocketMessage } from "../hooks/tasks/useTaskStore";
import { apiClient } from "../api/client";
import { TaskStoreContext } from "./taskStoreContext";
import { useTaskHistory } from "../hooks/tasks/useTaskHistory";
import { TaskDetailsContext } from './taskDetailsContext';


type TaskProviderProps = { children: React.ReactNode; enabled?: boolean };

const TaskProviderSession: React.FC<TaskProviderProps> = ({
  children,
  enabled = true,
}) => {
  const [remoteSnapshotKey, setRemoteSnapshotKey] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const remoteSnapshotReady = remoteSnapshotKey !== null;
  const {
    store,
    applyMessage,
    addTask,
    deleteTask: removeLocalTask,
    applyDeletedRevisions,
  } = useTaskStore();
  const applySocketMessage = useCallback(
    (message: TaskSocketMessage) => {
      if (message.type === "snapshot") {
        const accepted = applyMessage({
          ...message,
          tasks: message.tasks.filter((task) => !isTerminalTaskStatus(task.status)),
        });
        if (accepted) {
          setPolling(false);
          setRemoteSnapshotKey(`${message.stream_id}:${message.sequence}`);
        }
      } else {
        applyMessage(message);
      }
    },
    [applyMessage],
  );
  const handleSocketDisconnected = useCallback(() => {
    setRemoteSnapshotKey(null);
  }, []);
  const { connected: wsConnected } = useTaskSocket({
    onMessage: applySocketMessage,
    onDisconnected: handleSocketDisconnected,
    enabled,
  });
  const connected = enabled && wsConnected;
  useEffect(() => {
    if (!enabled || remoteSnapshotReady) return;
    const timer = setTimeout(() => setPolling(true), 2500);
    return () => clearTimeout(timer);
  }, [enabled, remoteSnapshotReady]);
  const session = enabled ? (remoteSnapshotKey ?? (polling ? "http" : null)) : null;
  const historyReady = useTaskHistory(session, store, applyMessage);
  const remoteTasksReady = enabled && (remoteSnapshotReady || historyReady);
  const tasksSettled = !enabled || historyReady;

  const pauseTask = useCallback(async (taskId: string) => {
    await apiClient.pauseTask(taskId);
  }, []);

  const pauseAllTasks = useCallback(async () => {
    if (store.getSnapshot().some((task) => isTaskActive(task))) {
      await apiClient.pauseAllTasks();
    }
  }, [store]);

  const resumeTask = useCallback(async (taskId: string) => {
    await apiClient.resumeTask(taskId);
  }, []);

  const retryTask = useCallback(async (taskId: string) => {
    const receipt = await apiClient.retryTask(taskId);
    const task = await apiClient.getTaskStatus(receipt.task_id);
    applyMessage({ type: "merge_one", task });
  }, [applyMessage]);

  const deleteTask = useCallback(async (taskId: string) => {
    await apiClient.deleteTask(taskId);
    removeLocalTask(taskId);
  }, [removeLocalTask]);

  const clearTasks = useCallback(async () => {
    const response = await apiClient.deleteAllTasks();
    // An older backend still publishes individual delete events.
    if (response?.deleted_revisions) applyDeletedRevisions(response.deleted_revisions);
  }, [applyDeletedRevisions]);

  useEffect(() => {
    resetTaskSourceDiagnostics();
  }, []);

  const actions = useMemo(() => ({
    pauseAllTasks,
    pauseTask,
    resumeTask,
    retryTask,
    addTask,
    deleteTask,
    clearTasks,
  }), [addTask, clearTasks, deleteTask, pauseAllTasks, pauseTask, resumeTask, retryTask]);
  const status = useMemo(() => ({
    connected,
    remoteTasksReady,
    tasksSettled,
  }), [connected, remoteTasksReady, tasksSettled]);
  return React.createElement(
    TaskStatusContext.Provider,
    { value: status },
    React.createElement(
      TaskActionsContext.Provider,
      { value: actions },
      React.createElement(
        TaskStoreContext.Provider,
        { value: store },
        React.createElement(TaskDetailsContext.Provider, { value: store }, children),
      ),
    ),
  );
};

export const TaskProvider: React.FC<TaskProviderProps> = ({
  children,
  enabled = true,
}) => (
  <TaskProviderSession key={enabled ? "enabled" : "disabled"} enabled={enabled}>
    {children}
  </TaskProviderSession>
);
