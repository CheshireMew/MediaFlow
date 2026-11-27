import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { DESKTOP_FILE_SYSTEM_CHANNELS as channels } from "../contracts/desktopFileSystemContract";
import type { TextFileSnapshot, TextFileWriteResult, SaveFileDialogResult } from "../contracts/desktopFileSystemContract";
import { useEditorFileLoader } from "../hooks/editor/useEditorFileLoader";
import { useEditorSubtitleActions } from "../hooks/editor/useEditorSubtitleActions";
import { useEditorStore } from "../stores/editorStore";
import { ConfirmationProvider } from "../components/ui/ConfirmationProvider";
import { installElectronMock } from "./testUtils/electronMock";
import { resetEditorStoreForTests } from "./testFixtures";

const context = vi.hoisted(() => ({ root: "", savePath: "", handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>() }));
vi.mock("electron", () => ({ app: { getAppPath: () => context.root },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: context.savePath }) },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => context.handlers.set(channel, handler), on: vi.fn() } }));
vi.mock("../../electron/desktopRuntime", () => ({ resolveDesktopRuntimeDataRoot: () => context.root, resolveDesktopWorkspaceDir: () => context.root }));
vi.mock("../../electron/ipc/file-access", () => ({ desktopFileAccess: {
  assertRendererReadAccess: vi.fn(), assertRendererWriteAccess: vi.fn(), grantRendererReadFile: vi.fn(), grantRendererWriteFile: vi.fn(),
} }));

beforeEach(async () => {
  resetEditorStoreForTests();
  const parent = path.resolve("../.tmp/project-steward-repair-20261126");
  await fs.mkdir(parent, { recursive: true });
  context.root = await fs.mkdtemp(path.join(parent, "editor-ipc-"));
  context.handlers.clear();
  (await import("../../electron/ipc/dialog-handlers")).registerDialogHandlers();
  const invoke = <T,>(channel: string, ...args: unknown[]) => context.handlers.get(channel)!({ sender: { id: 1 } }, ...args) as Promise<T>;
  installElectronMock({
    readFileSnapshot: vi.fn((file) => invoke<TextFileSnapshot | null>(channels.readTextFileSnapshot, file)),
    writeFileIfUnchanged: vi.fn((file, content, version) => invoke<TextFileWriteResult>(channels.writeTextFileIfUnchanged, file, content, version)),
    showSaveDialog: vi.fn((options) => invoke<SaveFileDialogResult>(channels.saveFileDialog, options)),
    getFileSize: vi.fn().mockResolvedValue(0),
  });
  useEditorStore.getState().replaceEditorDocument({ video: { path: path.join(context.root, "video.mp4"), name: "video.mp4" }, subtitle: null, previewUrl: null, regions: [] });
});

test("MF26-07: load, conflicting save and Save As keep both disk and editor versions through IPC", async () => {
  const original = path.join(context.root, "subtitle.srt");
  const srt = (text: string) => `1\n00:00:00,000 --> 00:00:01,000\n${text}\n\n`;
  await fs.writeFile(original, srt("original"));
  const { result: loader } = renderHook(() => useEditorFileLoader(), { wrapper: ConfirmationProvider });
  await act(async () => { expect(await loader.current.loadSubtitleFromPath({ path: original, name: "subtitle.srt" })).toBe(true); });
  expect(useEditorStore.getState().document.subtitleVersion).toMatch(/^[a-f0-9]{64}$/);
  const id = String(useEditorStore.getState().document.regions[0].id);
  act(() => useEditorStore.getState().updateRegionText(id, "editor draft"));
  await fs.writeFile(original, srt("external edit"));
  const { result: saver } = renderHook(() => useEditorSubtitleActions());
  await act(async () => { expect(await saver.current.saveSubtitleFile(useEditorStore.getState().document.regions)).toBe(false); });
  expect(await fs.readFile(original, "utf-8")).toContain("external edit");
  expect(useEditorStore.getState().document.regions[0].text).toBe("editor draft");
  expect(useEditorStore.getState().document.revision).not.toBe(useEditorStore.getState().document.savedRevision);
  context.savePath = path.join(context.root, "draft.srt");
  await act(async () => { expect(await saver.current.saveSubtitleFile(useEditorStore.getState().document.regions, true)).toBe(context.savePath); });
  expect(await fs.readFile(context.savePath, "utf-8")).toContain("editor draft");
  expect(await fs.readFile(original, "utf-8")).toContain("external edit");
  const document = useEditorStore.getState().document;
  expect(document.revision).toBe(document.savedRevision);
  expect(document.subtitle?.path).toBe(context.savePath);
});

test("a recovered legacy draft without a disk version can still use normal Save", async () => {
  const original = path.join(context.root, "legacy.srt");
  await fs.writeFile(original, "1\n00:00:00,000 --> 00:00:01,000\nold disk text");
  useEditorStore.getState().replaceEditorDocument({ video: null,
    subtitle: { path: original, name: "legacy.srt" }, previewUrl: null,
    regions: [{ id: "1", start: 0, end: 1, text: "recovered draft" }] });
  useEditorStore.getState().updateRegionText("1", "recovered unsaved edit");
  expect(useEditorStore.getState().document.subtitleVersion).toBeNull();
  const { result } = renderHook(() => useEditorSubtitleActions());
  await act(async () => {
    expect(await result.current.saveSubtitleFile(useEditorStore.getState().document.regions)).toBe(original);
  });
  expect(await fs.readFile(original, "utf-8")).toContain("recovered unsaved edit");
  const document = useEditorStore.getState().document;
  expect(document.subtitleVersion).toMatch(/^[a-f0-9]{64}$/);
  expect(document.savedRevision).toBe(document.revision);
});
