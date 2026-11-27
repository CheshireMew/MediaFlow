import { afterEach, beforeEach, expect, test, vi } from "vitest";
// Regression coverage for A01–A04 and A14–A17.
import { act, cleanup, renderHook } from "@testing-library/react";
import { useTaskStore } from "../hooks/tasks/useTaskStore";
import { useTaskHistory } from "../hooks/tasks/useTaskHistory";
import { queueDownloadItems } from "../services/domain/downloadSubmission";
import { executionService } from "../services/domain/executionService";
import { useTranslationTaskSync } from "../hooks/translator/useTranslationTaskSync";
import { useSegmentProcessingActions } from "../hooks/editor/useSegmentProcessingActions";
import { useEditorActions } from "../hooks/editor/useEditorActions";
import { useContextMenuBuilder } from "../hooks/editor/useContextMenuBuilder";
import { beginEditorAsyncOperation } from "../hooks/editor/editorDocumentLoad";
import { smartSplitSubtitleSegments } from "../utils/subtitleSmartSplit";
import { useTranslatorFileLoader } from "../hooks/translator/useTranslatorFileLoader";
import { useTranslatorStore } from "../stores/translatorStore";
import { useEditorStore } from "../stores/editorStore";
import { editorService } from "../services/domain/editorService";
import { settingsService } from "../services/domain/settingsService";
import { apiClient } from "../api/client";
import { canRetryTask } from "../services/tasks/taskRuntimeState";
import { BACKEND_TASK_CONTRACT_FIELDS } from "../__tests__/testFixtures";
import { createMockUserSettings } from "../__tests__/testUtils/mockUserSettings";
import { installElectronMock, clearElectronMock } from "../__tests__/testUtils/electronMock";
import { initializeUiStateSettings, writeUiStateValue, readUiStateValue, flushUiStateSettings, resetUiStateSettingsForTests } from "../services/persistence/uiStateSettings";
import { resetWorkspaceStateForTests } from "../services/persistence/workspaceState";
import { flushPersistenceForShutdown } from "../services/persistence/shutdownPersistence";
import { fixOverlaps } from "../utils/validation";
import type { Task } from "../types/task";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const source = { path: "E:/a.srt", name: "a.srt" };
const translated = [{ id: "1", start: 0, end: 1, text: "machine result" }];
function task(overrides: Partial<Task> = {}): Task {
  return { ...BACKEND_TASK_CONTRACT_FIELDS, id: "t", type: "pipeline", status: "running", progress: 10, revision: 1,
    created_at: 1, queue_position: null, ...overrides };
}

beforeEach(() => { vi.useFakeTimers(); vi.restoreAllMocks(); useTranslatorStore.setState({ appliedTaskResult: null }); });
afterEach(() => {
  cleanup(); resetUiStateSettingsForTests(); resetWorkspaceStateForTests(); clearElectronMock();
  vi.unstubAllGlobals(); vi.useRealTimers();
});

test("A14: older socket snapshot preserves newer HTTP revision", () => {
  const { result } = renderHook(() => useTaskStore());
  act(() => result.current.applyMessage({ type: "merge_one", task: task({ revision: 9, status: "completed", progress: 100 }) }));
  act(() => result.current.applyMessage({ type: "snapshot", stream_id: "s", sequence: 1, tasks: [task({ revision: 2 })] }));
  expect(result.current.tasks[0].revision).toBe(9);
  expect(result.current.tasks[0].status).toBe("completed");
  act(() => result.current.applyMessage({ type: "delete", stream_id: "s", sequence: 2, task_id: "t", revision: 3 }));
  expect(result.current.tasks[0].revision).toBe(9);
});

test("A02: unrelated task updates and remount preserve manual translation edits", () => {
  const completed = task({ status: "completed", primary_operation: "translate", result: {
    success: true, artifacts: [], execution_trace: [], outputs: { translation: { segments: translated, language: "SimplifiedChinese", mode: "standard" } },
  } });
  const activeTaskModeRef = { current: "standard" as const };
  const previousTranslateModeRef = { current: "standard" as const };
  const setExecutionMode = vi.fn();
  useTranslatorStore.setState({ taskId: completed.id, sourceFileRef: source, targetSegments: [], mode: "standard" });
  const { rerender, unmount } = renderHook(({ tasks }) => {
    const state = useTranslatorStore();
    useTranslationTaskSync({ ...state, tasks, tasksSettled: true, currentTargetSegments: state.targetSegments,
      setExecutionMode, activeTaskModeRef, previousTranslateModeRef });
  }, { initialProps: { tasks: [completed] } });
  act(() => useTranslatorStore.getState().updateTargetSegment(0, "human correction"));
  expect(useTranslatorStore.getState().targetSegments[0].text).toBe("human correction");
  rerender({ tasks: [completed, task({ id: "unrelated-download" })] });
  expect(useTranslatorStore.getState().targetSegments[0].text).toBe("human correction");
  unmount();
  renderHook(() => { const state = useTranslatorStore(); useTranslationTaskSync({ ...state, tasks: [completed], tasksSettled: true, currentTargetSegments: state.targetSegments, setExecutionMode, activeTaskModeRef, previousTranslateModeRef }); });
  expect(useTranslatorStore.getState().targetSegments[0].text).toBe("human correction");
});

