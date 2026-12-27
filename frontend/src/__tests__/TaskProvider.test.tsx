/* @vitest-environment jsdom */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useTaskActions, useTaskStatus } from "../context/taskContext";
import { useTaskById, useTasks } from "../context/taskStoreContext";
import { useTaskDetailDemand } from "../context/taskDetailsContext";
import { SUPPORTED_TASK_CONTRACT_VERSION } from "../context/taskSources/shared";
import type { TaskSocketMessage } from "../hooks/tasks/useTaskStore";
import { ApiError } from "../api/errors";

let TaskProvider: typeof import("../context/TaskProvider").TaskProvider;

const useTaskSocketMock = vi.fn();
const pauseTaskMock = vi.fn();
const pauseAllTasksMock = vi.fn();
const resumeTaskMock = vi.fn();
const deleteTaskMock = vi.fn();
const deleteAllTasksMock = vi.fn();
const listTasksMock = vi.fn();
const getTaskStatusMock = vi.fn();

vi.mock("../hooks/tasks/useTaskSocket", () => ({
  useTaskSocket: (args: unknown) => useTaskSocketMock(args),
}));

vi.mock("../api/client", () => ({
  apiClient: {
    pauseTask: (...args: unknown[]) => pauseTaskMock(...args),
    pauseAllTasks: (...args: unknown[]) => pauseAllTasksMock(...args),
    resumeTask: (...args: unknown[]) => resumeTaskMock(...args),
    deleteTask: (...args: unknown[]) => deleteTaskMock(...args),
    deleteAllTasks: (...args: unknown[]) => deleteAllTasksMock(...args),
    listTasks: (...args: unknown[]) => listTasksMock(...args),
    getTaskStatus: (...args: unknown[]) => getTaskStatusMock(...args),
  },
}));

function Probe() {
  const tasks = useTasks();
  const { connected, remoteTasksReady, tasksSettled } = useTaskStatus();
  const { pauseTask, pauseAllTasks, clearTasks } = useTaskActions();
  return (
    <div>
      <div data-testid="connected">{String(connected)}</div>
      <div data-testid="remote-tasks-ready">{String(remoteTasksReady)}</div>
      <div data-testid="tasks-settled">{String(tasksSettled)}</div>
      <div data-testid="task-ids">{tasks.map((task) => task.id).join(",")}</div>
      <div data-testid="task-contracts">
        {tasks.map((task) => `${task.id}:${task.task_contract_version}`).join(",")}
      </div>
      <div data-testid="task-statuses">
        {tasks.map((task) => `${task.id}:${task.status}:${task.progress}`).join(",")}
      </div>
      <button data-testid="clear" onClick={() => void clearTasks()} />
      <button data-testid="pause-one" onClick={() => void pauseTask("remote-task")} />
      <button data-testid="pause-all" onClick={() => void pauseAllTasks()} />
    </div>
  );
}

const trackedTaskRenderSpy = vi.fn();
const taskActionsRenderSpy = vi.fn();

function DetailDemand({ ids }: { ids: string[] }) {
  useTaskDetailDemand(ids);
  return null;
}

function TrackedTaskProbe() {
  const task = useTaskById("tracked-task");
  trackedTaskRenderSpy();
  return <div data-testid="tracked-progress">{task?.progress ?? "missing"}</div>;
}

function TaskActionsProbe() {
  useTaskActions();
  taskActionsRenderSpy();
  return null;
}

function backendContractFields() {
  return {
    task_source: "backend",
    task_contract_version: SUPPORTED_TASK_CONTRACT_VERSION,
    persistence_scope: "runtime",
    lifecycle: "resumable",
    queue_state: "queued",
    queue_position: null,
    message_code: "queued",
    message_params: {},
  } as const;
}

