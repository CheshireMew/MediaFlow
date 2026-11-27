import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { isTaskSocketMessage, useTaskStore, type TaskSocketMessage } from "../hooks/tasks/useTaskStore";

test("MF26-04: real backend cancellation and deletion envelopes remove the subscribed task", () => {
  const root = path.resolve("..");
  const run = spawnSync(path.join(root, ".venv/Scripts/python.exe"), ["-B", "-c",
    "import runpy;runpy.run_path('tests/fixtures/task_delete_events.py',run_name='__main__')"],
    { cwd: root, encoding: "utf-8", timeout: 15_000, windowsHide: true });
  expect(run.status, run.stderr).toBe(0);
  const payload = JSON.parse(run.stdout) as { task_id: string; events: TaskSocketMessage[] };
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