test("A01: late segment transcription is rejected after document switch", async () => {
  const pending = deferred<{ status: "completed"; data: { text: string; segments: typeof translated } }>();
  vi.spyOn(editorService, "transcribeSegment").mockReturnValue(pending.promise);
  const firstVideo = { path: "E:/a.mp4", name: "a.mp4" };
  const secondVideo = { path: "E:/b.mp4", name: "b.mp4" };
  useEditorStore.getState().replaceEditorDocument({ video: firstVideo, subtitle: null, previewUrl: null, regions: [] });
  const { result } = renderHook(() => {
    const video = useEditorStore(state => state.document.video);
    return useSegmentProcessingActions({ video, addSegments: useEditorStore.getState().addSegments });
  });
  let running!: Promise<void>;
  act(() => { running = result.current.transcribeRegion({ start: 0, end: 1 }, false); });
  act(() => useEditorStore.getState().replaceEditorDocument({ video: secondVideo, subtitle: null, previewUrl: null, regions: [] }));
  await act(async () => { pending.resolve({ status: "completed", data: { text: "old document", segments: translated } }); await running; });
  expect(useEditorStore.getState().document.video?.path).toBe(secondVideo.path);
  expect(useEditorStore.getState().document.regions).toEqual([]);
});

test("A15: failed removal retry preserves a newer set", async () => {
  const pending = deferred<ReturnType<typeof createMockUserSettings>>();
  initializeUiStateSettings(createMockUserSettings({ ui_state: { example: "old" } }));
  const writer = vi.spyOn(settingsService, "patchUiState").mockReturnValueOnce(pending.promise)
    .mockResolvedValue(createMockUserSettings({ ui_state: { example: "new" } }));
  writeUiStateValue("example", null);
  const first = flushUiStateSettings();
  writeUiStateValue("example", "new");
  pending.reject(new Error("simulated write failure"));
  await first;
  expect(readUiStateValue("example")).toBe("new");
  await flushUiStateSettings();
  expect(writer.mock.calls[1][0]).toMatchObject({ updates: { example: "new" }, remove: [] });
  expect(readUiStateValue("example")).toBe("new");
});

test("A17: timeout covers response body reads", async () => {
  let signal!: AbortSignal;
  const body = deferred<Task[]>();
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    signal = options.signal;
    signal.addEventListener("abort", () => body.reject(new DOMException("Aborted", "AbortError")));
    return { ok: true, headers: new Headers({ "content-type": "application/json" }), json: () => body.promise };
  }));
  const pending = apiClient.listTasks().catch(error => error);
  await Promise.resolve(); await Promise.resolve();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(signal.aborted).toBe(true);
  await expect(pending).resolves.toMatchObject({ kind: "timeout" });
});

test("A04: valid failed history summary enables retry without details", () => {
  const summary = task({ status: "failed", can_retry: true });
  expect(canRetryTask(summary)).toBe(true);
  expect(canRetryTask({ ...summary, request_params: { pipeline_id: "test", steps: [{ step_name: "download", params: { url: "https://example.com/a" } }] } })).toBe(true);
});

test("A01: later translation file selection wins over older reads", async () => {
  const firstRead = deferred<string>();
  const content = "1\n00:00:00,000 --> 00:00:01,000\nsource\n\n";
  installElectronMock({ readFile: vi.fn((path) => path === "E:/a.srt" ? firstRead.promise : Promise.resolve(path === "E:/b.srt" ? content : null)) });
  const { result } = renderHook(() => useTranslatorFileLoader());
  let first!: Promise<void>;
  act(() => { first = result.current.handleFileUpload(source); });
  await act(async () => { await result.current.handleFileUpload({ path: "E:/b.srt", name: "b.srt" }); });
  expect(useTranslatorStore.getState().sourceFileRef?.path).toBe("E:/b.srt");
  await act(async () => { firstRead.resolve(content); await first; });
  expect(useTranslatorStore.getState().sourceFileRef?.path).toBe("E:/b.srt");
});

