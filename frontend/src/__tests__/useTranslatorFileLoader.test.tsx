import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { useTranslatorFileLoader } from "../hooks/translator/useTranslatorFileLoader";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
import { useTranslatorStore } from "../stores/translatorStore";
import type { ElectronAPI } from "../contracts/desktopBridgeContract";
import { installElectronMock } from "./testUtils/electronMock";
import { buildTranslatorOutputPath } from "../hooks/translator/translatorFileHelpers";

describe("useTranslatorFileLoader", () => {
  beforeEach(() => {
    useTranslatorStore.setState({
      sourceSegments: [],
      targetSegments: [],
      originalTarget: undefined,
      glossary: [],
      sourceFileRef: null,
      targetLang: "SimplifiedChinese",
      mode: "standard",
      activeMode: null,
      resultMode: null,
      taskId: null,
      submissionPhase: "idle",
      localError: null,
    });

    installElectronMock({
      readFile: vi.fn(),
    });
  });

  test("keeps a manual draft across file switches and separates source revisions", async () => {
    const one = { path: "E:/sub/one.srt", name: "one.srt" };
    const two = { path: "E:/sub/two.srt", name: "two.srt" };
    const rows = [{ id: "1", start: 0, end: 1, text: "A" }];
    const { result } = renderHook(() => useTranslatorFileLoader());
    await act(() => result.current.handleFileUpload(one, rows));
    act(() => useTranslatorStore.getState().updateTargetSegment(0, "manual"));
    await act(() => result.current.handleFileUpload(two, rows));
    await act(() => result.current.handleFileUpload(one, [{ ...rows[0], text: "changed" }]));
    expect(useTranslatorStore.getState().targetSegments[0].text).toBe("");
    await act(() => result.current.handleFileUpload(one, rows));
    expect(useTranslatorStore.getState().targetSegments[0].text).toBe("manual");
  });

  test("does not restore stale translated subtitles when reloading the same path with changed content", async () => {
    const sourcePath = "E:/subs/demo.srt";
    const sourceRef = { path: sourcePath, name: "demo.srt" };
    const translatedPath = "E:/subs/demo_ZH-CN.srt";
    const electronAPI = (window as unknown as Window & { electronAPI: ElectronAPI }).electronAPI;

    useTranslatorStore.setState({
      sourceFileRef: { path: sourcePath, name: "demo.srt" },
      sourceSegments: [
        { id: "1", start: 0, end: 1, text: "old line" },
      ],
      targetSegments: [
        { id: "1", start: 0, end: 1, text: "旧翻译" },
      ],
      resultMode: "standard",
    });

    vi.mocked(electronAPI.readFile).mockImplementation(async (path: string) => {
      if (path === sourcePath) {
        return "1\n00:00:00,000 --> 00:00:01,000\nnew line\n";
      }
      if (path === translatedPath) {
        return "1\n00:00:00,000 --> 00:00:01,000\nstale translation\n";
      }
      return "";
    });

    const { result } = renderHook(() => useTranslatorFileLoader());

    await act(async () => {
      await result.current.handleFileUpload(sourceRef);
    });

    await waitFor(() => {
      expect(useTranslatorStore.getState().sourceSegments[0]?.text).toBe("new line");
    });

    expect(useTranslatorStore.getState().targetSegments[0]?.text).toBe("");
    expect(useTranslatorStore.getState().sourceFileRef).toEqual({
      path: sourcePath,
      name: "demo.srt",
    });
    expect(useTranslatorStore.getState().targetSubtitleRef).toBeNull();
    expect(useTranslatorStore.getState().resultMode).toBeNull();
    expect(electronAPI.readFile).toHaveBeenCalledTimes(1);
  });

  test("keeps autoload behavior when reloading the same path with unchanged content", async () => {
    const sourcePath = "E:/subs/demo.srt";
    const sourceRef = { path: sourcePath, name: "demo.srt" };
    const translatedPath = "E:/subs/demo_ZH-CN.srt";
    const electronAPI = (window as unknown as Window & { electronAPI: ElectronAPI }).electronAPI;

    useTranslatorStore.setState({
      sourceFileRef: { path: sourcePath, name: "demo.srt" },
      sourceSegments: [
        { id: "1", start: 0, end: 1, text: "same line" },
      ],
      targetSegments: [],
    });

    vi.mocked(electronAPI.readFile).mockImplementation(async (path: string) => {
      if (path === sourcePath) {
        return "1\n00:00:00,000 --> 00:00:01,000\nsame line\n";
      }
      if (path === translatedPath) {
        return "1\n00:00:00,000 --> 00:00:01,000\nloaded translation\n";
      }
      return "";
    });

    const { result } = renderHook(() => useTranslatorFileLoader());

    await act(async () => {
      await result.current.handleFileUpload(sourceRef);
    });

    await waitFor(() => {
      expect(useTranslatorStore.getState().targetSegments[0]?.text).toBe("loaded translation");
    });

    expect(useTranslatorStore.getState().sourceFileRef).toEqual({
      path: sourcePath,
      name: "demo.srt",
    });
    expect(useTranslatorStore.getState().targetSubtitleRef).toEqual({
      path: translatedPath,
      name: "demo_ZH-CN.srt",
    });
    expect(electronAPI.readFile).toHaveBeenCalledWith(translatedPath);
  });

  test("autoloads the canonical shortened path for a long source name", async () => {
    const sourcePath = `C:/exports/${"a".repeat(250)}.srt`;
    const sourceRef = { path: sourcePath, name: `${"a".repeat(250)}.srt` };
    const translatedPath = buildTranslatorOutputPath(sourcePath, "_ZH-CN");
    const electronAPI = (window as unknown as Window & { electronAPI: ElectronAPI }).electronAPI;

    vi.mocked(electronAPI.readFile).mockImplementation(async (path: string) => {
      if (path === sourcePath) {
        return "1\n00:00:00,000 --> 00:00:01,000\nsame line\n";
      }
      if (path === translatedPath) {
        return "1\n00:00:00,000 --> 00:00:01,000\nloaded translation\n";
      }
      return "";
    });

    const { result } = renderHook(() => useTranslatorFileLoader());
    await act(async () => {
      await result.current.handleFileUpload(sourceRef);
    });

    await waitFor(() => {
      expect(useTranslatorStore.getState().targetSegments[0]?.text).toBe("loaded translation");
    });
    expect(electronAPI.readFile).toHaveBeenCalledWith(translatedPath);
  });

  test("autoloads the adjacent translation for a task-owned transcript", async () => {
    const sourcePath = "E:/subs/.mediaflow-tasks/task-a/transcribe/demo.srt";
    const translatedPath = "E:/subs/demo_ZH-CN.srt";
    const electronAPI = (window as unknown as Window & { electronAPI: ElectronAPI }).electronAPI;
    vi.mocked(electronAPI.readFile).mockImplementation(async (path: string) => {
      if (path === sourcePath) return "1\n00:00:00,000 --> 00:00:01,000\nsource\n";
      if (path === translatedPath) return "1\n00:00:00,000 --> 00:00:01,000\n译文\n";
      return "";
    });
    const { result } = renderHook(() => useTranslatorFileLoader());
    await act(async () => { await result.current.handleFileUpload({ path: sourcePath, name: "demo.srt" }); });
    expect(useTranslatorStore.getState().targetSegments[0]?.text).toBe("译文");
    expect(useTranslatorStore.getState().targetSubtitleRef?.path).toBe(translatedPath);
  });
});
