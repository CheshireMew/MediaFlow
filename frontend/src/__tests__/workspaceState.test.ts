import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushWorkspaceState,
  flushWorkspaceStateForShutdown,
  initializeWorkspaceState,
  readWorkspaceStateValue,
  resetWorkspaceStateForTests,
  writeWorkspaceStateValue,
} from "../services/persistence/workspaceState";
import {
  clearElectronMock,
  installElectronMock,
} from "./testUtils/electronMock";

describe("workspaceState", () => {
  it("rejects a failed initial read and preserves the old document when recovery is retried", async () => {
    const old = { "editor-storage": { unsaved: "previous document" } };
    const reader = vi.fn().mockRejectedValueOnce(new Error("temporary read failure"))
      .mockResolvedValueOnce(JSON.stringify(old));
    const electronApi = installElectronMock({ readWorkspaceState: reader });
    await expect(initializeWorkspaceState()).rejects.toThrow("temporary read failure");
    writeWorkspaceStateValue("mediaflow:last-route", "translator");
    await flushWorkspaceState();
    expect(electronApi.writeWorkspaceState).not.toHaveBeenCalled();
    await initializeWorkspaceState();
    expect(readWorkspaceStateValue("editor-storage")).toEqual(old["editor-storage"]);
    const write = vi.mocked(electronApi.writeWorkspaceState).mock.calls[0];
    expect(JSON.parse(write[0]).operations).toEqual([{ op: "set", path: ["mediaflow:last-route"], value: "translator" }]);
  });
  beforeEach(() => {
    clearElectronMock();
    resetWorkspaceStateForTests();
  });

  it("uses the dedicated desktop workspace file when the bridge is available", async () => {
    const electronApi = installElectronMock({
      readWorkspaceState: vi.fn().mockResolvedValue(
        JSON.stringify({ "mediaflow:last-route": "translator" }),
      ),
    });

    await initializeWorkspaceState();
    expect(readWorkspaceStateValue("mediaflow:last-route")).toBe("translator");

    writeWorkspaceStateValue("editor-storage", { documentId: "one" });
    await flushWorkspaceState();

    expect(electronApi.writeWorkspaceState).toHaveBeenCalledWith(
      expect.stringContaining('"editor-storage"'),
      expect.any(String),
      expect.any(Number),
      "editor-storage",
    );
    expect(localStorage.getItem("mediaflow:workspace-state:v1")).toBeNull();
  });

  it("waits for an in-flight write and persists mutations made while it was pending", async () => {
    let releaseFirstWrite: (written: boolean) => void = () => undefined;
    const firstWrite = new Promise<boolean>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const electronApi = installElectronMock({
      writeWorkspaceState: vi.fn()
        .mockReturnValueOnce(firstWrite)
        .mockResolvedValue(true),
    });
    await initializeWorkspaceState();

    writeWorkspaceStateValue("editor-storage", { documentId: "first" });
    const initialFlush = flushWorkspaceState();
    await Promise.resolve();
    writeWorkspaceStateValue("editor-storage", { documentId: "latest" });

    let shutdownFinished = false;
    const shutdown = flushWorkspaceStateForShutdown().then((result) => {
      shutdownFinished = true;
      return result;
    });
    await Promise.resolve();
    expect(shutdownFinished).toBe(false);

    releaseFirstWrite(true);
    await initialFlush;
    await expect(shutdown).resolves.toBe(true);

    const writes = vi.mocked(electronApi.writeWorkspaceState).mock.calls;
    expect(writes).toHaveLength(2);
    expect(JSON.parse(writes[1][0])).toEqual({
      format: "mediaflow-workspace-patch-v1",
      operations: [{
        op: "set",
        path: ["editor-storage", "documentId"],
        value: "latest",
      }],
    });
  });

  it("checks the document again when the preferences save finishes last", async () => {
    const api = installElectronMock();
    await initializeWorkspaceState();
    const prefs = await import("../services/persistence/uiStateSettings");
    const { settingsService } = await import("../services/domain/settingsService");
    const { flushPersistenceForShutdown } = await import("../services/persistence/shutdownPersistence");
    let release!: () => void;
    const save = vi.spyOn(settingsService, "patchUiState").mockImplementation(() =>
      new Promise(resolve => { release = () => resolve(null as never); }));
    prefs.initializeUiStateSettings({ ui_state: {} } as never);
    prefs.writeUiStateValue("demo", 1);
    writeWorkspaceStateValue("editor-storage", { edit: 1 });
    const closing = flushPersistenceForShutdown();
    await new Promise(resolve => setTimeout(resolve, 0));
    writeWorkspaceStateValue("editor-storage", { edit: 2 });
    release();
    expect(await closing).toBe(true);
    expect(vi.mocked(api.writeWorkspaceState).mock.calls.at(-1)?.[0]).toContain('"value":2');
    save.mockRestore();
    prefs.resetUiStateSettingsForTests();
  });

  it("serializes a close flush behind an older asynchronous write", async () => {
    let releaseFirstWrite: (written: boolean) => void = () => undefined;
    const firstWrite = new Promise<boolean>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const electronApi = installElectronMock({
      writeWorkspaceState: vi.fn().mockReturnValue(firstWrite),
    });
    await initializeWorkspaceState();

    writeWorkspaceStateValue("editor-storage", { documentId: "first" });
    const initialFlush = flushWorkspaceState();
    await Promise.resolve();
    writeWorkspaceStateValue("editor-storage", { documentId: "latest" });

    const closeFlush = flushWorkspaceStateForShutdown();
    releaseFirstWrite(true);
    await initialFlush;
    await expect(closeFlush).resolves.toBe(true);
    expect(electronApi.writeWorkspaceState).toHaveBeenCalledTimes(2);
    const finalWrite = vi.mocked(electronApi.writeWorkspaceState).mock.calls.at(-1);
    expect(finalWrite?.slice(1)).toEqual([expect.any(String), expect.any(Number), "editor-storage"]);
    expect(JSON.parse(finalWrite?.[0] ?? "{}")).toEqual({
      format: "mediaflow-workspace-patch-v1",
      operations: [{
        op: "set",
        path: ["editor-storage", "documentId"],
        value: "latest",
      }],
    });
  });

  it("writes only the changed subtitle field after the initial snapshot", async () => {
    const electronApi = installElectronMock();
    await initializeWorkspaceState();
    const regions = Array.from({ length: 1_000 }, (_, index) => ({
      id: String(index),
      start: index,
      end: index + 0.5,
      text: `subtitle-${index}`,
    }));
    const initial = { document: { regions }, selectedIds: [] };
    writeWorkspaceStateValue("editor-storage", initial);
    await flushWorkspaceState();
    const writeWorkspaceStateMock = vi.mocked(electronApi.writeWorkspaceState);
    writeWorkspaceStateMock.mockClear();

    const updatedRegions = [...regions];
    updatedRegions[500] = { ...updatedRegions[500], text: "changed" };
    const updated = { document: { regions: updatedRegions }, selectedIds: [] };
    writeWorkspaceStateValue("editor-storage", updated);
    await flushWorkspaceState();

    const serializedPatch = writeWorkspaceStateMock.mock.calls[0][0];
    const patch = JSON.parse(serializedPatch);
    expect(patch).toEqual({
      format: "mediaflow-workspace-patch-v1",
      operations: [{
        op: "set",
        path: ["editor-storage", "document", "regions", 500, "text"],
        value: "changed",
      }],
    });
    expect(serializedPatch.length).toBeLessThan(JSON.stringify(updated).length / 10);
  });

  it("uses JSON semantics before diffing optional fields", async () => {
    const electronApi = installElectronMock();
    await initializeWorkspaceState();

    writeWorkspaceStateValue("editor-storage", {
      video: {
        path: "E:/media/demo.mp4",
        name: "demo.mp4",
        size: 42,
      },
    });
    await flushWorkspaceState();
    vi.mocked(electronApi.writeWorkspaceState).mockClear();

    writeWorkspaceStateValue("editor-storage", {
      video: {
        path: "E:/media/demo.mp4",
        name: "demo.mp4",
        size: undefined,
        type: undefined,
      },
    });
    await flushWorkspaceState();

    const serializedPatch = vi.mocked(electronApi.writeWorkspaceState).mock.calls[0][0];
    expect(JSON.parse(serializedPatch)).toEqual({
      format: "mediaflow-workspace-patch-v1",
      operations: [{
        op: "delete",
        path: ["editor-storage", "video", "size"],
      }],
    });
  });

  it("reuses unchanged subtitle data when only the selection changes", async () => {
    const electronApi = installElectronMock();
    await initializeWorkspaceState();
    let reads = 0;
    const document = { regions: [{ id: '1', start: 0, end: 1, get text() { reads++; return 'subtitle'; } }] };
    writeWorkspaceStateValue('editor-storage', { document, selectedIds: [] });
    writeWorkspaceStateValue('translator-storage', { segments: [{ get text() { reads++; return 'translation'; } }] });
    await flushWorkspaceState();
    const initialReads = reads;
    vi.mocked(electronApi.writeWorkspaceState).mockClear();
    writeWorkspaceStateValue('editor-storage', { document, selectedIds: ['1'] });
    await flushWorkspaceState();
    expect(reads).toBe(initialReads);
    expect(JSON.parse(vi.mocked(electronApi.writeWorkspaceState).mock.calls[0][0]).operations).toEqual([
      { op: 'set', path: ['editor-storage', 'selectedIds'], value: ['1'] },
    ]);
  });

  it("persists workspace state outside user settings", async () => {
    await initializeWorkspaceState();
    writeWorkspaceStateValue("editor-storage", { documentId: "one" });
    expect(readWorkspaceStateValue("editor-storage")).toEqual({
      documentId: "one",
    });

    await flushWorkspaceState();
    expect(localStorage.getItem("mediaflow:workspace-state:v1")).toContain(
      "editor-storage",
    );
  });
});
