import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useTranscriberCommands } from "../hooks/transcriber/useTranscriberCommands";
import { settingsService } from "../services/domain/settingsService";
import { fileService } from "../services/fileService";
import { toElectronFile } from "../services/ui/mediaReference";
import type { TranscribeResult } from "../types/transcriber";
import { clearElectronMock, installElectronMock } from "./testUtils/electronMock";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../context/taskContext", () => ({ useTaskActions: () => ({ addTask: vi.fn() }) }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("../utils/toast", () => ({ toast: toasts }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); clearElectronMock(); });

const original: TranscribeResult = {
  segments: [{ id: "1", start: 0, end: 30, text: "这是一段需要切分的长字幕。这里还有另一句需要切分的长字幕。最后再补充一句话。" }],
  text: "original", language: "zh", video_ref: { path: "E:/audit/first.mp4", name: "first.mp4" },
  subtitle_ref: { path: "E:/audit/first.srt", name: "first.srt" },
};
const file = toElectronFile(original.video_ref!);
function args(result: TranscribeResult, setResult: (result: TranscribeResult | null) => void) {
  return { result, setResult, file, engine: "builtin" as const, model: "base", device: "cpu",
    setFile: vi.fn(), setCurrentTranscriptionTaskId: vi.fn(), setExecutionMode: vi.fn(), setIsUploading: vi.fn(), setIsSmartSplitting: vi.fn() };
}

test("a smart split sends the saved subtitle version to translation", async () => {
  const saved = { size: 250, file_version: "250:2" };
  installElectronMock({ inspectMedia: vi.fn(async () => saved), writeFile: vi.fn(async () => true) });
  vi.spyOn(settingsService, "getSmartSplitTextLimit").mockResolvedValue(8);
  const setResult = vi.fn();
  const source = { ...original, subtitle_ref: { ...original.subtitle_ref!, size: 150, file_version: "150:1" } };
  const { result } = renderHook(() => useTranscriberCommands(args(source, setResult)));
  await act(() => result.current.smartSplitSegments());
  expect(setResult).toHaveBeenCalledWith(expect.objectContaining({
    subtitle_ref: expect.objectContaining({ path: source.subtitle_ref.path, ...saved }),
  }));
});

test("a failed subtitle write leaves the previous transcription result intact and reports failure", async () => {
  installElectronMock();
  vi.spyOn(settingsService, "getSmartSplitTextLimit").mockResolvedValue(8);
  const write = vi.spyOn(fileService, "writeFileIfUnchanged").mockResolvedValue({ status: "error", message: "write failed" });
  const setResult = vi.fn();
  const { result } = renderHook(() => useTranscriberCommands(args(original, setResult)));
  await act(async () => { await result.current.smartSplitSegments(); });
  expect(write).toHaveBeenCalled();
  expect(setResult).not.toHaveBeenCalled();
  expect(toasts.success).not.toHaveBeenCalled();
  expect(toasts.error).toHaveBeenCalledWith("results.smartSplitError");
});

test("a split awaiting settings cannot write or apply its result after the transcription changes", async () => {
  installElectronMock();
  let resolve!: (value: number) => void;
  vi.spyOn(settingsService, "getSmartSplitTextLimit").mockReturnValue(new Promise((done) => { resolve = done; }));
  const write = vi.spyOn(fileService, "writeFileIfUnchanged").mockResolvedValue({ status: "saved", version: "v2" });
  const setResult = vi.fn();
  const { result, rerender } = renderHook(({ current }) => useTranscriberCommands(args(current, setResult)), { initialProps: { current: original } });
  let pending!: Promise<void>;
  act(() => { pending = result.current.smartSplitSegments(); });
  rerender({ current: { ...original, subtitle_ref: { path: "E:/audit/second.srt", name: "second.srt" } } });
  await act(async () => { resolve(8); await pending; });
  expect(write).not.toHaveBeenCalled();
  expect(setResult).not.toHaveBeenCalled();
  expect(toasts.success).not.toHaveBeenCalled();
});

test("a split already writing the old subtitle cannot replace the newly selected transcription", async () => {
  installElectronMock();
  let resolve!: (value: { status: "saved"; version: string }) => void;
  vi.spyOn(settingsService, "getSmartSplitTextLimit").mockResolvedValue(8);
  const write = vi.spyOn(fileService, "writeFileIfUnchanged").mockReturnValue(new Promise((done) => { resolve = done; }));
  const setResult = vi.fn();
  const { result, rerender } = renderHook(({ current }) => useTranscriberCommands(args(current, setResult)), { initialProps: { current: original } });
  let pending!: Promise<void>;
  await act(async () => { pending = result.current.smartSplitSegments(); await Promise.resolve(); });
  expect(write).toHaveBeenCalled();
  rerender({ current: { ...original, subtitle_ref: { path: "E:/audit/second.srt", name: "second.srt" } } });
  await act(async () => { resolve({ status: "saved", version: "v2" }); await pending; });
  expect(setResult).not.toHaveBeenCalled();
});

test("split keeps an externally edited subtitle untouched", async () => {
  const api = installElectronMock({ readFile: vi.fn(async () => "external edit") });
  vi.spyOn(settingsService, "getSmartSplitTextLimit").mockResolvedValue(8);
  const setResult = vi.fn();
  const { result } = renderHook(() => useTranscriberCommands(args(original, setResult)));
  await act(() => result.current.smartSplitSegments());
  expect(api.writeFileIfUnchanged).not.toHaveBeenCalled();
  expect(setResult).not.toHaveBeenCalled();
  expect(toasts.warning).toHaveBeenCalled();
});
