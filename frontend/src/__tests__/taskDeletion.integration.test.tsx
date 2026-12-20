import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { isTaskSocketMessage, useTaskStore, type TaskSocketMessage } from "../hooks/tasks/useTaskStore";

function taskDeletionEvents(): string {
  // CI generates the events in the backend job, which owns the Python environment.
  const events = process.env.MEDIAFLOW_TASK_DELETE_EVENTS;
  if (events !== undefined) return events;
  const root = path.resolve("..");
  const run = spawnSync(path.join(root, ".venv/Scripts/python.exe"), ["-B", "-m", "tests.fixtures.task_delete_events"],
    { cwd: root, encoding: "utf-8", timeout: 15_000, windowsHide: true });
  if (run.error) throw run.error;
  expect(run.status, run.stderr).toBe(0);
  return run.stdout;
}

test("MF26-04: real backend cancellation and deletion envelopes remove the subscribed task", () => {
  const payload = JSON.parse(taskDeletionEvents()) as { task_id: string; events: TaskSocketMessage[] };
  const { result } = renderHook(() => useTaskStore());
  let observed = false;
  for (const event of payload.events) {
    expect(isTaskSocketMessage(event)).toBe(true);
    act(() => result.current.applyMessage(event));
    if (event.type === "update") observed ||= result.current.tasks.some(task => task.id === payload.task_id);
  }
  expect(observed).toBe(true);
  const deletion = payload.events.find(event => event.type === "delete");
  expect(deletion?.type).toBe("delete");
  expect(result.current.tasks).toEqual([]);
  const update = payload.events.find(event => event.type === "update");
  if (update?.type !== "update") throw new Error("Producer emitted no task update");
  // A later history response still containing the old record must respect its tombstone.
  act(() => result.current.applyMessage({ type: "merge_one", task: update.task }));
  expect(result.current.tasks).toEqual([]);
});
