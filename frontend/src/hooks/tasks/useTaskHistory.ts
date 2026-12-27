import { isTerminalTaskStatus } from "../../contracts/runtimeContracts";
import { useEffect, useState } from "react";
import { apiClient } from "../../api/client";
import { isApiError } from "../../api/errors";
import { hasCurrentTaskDetails, isTaskActive } from "../../services/tasks/taskRuntimeState";
import type { Task } from "../../types/task";
import type { TaskSocketMessage, TaskStoreApi } from "./useTaskStore";

const RECONCILE_INTERVAL_MS = 5000;
const MAX_DETAIL_REQUESTS = 4;

type DetailAttempt = {
  revision: number;
  status: Task["status"];
  failures: number;
  retryAt: number;
};

export function useTaskHistory(session: string | null, store: TaskStoreApi, applyMessage: (message: TaskSocketMessage) => void) {
  const [readySession, setReadySession] = useState<string | null>(null);
  useEffect(() => {
    if (!session) {
      setReadySession(null);
      return;
    }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
    let historyLoaded = false;
    let generation: string | undefined;
    const inFlight = new Set<string>();
    const attempts = new Map<string, DetailAttempt>();

    function markReady() {
      if (!cancelled && historyLoaded) setReadySession(session);
    }

    async function loadDetail(task: Task) {
      const requestedGeneration = generation;
      const revision = task.revision ?? 0;
      const previous = attempts.get(task.id);
      store.setDetailFailure(task.id, false);
      try {
        const detail = await apiClient.getTaskStatus(task.id);
        if (cancelled || requestedGeneration !== generation) return;
        attempts.set(task.id, {
          revision, status: task.status, failures: 0,
          retryAt: Date.now() + RECONCILE_INTERVAL_MS,
        });
        applyMessage({ type: "merge_one", task: detail });
      } catch (error) {
        if (cancelled || requestedGeneration !== generation) return;
        const permanent = isApiError(error) && error.kind === "http"
          && error.status !== undefined && error.status >= 400 && error.status < 500
          && error.status !== 408 && error.status !== 429;
        store.setDetailFailure(task.id, true);
        const failures = (previous?.failures ?? 0) + 1;
        attempts.set(task.id, {
          revision, status: task.status, failures,
          retryAt: permanent ? Infinity : Date.now() + Math.min(
            RECONCILE_INTERVAL_MS * 2 ** Math.min(failures - 1, 3), 30_000,
          ),
        });
        console.error(`Failed to load task ${task.id}:`, error);
      } finally {
        inFlight.delete(task.id);
        if (!cancelled) {
          markReady();
          reconcileDetails();
        }
      }
    }

    // History and socket updates share one queue. A failed detail never
    // restarts history loading or requests details already fetched successfully.
    function reconcileDetails() {
      if (cancelled) return;
      if (reconcileTimer) clearTimeout(reconcileTimer);
      let nextRetryAt = Infinity;
      const tasks = store.getSnapshot();
      const requestedIds = store.getRequestedTaskIds();
      for (const task of tasks) {
        if (!requestedIds.has(task.id)) continue;
        if (inFlight.has(task.id)) continue;
        if (isTaskActive(task) && task.request_params !== undefined) continue;
        if (!isTaskActive(task) && (
          !isTerminalTaskStatus(task.status) || hasCurrentTaskDetails(task)
        )) continue;
        const attempt = attempts.get(task.id);
        const changed = attempt && (
          attempt.revision !== (task.revision ?? 0) || attempt.status !== task.status
        );
        // A new revision can repair a permanent failure; finishing an active
        // task also needs its final detail immediately rather than the next poll.
        const retryAt = changed && (
          attempt.retryAt === Infinity || (attempt.failures === 0 && isTerminalTaskStatus(task.status))
        ) ? 0 : attempt?.retryAt ?? 0;
        if (retryAt > Date.now()) {
          nextRetryAt = Math.min(nextRetryAt, retryAt);
        } else if (inFlight.size < MAX_DETAIL_REQUESTS) {
          inFlight.add(task.id);
          void loadDetail(task);
        }
      }
      markReady();
      if (Number.isFinite(nextRetryAt)) {
        reconcileTimer = setTimeout(reconcileDetails, Math.max(0, nextRetryAt - Date.now()));
      }
    }

    async function load() {
      try {
        const knownRevisions = Object.fromEntries(store.getSnapshot().map((task) => [task.id, task.revision ?? 0]));
        let stream: string | undefined;
        const summaries = await apiClient.listTasks(id => { stream = id; });
        if (cancelled) return;
        if (session === "http" && stream && stream !== generation) {
          generation = stream;
          attempts.clear();
        }
        applyMessage({ type: "history", stream_id: stream, tasks: summaries, knownRevisions });
        if (session === "http") retry = setTimeout(() => void load(), RECONCILE_INTERVAL_MS);
        historyLoaded = true;
        reconcileDetails();
      } catch (error) {
        if (cancelled) return;
        if (session === "http") {
          historyLoaded = false;
          setReadySession(null);
        }
        console.error("Failed to load task history:", error);
        retry = setTimeout(() => void load(), RECONCILE_INTERVAL_MS);
      }
    }
    const unsubscribe = store.subscribe(reconcileDetails);
    const unsubscribeDemand = store.subscribeDetailRequests((retryId) => {
      if (retryId) attempts.delete(retryId);
      reconcileDetails();
    });
    if (session !== "http") reconcileDetails();
    void load();
    return () => {
      cancelled = true;
      unsubscribe();
      unsubscribeDemand();
      if (retry) clearTimeout(retry);
      if (reconcileTimer) clearTimeout(reconcileTimer);
    };
  }, [applyMessage, session, store]);
  return session !== null && session === readySession;
}
