/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor, cleanup } from "@testing-library/react";
import { useEditorIO } from "../hooks/editor/useEditorIO";
import { useEditorStore } from "../stores/editorStore";
import { writePendingMediaNavigation } from "../services/ui/pendingMediaNavigation";
import { resetEditorStoreForTests } from "./testFixtures";
import { installElectronMock } from "./testUtils/electronMock";
import { createEditorDocument } from "../stores/editorDocument";
import { ConfirmationProvider } from "../components/ui/ConfirmationProvider";
import { editorService } from "../services/domain/editorService";

describe("Editor recovery", () => {
  const expectEditorMediaState = (expected: {
    videoRef: { path: string; name: string };
    subtitleRef: { path: string; name: string };
    videoPath?: string;
    subtitlePath?: string;
  }) => {
    const state = useEditorStore.getState();
    expect(state.document.video).toEqual(expected.videoRef);
    expect(state.document.subtitle).toEqual(expected.subtitleRef);
    expect(state.document.video?.path).toBe(expected.videoPath ?? expected.videoRef.path);
    expect(state.document.subtitle?.path).toBe(expected.subtitlePath ?? expected.subtitleRef.path);
    expect(state.document.previewUrl).toContain(expected.videoPath ?? expected.videoRef.path);
  };

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    resetEditorStoreForTests();
  });

  beforeEach(() => {
    vi.spyOn(editorService, "resolvePreviewMediaSource").mockImplementation(async ({ video_ref }) => ({
      source_ref: video_ref, media_ref: video_ref, remuxed: false,
    }));
    useEditorStore.setState({
      document: createEditorDocument({
        video: { path: "E:/old-video.mp4", name: "old-video.mp4" },
        subtitle: { path: "E:/old-video.srt", name: "old-video.srt" },
        previewUrl: "file:///E:/old-video.mp4",
        regions: [
          { id: "old-1", start: 0, end: 1, text: "Old subtitle" },
        ],
      }),
      activeSegmentId: "old-1",
      selectedIds: ["old-1"],
      past: [],
      future: [],
    });

    installElectronMock({
      readFile: vi.fn().mockResolvedValue(
        "1\n00:00:00,000 --> 00:00:01,000\nNew subtitle\n",
      ),
    });
  });

  it("prefers explicit pending navigation payload over persisted editor store state", async () => {
    writePendingMediaNavigation({
      target: "editor",
      video_ref: {
        path: "E:/canonical/new-video.mp4",
        name: "canonical-video.mp4",
      },
      subtitle_ref: {
        path: "E:/canonical/new-video_ZH-CN.srt",
        name: "canonical-new-video_ZH-CN.srt",
      },
    });

    renderHook(() => useEditorIO(), { wrapper: ConfirmationProvider });

    await waitFor(() => {
      expectEditorMediaState({
        videoRef: {
          path: "E:/canonical/new-video.mp4",
          name: "canonical-video.mp4",
        },
        subtitleRef: {
          path: "E:/canonical/new-video_ZH-CN.srt",
          name: "canonical-new-video_ZH-CN.srt",
        },
      });
      expect(useEditorStore.getState().document.regions).toEqual([
        { id: "1", start: 0, end: 1, text: "New subtitle" },
      ]);
    });
    expect(useEditorStore.getState().activeSegmentId).toBeNull();
    expect(useEditorStore.getState().selectedIds).toEqual([]);
    expect(sessionStorage.getItem("mediaflow:pending_file")).toBeNull();
  });

  it("preserves the selected subtitle when reloading the same editor subtitle", async () => {
    useEditorStore.setState({
      document: createEditorDocument({
        video: { path: "E:/old-video.mp4", name: "old-video.mp4" },
        subtitle: { path: "E:/old-video.srt", name: "old-video.srt" },
        previewUrl: "file:///E:/old-video.mp4",
        regions: [{ id: "1", start: 0, end: 1, text: "Old subtitle" }],
      }),
      activeSegmentId: "1",
      selectedIds: ["1"],
      past: [],
      future: [],
    });

    writePendingMediaNavigation({
      target: "editor",
      video_ref: {
        path: "E:/old-video.mp4",
        name: "old-video.mp4",
      },
      subtitle_ref: {
        path: "E:/old-video.srt",
        name: "old-video.srt",
      },
    });

    renderHook(() => useEditorIO(), { wrapper: ConfirmationProvider });

    await waitFor(() => {
      expect(useEditorStore.getState().document.regions).toEqual([
        { id: "1", start: 0, end: 1, text: "New subtitle" },
      ]);
      expect(useEditorStore.getState().activeSegmentId).toBe("1");
      expect(useEditorStore.getState().selectedIds).toEqual(["1"]);
    });
    expect(sessionStorage.getItem("mediaflow:pending_file")).toBeNull();
  });

  it("reloads a clean persisted subtitle from disk instead of trusting stale regions", async () => {
    renderHook(() => useEditorIO(), { wrapper: ConfirmationProvider });

    await waitFor(() => {
      expect(useEditorStore.getState().document.regions).toEqual([
        { id: "1", start: 0, end: 1, text: "New subtitle" },
      ]);
    });
    expect(useEditorStore.getState().document.subtitle?.path).toBe(
      "E:/old-video.srt",
    );
  });

  it("opens subtitle-only navigation without keeping an unrelated old video", async () => {
    installElectronMock({
      getFileSize: vi.fn().mockResolvedValue(0),
      readFile: vi.fn().mockResolvedValue('1\n00:00:00,000 --> 00:00:01,000\nStandalone subtitle\n'),
    });
    writePendingMediaNavigation({ target: 'editor', video_ref: null, subtitle_ref: { path: 'E:/standalone.srt', name: 'standalone.srt' } });
    renderHook(() => useEditorIO(), { wrapper: ConfirmationProvider });
    await waitFor(() => expect(useEditorStore.getState().document.subtitle?.path).toBe('E:/standalone.srt'));
    expect(useEditorStore.getState().document.video).toBeNull();
    expect(useEditorStore.getState().document.previewUrl).toBeNull();
    expect(useEditorStore.getState().document.regions[0].text).toBe('Standalone subtitle');
  });
});
