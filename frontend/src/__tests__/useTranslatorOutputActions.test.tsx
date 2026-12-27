import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTranslatorEditorNavigationPayload,
  useTranslatorOutputActions,
} from "../hooks/translator/useTranslatorOutputActions";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
import { resolveNavigationMediaPayload } from "../services/ui/navigation";
import { useTranslatorStore } from "../stores/translatorStore";
import { toSRT } from "../utils/subtitleParser";
import { installElectronMock } from "./testUtils/electronMock";

describe("useTranslatorOutputActions", () => {
  it.each(["new TXT export", "restored TXT reference"])("keeps plain text intact when opening editor after %s", async (scenario) => {
    const writes = new Map<string, string>();
    const electronApi = installElectronMock({
      getFileSize: vi.fn().mockResolvedValue(100),
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: "E:/subs/export.txt" }),
      writeFile: vi.fn(async (path: string, text: string) => { writes.set(path, text); return true; }),
    });
    if (scenario === "restored TXT reference") {
      writes.set("E:/subs/export.txt", "plain export");
      useTranslatorStore.setState({ targetSubtitleRef: { path: "E:/subs/export.txt", name: "export.txt", type: "text/plain" } });
    }
    const { result } = renderHook(() => useTranslatorOutputActions());
    if (scenario === "new TXT export") await act(async () => { await result.current.exportSRT(); });
    const original = writes.get("E:/subs/export.txt");
    await act(async () => { await result.current.handleOpenInEditor(); });
    expect(writes.get("E:/subs/export.txt")).toBe(original);
    expect(useTranslatorStore.getState().targetSubtitleRef?.path).toBe("E:/subs/demo_ZH-CN.srt");
    expect(electronApi.writeFile).toHaveBeenLastCalledWith("E:/subs/demo_ZH-CN.srt", expect.stringContaining("-->"));
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    useTranslatorStore.setState({
      sourceSegments: [{ id: "1", start: 0, end: 1, text: "hello" }],
      targetSegments: [{ id: "1", start: 0, end: 1, text: "你好" }],
      originalTarget: undefined,
      glossary: [],
      sourceFileRef: { path: "E:/subs/demo.srt", name: "demo.srt" },
      targetSubtitleRef: {
        path: "E:/subs/demo_ZH-CN.srt",
        name: "demo_ZH-CN.srt",
        type: "application/x-subrip",
      },
      targetLang: "SimplifiedChinese",
      mode: "standard",
      activeMode: null,
      resultMode: "standard",
      resultLanguage: "SimplifiedChinese",
      taskId: null,
      submissionPhase: "idle",
      localError: null,
    });

    installElectronMock({
      getFileSize: vi.fn(async (targetPath: string) => {
        if (targetPath === "E:/subs/demo.mp4") {
          return 1024;
        }
        throw new Error(`Missing file: ${targetPath}`);
      }),
      writeFile: vi.fn().mockResolvedValue(undefined),
    });
  });

  it("exports the current result's language after the next translation options change", async () => {
    useTranslatorStore.setState({ targetSubtitleRef: null, targetLang: "Japanese", mode: "intelligent" });
    const electronApi = installElectronMock({ showSaveDialog: vi.fn().mockResolvedValue({ canceled: true }) });
    const { result } = renderHook(() => useTranslatorOutputActions());
    await act(async () => result.current.exportSRT());
    expect(electronApi.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "E:/subs/demo_ZH-CN.srt" }));
  });

  it("keeps proofread output separate from the selected translation mode", async () => {
    useTranslatorStore.setState({ targetSubtitleRef: null, resultMode: "proofread", resultLanguage: null,
      mode: "standard", targetLang: "Japanese" });
    const electronApi = installElectronMock({ showSaveDialog: vi.fn().mockResolvedValue({ canceled: true }) });
    const { result } = renderHook(() => useTranslatorOutputActions());
    await act(async () => result.current.exportSRT());
    expect(electronApi.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "E:/subs/demo_PR.srt" }));
  });

  it("does not invent a language for a legacy result without language metadata", async () => {
    useTranslatorStore.setState({ targetSubtitleRef: null, resultMode: "standard", resultLanguage: null, targetLang: "Japanese" });
    const electronApi = installElectronMock({ showSaveDialog: vi.fn().mockResolvedValue({ canceled: true }) });
    const { result } = renderHook(() => useTranslatorOutputActions());
    await act(async () => result.current.exportSRT());
    expect(electronApi.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "E:/subs/demo_translated.srt" }));
  });

  it("blocks placeholder exports and does not overwrite an externally edited translation", async () => {
    const api = installElectronMock({ readFile: vi.fn(async () => "newer contents"), getFileSize: vi.fn(async () => 0) });
    const { result } = renderHook(() => useTranslatorOutputActions());
    await act(() => result.current.handleOpenInEditor());
    expect(api.writeFileIfUnchanged).not.toHaveBeenCalled();
    act(() => useTranslatorStore.getState().setTargetSegments([{ id: "1", start: 0, end: 1, text: " " }]));
    await act(() => result.current.exportSRT());
    expect(api.showSaveDialog).not.toHaveBeenCalled();
  });

  it("ignores an older translator Save As dialog after a newer export", async () => {
    let finish!: (selection: { canceled: boolean; filePath: string }) => void;
    const api = installElectronMock({
      showSaveDialog: vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
        .mockResolvedValueOnce({ canceled: false, filePath: "E:/subs/new.srt" }),
      writeFile: vi.fn().mockResolvedValue(true),
    });
    const { result } = renderHook(() => useTranslatorOutputActions());
    const older = result.current.exportSRT();
    await act(() => result.current.exportSRT());
    await act(async () => {
      finish({ canceled: false, filePath: "E:/subs/old.srt" });
      await older;
    });
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    expect(api.writeFileIfUnchanged).toHaveBeenCalledWith("E:/subs/new.srt", expect.any(String), null);
    expect(useTranslatorStore.getState().targetSubtitleRef?.path).toBe("E:/subs/new.srt");
  });

  it("saves edits made while a translation is being written without adopting external changes", async () => {
    const path = "E:/subs/demo_ZH-CN.srt";
    let disk = toSRT(useTranslatorStore.getState().targetSegments);
    let release!: () => void;
    let started!: () => void;
    const startedWriting = new Promise<void>((resolve) => { started = resolve; });
    const pause = new Promise<void>((resolve) => { release = resolve; });
    const api = installElectronMock({
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: path }),
      readFile: vi.fn(async () => disk),
      writeFile: vi.fn(async (_path: string, text: string) => {
        started();
        await pause;
        disk = text;
        return true;
      }),
    });
    const { result } = renderHook(() => useTranslatorOutputActions());
    const edit = (text: string) => act(() => useTranslatorStore.getState().updateTargetSegment(0, text));
    edit("first edit");
    const saving = result.current.exportSRT();
    await startedWriting;
    edit("second edit");
    await act(async () => {
      release();
      await saving;
      await result.current.exportSRT();
    });
    expect(disk).toContain("second edit");
    edit("manual change");
    disk = "external change";
    await act(() => result.current.exportSRT());
    expect(api.writeFile).toHaveBeenCalledTimes(2);
    expect(disk).toBe("external change");
    expect(useTranslatorStore.getState().targetSegments[0].text).toBe("manual change");
  });

  it("prefers target subtitle ref when navigating to editor", async () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const electronApi = installElectronMock({
      getFileSize: vi.fn(async (targetPath: string) => {
        if (targetPath === "E:/subs/demo.mp4") {
          return 1024;
        }
        throw new Error(`Missing file: ${targetPath}`);
      }),
      writeFile: vi.fn().mockResolvedValue(undefined),
    });
    const { result } = renderHook(() => useTranslatorOutputActions());

    await act(async () => {
      await result.current.handleOpenInEditor();
    });

    expect(electronApi.writeFile).toHaveBeenCalledWith(
      "E:/subs/demo_ZH-CN.srt",
      expect.any(String),
    );

    const event = dispatchSpy.mock.calls[0]?.[0] as CustomEvent;
    expect(event.type).toBe("mediaflow:navigate");
    expect(event.detail).toEqual(
      expect.objectContaining({
        destination: "editor",
        payload: expect.objectContaining({
          subtitle_ref: expect.objectContaining({
            path: "E:/subs/demo_ZH-CN.srt",
            name: "demo_ZH-CN.srt",
            type: "application/x-subrip",
          }),
        }),
      }),
    );
  });

  it("opens translated subtitles in the editor when no related video exists", async () => {
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    const electronApi = installElectronMock({ getFileSize: vi.fn().mockResolvedValue(0), writeFile: vi.fn().mockResolvedValue(true) });
    const { result } = renderHook(() => useTranslatorOutputActions());
    await act(async () => { await result.current.handleOpenInEditor(); });
    expect(electronApi.writeFile).toHaveBeenCalledWith('E:/subs/demo_ZH-CN.srt', expect.stringContaining('你好'));
    const event = dispatchSpy.mock.calls[0][0] as CustomEvent;
    expect(event.detail.payload).toMatchObject({ video_ref: null, subtitle_ref: { path: 'E:/subs/demo_ZH-CN.srt' } });
  });

  it("uses a transport stream sibling when the subtitle keeps the media suffix", async () => {
    useTranslatorStore.setState({
      sourceFileRef: { path: "E:/subs/demo.ts.srt", name: "demo.ts.srt" },
    });
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    const electronApi = installElectronMock({
      getFileSize: vi.fn(async (targetPath: string) => {
        if (targetPath === "E:/subs/demo.ts") {
          return 1024;
        }
        throw new Error(`Missing file: ${targetPath}`);
      }),
      writeFile: vi.fn().mockResolvedValue(undefined),
    });
    const { result } = renderHook(() => useTranslatorOutputActions());

    await act(async () => {
      await result.current.handleOpenInEditor();
    });

    expect(electronApi.writeFile).toHaveBeenCalledWith(
      "E:/subs/demo_ZH-CN.srt",
      expect.any(String),
    );
    expect(alertSpy).not.toHaveBeenCalled();

    const event = dispatchSpy.mock.calls[0]?.[0] as CustomEvent;
    expect(event.detail.payload.video_ref.path).toBe("E:/subs/demo.ts");
  });

  it("builds editor navigation payloads with canonical subtitle refs", () => {
    expect(
      createTranslatorEditorNavigationPayload({
        video: { path: "E:/workspace/demo.mp4", name: "demo.mp4" },
        subtitle: {
          path: "E:/canonical/demo_ZH-CN.srt",
          name: "demo_ZH-CN.srt",
          type: "application/x-subrip",
        },
      }),
    ).toEqual({
      video_ref: {
        path: "E:/workspace/demo.mp4",
        name: "demo.mp4",
        size: undefined,
        type: undefined,
        media_id: undefined,
        media_kind: undefined,
        role: undefined,
        origin: undefined,
      },
      subtitle_ref: {
        path: "E:/canonical/demo_ZH-CN.srt",
        name: "demo_ZH-CN.srt",
        type: "application/x-subrip",
        size: undefined,
        media_id: undefined,
        media_kind: undefined,
        role: undefined,
        origin: undefined,
      },
    });
    expect(
      resolveNavigationMediaPayload(
        createTranslatorEditorNavigationPayload({
          video: { path: "E:/workspace/demo.mp4", name: "demo.mp4" },
          subtitle: {
            path: "E:/canonical/demo_ZH-CN.srt",
            name: "demo_ZH-CN.srt",
            type: "application/x-subrip",
          },
        }),
      ),
    ).toEqual({
      videoRef: {
        path: "E:/workspace/demo.mp4",
        name: "demo.mp4",
        size: undefined,
        type: undefined,
        media_id: undefined,
        media_kind: undefined,
        role: undefined,
        origin: undefined,
      },
      subtitleRef: {
        path: "E:/canonical/demo_ZH-CN.srt",
        name: "demo_ZH-CN.srt",
        size: undefined,
        type: "application/x-subrip",
        media_id: undefined,
        media_kind: undefined,
        role: undefined,
        origin: undefined,
      },
    });
  });
});