test("A03: auto-fix preserves original objects and undo timings", () => {
  const regions = [{ id: "1", start: 0, end: 1, text: "a" }, { id: "2", start: 0.9, end: 2, text: "b" }];
  useEditorStore.getState().replaceEditorDocument({ video: null, subtitle: null, previewUrl: null, regions });
  const fixed = fixOverlaps(useEditorStore.getState().document.regions);
  useEditorStore.getState().replaceRegionsWithUndo(fixed);
  useEditorStore.getState().undo();
  const document = useEditorStore.getState().document;
  expect(document.regions[1].start).toBe(0.9);
  expect(document.revision).toBe(document.savedRevision);
});

test("A16: close waits for unsent preferences", async () => {
  resetWorkspaceStateForTests();
  initializeUiStateSettings(createMockUserSettings());
  const writer = vi.spyOn(settingsService, "patchUiState").mockResolvedValue(createMockUserSettings());
  writeUiStateValue("example", "unsent value");
  expect(await flushPersistenceForShutdown()).toBe(true);
  expect(writer).toHaveBeenCalledWith({ updates: { example: "unsent value" }, remove: [] }, undefined);
});

test("A16: failed preference save refuses close and remains retryable", async () => {
  initializeUiStateSettings(createMockUserSettings());
  const writer = vi.spyOn(settingsService, "patchUiState").mockRejectedValue(new Error("storage unavailable"));
  writeUiStateValue("example", "keep");
  expect(await flushPersistenceForShutdown()).toBe(false);
  expect(readUiStateValue("example")).toBe("keep");
  writer.mockResolvedValue(createMockUserSettings());
  expect(await flushPersistenceForShutdown()).toBe(true);
});

test("A14: deleted tasks stay deleted across snapshots and retired streams", () => {
  const { result } = renderHook(() => useTaskStore());
  act(() => {
    result.current.applyMessage({ type: "snapshot", stream_id: "old", sequence: 1, tasks: [task()] });
    result.current.applyMessage({ type: "delete", stream_id: "old", sequence: 2, task_id: "t", revision: 2 });
    result.current.applyMessage({ type: "snapshot", stream_id: "new", sequence: 1, tasks: [task()] });
    result.current.applyMessage({ type: "update", stream_id: "old", sequence: 3, task: task({ revision: 99 }) });
  });
  expect(result.current.tasks).toEqual([]);
});

test("A14: stale history cannot erase a newer task update", () => {
  const { result } = renderHook(() => useTaskStore());
  act(() => {
    result.current.applyMessage({ type: "merge_one", task: task({ revision: 3 }) });
    result.current.applyMessage({ type: "history", tasks: [], knownRevisions: { t: 2 } });
  });
  expect(result.current.tasks[0]?.revision).toBe(3);
  act(() => result.current.applyMessage({ type: "history", tasks: [], knownRevisions: { t: 3 } }));
  expect(result.current.tasks).toEqual([]);
});

test("A04: requested history detail retries without blocking summary readiness", async () => {
  const summary = task({ status: "completed", revision: 2 });
  vi.spyOn(apiClient, "listTasks").mockResolvedValue([summary]);
  vi.spyOn(apiClient, "getTaskStatus").mockRejectedValueOnce(new Error("temporary failure")).mockResolvedValue({
    ...summary, request_params: null, result: { success: true, artifacts: [], outputs: {}, execution_trace: [] },
  });
  const { result } = renderHook(({ session }) => {
    const state = useTaskStore();
    const ready = useTaskHistory(session, state.store, state.applyMessage);
    return { ...state, ready };
  }, { initialProps: { session: "first" } });
  await act(async () => { await Promise.resolve(); });
  expect(result.current.ready).toBe(true);
  expect(apiClient.getTaskStatus).not.toHaveBeenCalled();
  let release!: () => void;
  await act(async () => { release = result.current.store.retainTaskDetails(summary.id); });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(result.current.ready).toBe(true);
  expect(result.current.tasks[0].detail_revision).toBe(2);
  act(() => release());
});

