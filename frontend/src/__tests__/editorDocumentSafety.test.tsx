import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmationProvider } from "../components/ui/ConfirmationProvider";
import { useEditorFileLoader } from "../hooks/editor/useEditorFileLoader";
import { useEditorSubtitleActions } from "../hooks/editor/useEditorSubtitleActions";
import { useEditorStore } from "../stores/editorStore";
import { resetEditorStoreForTests } from "./testFixtures";
import { installElectronMock } from "./testUtils/electronMock";
import i18n from "../i18n";

const video = { path: "E:/audit/demo.mp4", name: "demo.mp4" };
const subtitle = { path: "E:/audit/demo.srt", name: "demo.srt" };
const regions = [{ id: "1", start: 0, end: 1, text: "original" }];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("editor document safety", () => {
  beforeEach(() => {
    resetEditorStoreForTests();
    useEditorStore.getState().replaceEditorDocument({ video, subtitle, previewUrl: null, regions });
  });

  it.each(["video", "subtitle"] as const)("protects dirty history when reopening the same %s", async (kind) => {
    installElectronMock({ readFile: vi.fn().mockResolvedValue("1\n00:00:00,000 --> 00:00:01,000\ndisk\n") });
    useEditorStore.getState().updateRegionText("1", "unsaved");
    const before = useEditorStore.getState();
    const { result } = renderHook(() => useEditorFileLoader(), { wrapper: ConfirmationProvider });
    let loading!: Promise<boolean>;
    act(() => { loading = kind === "video"
      ? result.current.loadMediaAndResources(video)
      : result.current.loadSubtitleFromPath(subtitle); });
    fireEvent.click(await screen.findByRole("button", {
      name: i18n.t("document.discardChangesCancel", { ns: "editor" }),
    }));
    await act(async () => { expect(await loading).toBe(false); });
    expect(useEditorStore.getState().document).toBe(before.document);
    expect(useEditorStore.getState().past).toBe(before.past);
  });

  it("rejects a late load after the document was edited", async () => {
    const read = deferred<string>();
    installElectronMock({ readFile: vi.fn().mockReturnValue(read.promise), getFileSize: vi.fn().mockResolvedValue(1) });
    const { result } = renderHook(() => useEditorFileLoader(), { wrapper: ConfirmationProvider });
    let loading!: Promise<boolean>;
    act(() => { loading = result.current.loadSubtitleFromPath(subtitle); });
    await act(async () => { await Promise.resolve(); });
    useEditorStore.getState().updateRegionText("1", "new edit");
    read.resolve("1\n00:00:00,000 --> 00:00:01,000\ndisk\n");
    await act(async () => { expect(await loading).toBe(false); });
    expect(useEditorStore.getState().document.regions[0].text).toBe("new edit");
  });

  it("only marks the version actually written as saved", async () => {
    const write = deferred<boolean>();
    const writeFile = vi.fn().mockReturnValue(write.promise);
    installElectronMock({ writeFile });
    useEditorStore.getState().updateRegionText("1", "first edit");
    const writtenRevision = useEditorStore.getState().document.revision;
    const { result } = renderHook(() => useEditorSubtitleActions());
    let saving!: Promise<string | boolean>;
    act(() => { saving = result.current.saveSubtitleFile(useEditorStore.getState().document.regions); });
    await waitFor(() => expect(writeFile).toHaveBeenCalledOnce());
    act(() => useEditorStore.getState().updateRegionText("1", "second edit"));
    write.resolve(true);
    await act(async () => { await saving; });
    const document = useEditorStore.getState().document;
    expect(writeFile.mock.calls[0][1]).toContain("first edit");
    expect(document.savedRevision).toBe(writtenRevision);
    expect(document.revision).not.toBe(document.savedRevision);
  });

  it("saves and saves-as a subtitle document without a video", async () => {
    const electronApi = installElectronMock({
      writeFile: vi.fn().mockResolvedValue(true),
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: 'E:/audit/copy.srt' }),
    });
    useEditorStore.getState().replaceEditorDocument({ video: null, subtitle, previewUrl: null, regions });
    useEditorStore.getState().updateRegionText('1', 'subtitle-only edit');
    const { result } = renderHook(() => useEditorSubtitleActions());
    await act(async () => { await result.current.saveSubtitleFile(useEditorStore.getState().document.regions); });
    expect(electronApi.writeFile).toHaveBeenCalledWith(subtitle.path, expect.stringContaining('subtitle-only edit'));
    await act(async () => { await result.current.saveSubtitleFile(useEditorStore.getState().document.regions, true); });
    expect(electronApi.writeFile).toHaveBeenLastCalledWith('E:/audit/copy.srt', expect.stringContaining('subtitle-only edit'));
    const document = useEditorStore.getState().document;
    expect(document.video).toBeNull();
    expect(document.subtitle?.path).toBe('E:/audit/copy.srt');
    expect(document.savedRevision).toBe(document.revision);
  });

  it("does not attach an old save to a replacement document, including the same file", async () => {
    const write = deferred<boolean>();
    const writeFile = vi.fn().mockReturnValue(write.promise);
    installElectronMock({ writeFile });
    const { result } = renderHook(() => useEditorSubtitleActions());
    let saving!: Promise<string | boolean>;
    act(() => { saving = result.current.saveSubtitleFile(regions); });
    await waitFor(() => expect(writeFile).toHaveBeenCalledOnce());
    act(() => {
      useEditorStore.getState().replaceEditorDocument({ video, subtitle: null, previewUrl: null, regions });
      useEditorStore.getState().updateRegionText("1", "replacement edit");
    });
    const replacement = useEditorStore.getState().document;
    write.resolve(true);
    await act(async () => { await saving; });
    expect(useEditorStore.getState().document).toBe(replacement);
  });

  it("serializes writes to the same subtitle without marking a newer edit prematurely", async () => {
    const first = deferred<boolean>();
    const writeFile = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(true);
    installElectronMock({ writeFile });
    const { result } = renderHook(() => useEditorSubtitleActions());
    let older!: Promise<string | boolean>;
    let newer!: Promise<string | boolean>;
    act(() => { older = result.current.saveSubtitleFile(useEditorStore.getState().document.regions); });
    await waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));
    act(() => useEditorStore.getState().updateRegionText("1", "newer saved edit"));
    act(() => { newer = result.current.saveSubtitleFile(useEditorStore.getState().document.regions); });
    expect(writeFile).toHaveBeenCalledTimes(1);
    first.resolve(true);
    await act(async () => { await older; await newer; });
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(writeFile.mock.calls[1][1]).toContain("newer saved edit");
    const document = useEditorStore.getState().document;
    expect(document.savedRevision).toBe(document.revision);
  });

  it("does not overwrite a newer save when an older save-as dialog completes late", async () => {
    const dialog = deferred<{ canceled: boolean; filePath: string }>();
    const writeFile = vi.fn().mockResolvedValue(true);
    installElectronMock({ writeFile, showSaveDialog: vi.fn().mockReturnValue(dialog.promise) });
    const { result } = renderHook(() => useEditorSubtitleActions());
    let older!: Promise<string | boolean>;
    act(() => { older = result.current.saveSubtitleFile(regions, true); });
    const rejected = expect(older).rejects.toThrow("Failed to write subtitle");
    act(() => useEditorStore.getState().updateRegionText("1", "newer saved edit"));
    await act(async () => { await result.current.saveSubtitleFile(useEditorStore.getState().document.regions); });
    dialog.resolve({ canceled: false, filePath: subtitle.path });
    await act(async () => { await rejected; });
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile.mock.calls[0][1]).toContain("newer saved edit");
  });
});