describe("TaskProvider", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useRealTimers();
    trackedTaskRenderSpy.mockClear();
    taskActionsRenderSpy.mockClear();
    ({ TaskProvider } = await import("../context/TaskProvider"));
    useTaskSocketMock.mockReturnValue({
      connected: true,
    });
    pauseTaskMock.mockResolvedValue(undefined);
    pauseAllTasksMock.mockResolvedValue(undefined);
    resumeTaskMock.mockResolvedValue(undefined);
    deleteTaskMock.mockResolvedValue(undefined);
    deleteAllTasksMock.mockResolvedValue(undefined);
    listTasksMock.mockResolvedValue([
      {
        id: "remote-task",
        type: "pipeline",
        primary_operation: "download",
        status: "pending",
        ...backendContractFields(),
        progress: 0,
        created_at: 1,
        request_params: {
          steps: [{ step_name: "download", params: { url: "https://example.com" } }],
        },
      },
    ]);
    getTaskStatusMock.mockResolvedValue({
      id: "remote-task",
      type: "pipeline",
      primary_operation: "download",
      status: "pending",
      ...backendContractFields(),
      progress: 0,
      created_at: 1,
      request_params: {
        steps: [{ step_name: "download", params: { url: "https://example.com" } }],
      },
    });
  });

  function sendSocketMessage(message: TaskSocketMessage) {
    const socketArgs = useTaskSocketMock.mock.calls.at(-1)?.[0] as
      | { onMessage: (message: TaskSocketMessage) => void }
      | undefined;
    if (!socketArgs) {
      throw new Error("Task socket was not mounted");
    }
    act(() => {
      socketArgs.onMessage(message);
    });
  }

  function sendRemoteTaskSnapshot() {
    sendSocketMessage({
      type: "snapshot",
      stream_id: "test-stream",
      sequence: 1,
      tasks: [
      {
        id: "remote-task",
        type: "pipeline",
        primary_operation: "download",
        status: "pending",
        ...backendContractFields(),
        progress: 0,
        created_at: 1,
        request_params: {
          steps: [{ step_name: "download", params: { url: "https://example.com" } }],
        },
      },
      ],
    });
  }

  function historyTask(id: string, revision = 1) {
    return {
      ...backendContractFields(),
      id, revision, type: "pipeline" as const, primary_operation: "download",
      status: "completed" as const, persistence_scope: "history" as const,
      lifecycle: "history-only" as const, queue_state: "completed" as const,
      progress: 100, created_at: 1,
    };
  }

  function fullHistoryTask(id: string, revision = 1) {
    return { ...historyTask(id, revision), request_params: null, result: null };
  }

  it("loads only requested history details with at most four requests in flight", async () => {
    vi.useFakeTimers();
    const summaries = Array.from({ length: 24 }, (_, index) => historyTask(`history-${index}`));
    listTasksMock.mockResolvedValue(summaries);
    let concurrent = 0;
    let peak = 0;
    getTaskStatusMock.mockImplementation(async (id: string) => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 10));
      concurrent -= 1;
      return fullHistoryTask(id);
    });
    const { unmount, rerender } = render(<TaskProvider><Probe /></TaskProvider>);
    sendSocketMessage({ type: "snapshot", stream_id: "history", sequence: 1, tasks: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(getTaskStatusMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("tasks-settled")).toHaveTextContent("true");
    rerender(<TaskProvider><Probe /><DetailDemand ids={summaries.slice(0, 6).map(task => task.id)} /></TaskProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(peak).toBe(4);
    expect(getTaskStatusMock).toHaveBeenCalledTimes(6);
    expect(new Set(getTaskStatusMock.mock.calls.map(([id]) => id)).size).toBe(6);
    expect(screen.getByTestId("tasks-settled")).toHaveTextContent("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(6);
    expect(listTasksMock).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("isolates a permanent history error and retries it only after a new revision", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    listTasksMock.mockResolvedValue([historyTask("broken"), historyTask("good")]);
    getTaskStatusMock.mockImplementation(async (id: string) => {
      if (id === "broken") throw new ApiError("invalid old option", {
        endpoint: "/tasks/broken", kind: "http", status: 400,
      });
      return fullHistoryTask(id);
    });
    const { unmount } = render(<TaskProvider><Probe /><DetailDemand ids={["broken", "good"]} /></TaskProvider>);
    sendSocketMessage({ type: "snapshot", stream_id: "history", sequence: 1, tasks: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(getTaskStatusMock.mock.calls.map(([id]) => id).sort()).toEqual(["broken", "good"]);
    expect(listTasksMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("tasks-settled")).toHaveTextContent("true");
    getTaskStatusMock.mockResolvedValue(fullHistoryTask("broken", 2));
    sendSocketMessage({ type: "update", stream_id: "history", sequence: 2, task: historyTask("broken", 2) });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(3);
    unmount();
  });

  it("backs off only the failed history detail without reloading successful records", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    listTasksMock.mockResolvedValue([historyTask("flaky"), historyTask("good")]);
    let failures = 0;
    getTaskStatusMock.mockImplementation(async (id: string) => {
      if (id === "flaky" && failures++ < 2) throw new ApiError("unavailable", {
        endpoint: "/tasks/flaky", kind: "http", status: 503,
      });
      return fullHistoryTask(id);
    });
    const { unmount } = render(<TaskProvider><Probe /><DetailDemand ids={["flaky", "good"]} /></TaskProvider>);
    sendSocketMessage({ type: "snapshot", stream_id: "history", sequence: 1, tasks: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("tasks-settled")).toHaveTextContent("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(9999); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(4);
    expect(getTaskStatusMock.mock.calls.filter(([id]) => id === "good")).toHaveLength(1);
    expect(listTasksMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("tasks-settled")).toHaveTextContent("true");
    unmount();
  });

  it("does not overlap slow active requests and fetches final detail after completion", async () => {
    vi.useFakeTimers();
    let resolveActive!: (task: unknown) => void;
    getTaskStatusMock.mockReturnValueOnce(new Promise((resolve) => { resolveActive = resolve; }));
    const active = {
      ...historyTask("slow"), status: "running" as const, queue_state: "running" as const,
      persistence_scope: "runtime" as const, lifecycle: "resumable" as const,
    };
    listTasksMock.mockResolvedValue([active]);
    const { unmount } = render(<TaskProvider><Probe /><DetailDemand ids={["slow"]} /></TaskProvider>);
    sendSocketMessage({ type: "snapshot", stream_id: "slow", sequence: 1, tasks: [active] });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(1);
    getTaskStatusMock.mockResolvedValue(fullHistoryTask("slow", 2));
    sendSocketMessage({ type: "update", stream_id: "slow", sequence: 2, task: historyTask("slow", 2) });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveActive({ ...active, request_params: null, result: null });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(getTaskStatusMock).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("keeps tasks admitted before the bulk delete acknowledgement returns", async () => {
    let done!: (value: unknown) => void;
    deleteAllTasksMock.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    render(<TaskProvider><Probe /></TaskProvider>);
    sendRemoteTaskSnapshot();
    await waitFor(() => expect(screen.getByTestId("task-ids").textContent).toBe("remote-task"));
    act(() => screen.getByTestId("clear").click());
    sendSocketMessage({ type: "update", stream_id: "test-stream", sequence: 2, task: historyTask("later") });
    await act(async () => done({ deleted_revisions: { "remote-task": 5 } }));
    expect(screen.getByTestId("task-ids").textContent).toBe("later");
  });

  it("loads backend task snapshots", async () => {
    render(
      <TaskProvider enabled>
        <Probe />
      </TaskProvider>,
    );
    sendRemoteTaskSnapshot();

    await waitFor(() => {
      expect(screen.getByTestId("connected").textContent).toBe("true");
      expect(screen.getByTestId("remote-tasks-ready").textContent).toBe("true");
      expect(screen.getByTestId("task-ids").textContent).toBe("remote-task");
      expect(screen.getByTestId("task-contracts").textContent).toBe(
        `remote-task:${SUPPORTED_TASK_CONTRACT_VERSION}`,
      );
    });
  });

  it("waits for the backend HTTP acknowledgement for task control", async () => {
    render(
      <TaskProvider enabled>
        <Probe />
      </TaskProvider>,
    );
    sendRemoteTaskSnapshot();

    await waitFor(() => {
      expect(screen.getByTestId("task-ids").textContent).toBe("remote-task");
    });

    await act(async () => {
      screen.getByTestId("pause-one").click();
      screen.getByTestId("pause-all").click();
    });

    expect(pauseTaskMock).toHaveBeenCalledWith("remote-task");
    expect(pauseAllTasksMock).toHaveBeenCalledTimes(1);
  });

  it("uses the task HTTP endpoint even before the socket snapshot is ready", async () => {
    render(
      <TaskProvider>
        <Probe />
      </TaskProvider>,
    );

    await act(async () => {
      screen.getByTestId("pause-one").click();
      await Promise.resolve();
    });

    expect(pauseTaskMock).toHaveBeenCalledWith("remote-task");
  });

  it("merges completed history without requesting redundant details", async () => {
    const completedTask = {
      id: "remote-task",
      type: "pipeline",
      primary_operation: "download",
      status: "completed",
      ...backendContractFields(),
      persistence_scope: "history",
      lifecycle: "history-only",
      queue_state: "completed",
      progress: 100,
      created_at: 1,
      request_params: {
        steps: [{ step_name: "download", params: { url: "https://example.com" } }],
      },
      result: { success: true, artifacts: [], outputs: {} },
    };
    getTaskStatusMock.mockResolvedValue(completedTask);
    listTasksMock.mockResolvedValue([completedTask]);

    render(
      <TaskProvider enabled>
        <Probe />
      </TaskProvider>,
    );

    sendSocketMessage({
      type: "snapshot",
      stream_id: "test-stream",
      sequence: 1,
      tasks: [
        {
          id: "remote-task",
          type: "pipeline",
          primary_operation: "download",
          status: "running",
          ...backendContractFields(),
          queue_state: "running",
          progress: 49,
          created_at: 1,
          request_params: {
            steps: [{ step_name: "download", params: { url: "https://example.com" } }],
          },
        },
      ],
    });

    await waitFor(() => {
      expect(screen.getByTestId("task-statuses").textContent).toBe(
        "remote-task:completed:100",
      );
    });
    expect(getTaskStatusMock).not.toHaveBeenCalled();
  });

  it("keeps terminal summaries visible while loading their full HTTP detail", async () => {
    let resolveCompletedTask: ((task: unknown) => void) | null = null;
    getTaskStatusMock.mockReturnValue(
      new Promise((resolve) => {
        resolveCompletedTask = resolve;
      }),
    );
    listTasksMock.mockResolvedValue([]);

    render(
      <TaskProvider enabled>
        <Probe />
        <DetailDemand ids={["remote-task"]} />
      </TaskProvider>,
    );
    sendSocketMessage({
      type: "snapshot",
      stream_id: "terminal-detail-stream",
      sequence: 1,
      tasks: [{
        id: "remote-task",
        type: "pipeline",
        primary_operation: "translate",
        status: "running",
        ...backendContractFields(),
        queue_state: "running",
        progress: 65,
        revision: 1,
        created_at: 1,
      }],
    });
    sendSocketMessage({
      type: "update",
      stream_id: "terminal-detail-stream",
      sequence: 2,
      task: {
        id: "remote-task",
        type: "pipeline",
        primary_operation: "translate",
        status: "completed",
        ...backendContractFields(),
        persistence_scope: "history",
        lifecycle: "history-only",
        queue_state: "completed",
        progress: 100,
        revision: 2,
        created_at: 1,
      },
    });

    await waitFor(() => {
      expect(getTaskStatusMock).toHaveBeenCalledWith("remote-task");
      expect(screen.getByTestId("task-statuses").textContent).toBe("remote-task:completed:100");
    });

    await act(async () => {
      resolveCompletedTask?.({
        id: "remote-task",
        type: "pipeline",
        primary_operation: "translate",
        status: "completed",
        ...backendContractFields(),
        persistence_scope: "history",
        lifecycle: "history-only",
        queue_state: "completed",
        progress: 100,
        revision: 2,
        created_at: 1,
        result: { success: true, artifacts: [], outputs: { translation: { segments: [] } } },
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("task-statuses").textContent).toBe("remote-task:completed:100");
  });

  it("uses HTTP when the socket cannot deliver its opening snapshot", async () => {
    vi.useFakeTimers();
    try {
      listTasksMock.mockResolvedValue([historyTask("fallback")]);
      const view = render(<TaskProvider enabled><Probe /></TaskProvider>);
      await act(() => vi.advanceTimersByTimeAsync(2600));
      expect(screen.getByTestId("remote-tasks-ready").textContent).toBe("true");
      expect(screen.getByTestId("task-ids").textContent).toBe("fallback");
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(listTasksMock).toHaveBeenCalledTimes(2);
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it("uses the backend socket snapshot first", async () => {
    render(
      <TaskProvider enabled>
        <Probe />
      </TaskProvider>,
    );

    expect(screen.getByTestId("remote-tasks-ready").textContent).toBe("false");
    expect(screen.getByTestId("task-ids").textContent).toBe("");

    sendRemoteTaskSnapshot();

    await waitFor(() => {
      expect(screen.getByTestId("remote-tasks-ready").textContent).toBe("true");
      expect(screen.getByTestId("task-ids").textContent).toBe("remote-task");
    });
  });

  it("does not rerender task-specific or action-only consumers for unrelated progress", async () => {
    render(
      <TaskProvider enabled>
        <TrackedTaskProbe />
        <TaskActionsProbe />
      </TaskProvider>,
    );

    sendSocketMessage({
      type: "snapshot",
      stream_id: "selector-stream",
      sequence: 1,
      tasks: [
        {
          id: "tracked-task",
          type: "pipeline",
          primary_operation: "transcribe",
          status: "running",
          ...backendContractFields(),
          queue_state: "running",
          progress: 10,
          created_at: 2,
        },
        {
          id: "other-task",
          type: "pipeline",
          primary_operation: "download",
          status: "running",
          ...backendContractFields(),
          queue_state: "running",
          progress: 10,
          created_at: 1,
        },
      ],
    });
    await waitFor(() => expect(screen.getByTestId("tracked-progress")).toHaveTextContent("10"));
    const trackedBefore = trackedTaskRenderSpy.mock.calls.length;
    const actionsBefore = taskActionsRenderSpy.mock.calls.length;

    sendSocketMessage({
      type: "update",
      stream_id: "selector-stream",
      sequence: 2,
      task: {
        id: "other-task",
        type: "pipeline",
        primary_operation: "download",
        status: "running",
        ...backendContractFields(),
        queue_state: "running",
        progress: 25,
        revision: 1,
        created_at: 1,
      },
    });

    await act(async () => Promise.resolve());
    expect(trackedTaskRenderSpy).toHaveBeenCalledTimes(trackedBefore);
    expect(taskActionsRenderSpy).toHaveBeenCalledTimes(actionsBefore);
  });
});