test("A17: caller cancellation during body read keeps the aborted classification", async () => {
  const controller = new AbortController();
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => ({
    ok: true, headers: new Headers({ "content-type": "application/json" }),
    json: () => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))),
  })));
  const pending = apiClient.translateSegments({ segments: [], target_language: "SimplifiedChinese" }, { signal: controller.signal }).catch(error => error);
  await Promise.resolve(); await Promise.resolve();
  controller.abort();
  await expect(pending).resolves.toMatchObject({ kind: "aborted" });
});

test("A20: download submission keeps the stable page URL despite an expiring direct URL", async () => {
  const download = vi.spyOn(executionService, "download").mockRejectedValue(new Error("stop after capturing request"));
  await expect(queueDownloadItems({ items: [{ url: "https://douyin.com/video/123", title: "title" }],
    extraInfo: { direct_src: "https://cdn.invalid/expired.mp4" }, downloadSubs: false, resolution: "best", codec: "best",
    lastAnalysis: null, remoteTasksReady: true, addTask: vi.fn(), addToHistory: vi.fn(),
  })).rejects.toThrow("stop after capturing request");
  expect(download.mock.calls[0][0].steps[0].params).toMatchObject({ url: "https://douyin.com/video/123" });
});

test("A13: leaving the editor aborts accepted segment work and rejects its late result", async () => {
  const response = deferred<Awaited<ReturnType<typeof editorService.transcribeSegment>>>();
  const transcribe = vi.spyOn(editorService, "transcribeSegment").mockReturnValue(response.promise);
  const addSegments = vi.fn();
  const { result, unmount } = renderHook(() => useSegmentProcessingActions({ video: { path: "E:/a.mp4", name: "a.mp4" }, addSegments }));
  let pending!: Promise<void>;
  act(() => { pending = result.current.transcribeRegion({ start: 0, end: 1 }, false); });
  const signal = transcribe.mock.calls[0][1]?.signal;
  unmount();
  expect(signal?.aborted).toBe(true);
  response.resolve({ status: "completed", data: { text: "late", segments: [] } });
  await pending;
  expect(addSegments).not.toHaveBeenCalled();
});

test("A01: document edits invalidate a pending translation", async () => {
  const response = deferred<Awaited<ReturnType<typeof editorService.translateSegments>>>();
  const translate = vi.spyOn(editorService, "translateSegments").mockReturnValue(response.promise);
  useEditorStore.getState().replaceEditorDocument({ video: null, subtitle: null, previewUrl: null, regions: translated });
  const { result } = renderHook(() => useSegmentProcessingActions({ video: null, addSegments: vi.fn() }));
  const pending = result.current.translateSegments(translated);
  act(() => useEditorStore.getState().updateRegionText("1", "new edit"));
  response.resolve({ status: "completed", segments: translated, language: "SimplifiedChinese", mode: "standard" });
  expect(await pending).toMatchObject({ segments: null, aborted: true });
  expect(translate.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test("A01: delayed smart-split settings cannot replace a newer document", async () => {
  const setting = deferred<number>();
  vi.spyOn(settingsService, "getSmartSplitTextLimit").mockReturnValue(setting.promise);
  const replaceRegionsWithUndo = vi.fn();
  const { result } = renderHook(() => useEditorActions({ video: null, subtitle: null, regions: translated,
    saveSubtitleFile: vi.fn(), replaceRegionsWithUndo }));
  let pending!: Promise<void>;
  act(() => { pending = result.current.handleSmartSplit(); });
  act(() => useEditorStore.getState().replaceEditorDocument({ video: null, subtitle: null, previewUrl: null, regions: [] }));
  await act(async () => { setting.resolve(5); await pending; });
  expect(replaceRegionsWithUndo).not.toHaveBeenCalled();
});

test("A01: late clipboard reads cannot replace segments in another document", async () => {
  const clipboard = deferred<string>();
  vi.stubGlobal("navigator", { clipboard: { readText: () => clipboard.promise } });
  const menu = vi.fn(), updateSegments = vi.fn();
  const { result } = renderHook(() => useContextMenuBuilder({ regions: translated, selectedIds: ["1"], video: null, subtitle: null,
    videoRef: { current: null }, selectSegment: vi.fn(), addSegment: vi.fn(), addSegments: vi.fn(), updateSegments,
    mergeSegments: vi.fn(), splitSegment: vi.fn(), deleteSegments: vi.fn(), setContextMenu: menu }));
  act(() => result.current.handleContextMenu(new MouseEvent("contextmenu"), "1"));
  const pending = menu.mock.calls[0][0].items.find((item: { label: string }) => item.label === "contextMenu.pasteReplace").onClick();
  act(() => useEditorStore.getState().replaceEditorDocument({ video: null, subtitle: null, previewUrl: null, regions: [] }));
  clipboard.resolve("replacement");
  await pending;
  expect(updateSegments).not.toHaveBeenCalled();
});

function prepareHistoryMove(direction: "undo" | "redo", regions = translated) {
  useEditorStore.getState().replaceEditorDocument({ video: null, subtitle: source, previewUrl: null, regions });
  useEditorStore.getState().updateRegionText("1", `${regions[0].text} edited`);
  if (direction === "redo") useEditorStore.getState().undo();
}

test.each(["undo", "redo"] as const)("MF26-02: %s invalidates asynchronous operations while preserving content revisions", (direction) => {
  prepareHistoryMove(direction);
  const operation = beginEditorAsyncOperation();
  useEditorStore.getState()[direction]();
  expect(operation.isCurrent()).toBe(false);
  expect(operation.signal.aborted).toBe(true);
  const { document } = useEditorStore.getState();
  expect(document.revision === document.savedRevision).toBe(direction === "undo");
  operation.finish();
});

test.each(["undo", "redo"] as const)("MF26-02: %s rejects late transcription and translation", async (direction) => {
  prepareHistoryMove(direction);
  const response = deferred<Awaited<ReturnType<typeof editorService.transcribeSegment>>>();
  const translation = deferred<Awaited<ReturnType<typeof editorService.translateSegments>>>();
  const transcribe = vi.spyOn(editorService, "transcribeSegment").mockReturnValue(response.promise);
  const translate = vi.spyOn(editorService, "translateSegments").mockReturnValue(translation.promise);
  const addSegments = vi.fn();
  const { result } = renderHook(() => useSegmentProcessingActions({ video: { path: "E:/a.mp4", name: "a.mp4" }, addSegments }));
  const pending = result.current.transcribeRegion({ start: 0, end: 1 }, false);
  const pendingTranslation = result.current.translateSegments(translated);
  act(() => useEditorStore.getState()[direction]());
  response.resolve({ status: "completed", data: { text: "late", segments: translated } });
  translation.resolve({ status: "completed", segments: translated, language: "SimplifiedChinese", mode: "standard" });
  await pending;
  expect(await pendingTranslation).toMatchObject({ segments: null, aborted: true });
  expect(addSegments).not.toHaveBeenCalled();
  expect(transcribe.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(translate.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test.each(["undo", "redo"] as const)("MF26-02: %s rejects late split settings and clipboard content", async (direction) => {
  prepareHistoryMove(direction, [{ id: "1", start: 0, end: 10, text: "This is a long subtitle sentence that must split into several readable parts after the settings resolve." }]);
  const activeRegions = useEditorStore.getState().document.regions;
  expect(smartSplitSubtitleSegments(activeRegions, { textLimit: 5 }).splitCount).toBeGreaterThan(0);
  const setting = deferred<number>(), clipboard = deferred<string>();
  vi.spyOn(settingsService, "getSmartSplitTextLimit").mockReturnValue(setting.promise);
  vi.stubGlobal("navigator", { clipboard: { readText: () => clipboard.promise } });
  const replaceRegionsWithUndo = vi.fn(), updateSegments = vi.fn(), menu = vi.fn();
  const { result: split } = renderHook(() => useEditorActions({ video: null, subtitle: source, regions: activeRegions, saveSubtitleFile: vi.fn(), replaceRegionsWithUndo }));
  const { result: context } = renderHook(() => useContextMenuBuilder({ regions: activeRegions, selectedIds: ["1"], video: null, subtitle: source,
    videoRef: { current: null }, selectSegment: vi.fn(), addSegment: vi.fn(), addSegments: vi.fn(), updateSegments,
    mergeSegments: vi.fn(), splitSegment: vi.fn(), deleteSegments: vi.fn(), setContextMenu: menu }));
  let splitting!: Promise<void>;
  act(() => { splitting = split.current.handleSmartSplit(); context.current.handleContextMenu(new MouseEvent("contextmenu"), "1"); });
  const pasting = menu.mock.calls[0][0].items.find((item: { label: string }) => item.label === "contextMenu.pasteReplace").onClick();
  act(() => useEditorStore.getState()[direction]());
  await act(async () => { setting.resolve(5); clipboard.resolve("late"); await splitting; await pasting; });
  expect(replaceRegionsWithUndo).not.toHaveBeenCalled();
  expect(updateSegments).not.toHaveBeenCalled();
});
