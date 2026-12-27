import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TASK_CONTRACT_VERSION } from "../contracts/runtimeContracts";
import { useEditorClipWorkspace } from "../hooks/editor/useEditorClipWorkspace";
import { createTaskExecutionOutcome } from "../services/domain/taskSubmission";
import type { EditorDocument } from "../stores/editorDocument";
import type { Task } from "../types/task";
import { getClipWorkspaceKey, useEditorClipStore } from "../stores/editorClipStore";
import { readWorkspaceStateValue } from "../services/persistence/workspaceState";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const editorServiceMock = vi.hoisted(() => ({
  detectHighlightCandidates: vi.fn(),
}));

const executionServiceMock = vi.hoisted(() => ({
  exportClips: vi.fn(),
}));

const taskContextMock = vi.hoisted(() => ({
  tasks: [] as Task[],
  addTask: vi.fn(),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../services/domain/editorService", () => ({
  editorService: editorServiceMock,
}));

vi.mock("../services/domain/executionService", () => ({
  executionService: executionServiceMock,
}));

vi.mock("../context/taskContext", () => ({
  useTaskContext: () => taskContextMock,
  useTaskActions: () => taskContextMock,
}));

vi.mock("../context/taskStoreContext", () => ({
  useTaskById: (taskId: string | null) =>
    taskContextMock.tasks.find((task) => task.id === taskId) ?? null,
}));

vi.mock("../utils/toast", () => ({ toast: toastMock }));

function createDocument(videoPath = "D:/media/source.mp4"): EditorDocument {
  return {
    documentId: `editor:${videoPath}`,
    video: { path: videoPath, name: "source.mp4" },
    subtitle: { path: "D:/media/source.srt", name: "source.srt" },
    subtitleVersion: null,
    previewUrl: `media://${videoPath}`,
    regions: [{ id: "1", start: 0, end: 3, text: "subtitle" }],
    revision: 1,
    savedRevision: 1,
  };
}

function createVideoElementRef() {
  return {
    current: {
      currentTime: 0,
      duration: 120,
      videoWidth: 1920,
      videoHeight: 1080,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      play: vi.fn().mockResolvedValue(undefined),
    } as unknown as HTMLVideoElement,
  } as React.RefObject<HTMLVideoElement | null>;
}

function createOutcome(taskId: string) {
  return createTaskExecutionOutcome({
    task_id: taskId,
    status: "pending",
    task_source: "backend",
    task_contract_version: TASK_CONTRACT_VERSION,
    revision: 0,
    persistence_scope: "runtime",
    lifecycle: "resumable",
    queue_state: "queued",
    queue_position: 0,
    primary_operation: "clip_export",
    message_code: "queued",
    message_params: {},
  });
}

describe("useEditorClipWorkspace", () => {
  beforeEach(() => {
    useEditorClipStore.setState({ workspaces: {} });
    editorServiceMock.detectHighlightCandidates.mockReset();
    executionServiceMock.exportClips.mockReset();
    taskContextMock.addTask.mockReset();
    taskContextMock.tasks = [];
    toastMock.success.mockReset();
    toastMock.warning.mockReset();
    toastMock.error.mockReset();
  });

  it("retains edited manual clips, selection and mode across remounts without mixing media", () => {
    const document = createDocument();
    const videoElementRef = createVideoElementRef();
    const mount = (current: EditorDocument) => renderHook(() => useEditorClipWorkspace({
      document: current, mediaUrl: current.previewUrl, waveformReady: true, videoElementRef,
       setContextMenu: vi.fn(),
    }));
    const first = mount(document);
    act(() => {
      first.result.current.setWorkspaceMode("clips");
      first.result.current.handleCreateManualClip();
    });
    const id = first.result.current.activeClipId!;
    act(() => first.result.current.updateClipCandidate(id, { title: "Keep this cut", start: 2, end: 12, selected: false }));
    act(() => first.result.current.handleConfigureClipExport());
    first.unmount();

    const other = mount(createDocument("D:/media/other.mp4"));
    expect(other.result.current.candidates).toEqual([]);
    other.unmount();
    const restored = mount({ ...document, video: { ...document.video!, path: "d:\\MEDIA\\source.mp4", media_id: "another-task-reference" } });
    expect(restored.result.current.workspaceMode).toBe("clips");
    expect(restored.result.current.activeClipId).toBe(id);
    expect(restored.result.current.candidates).toMatchObject([{ id, title: "Keep this cut", start: 2, end: 12, selected: false }]);
    expect(restored.result.current.exportScope).toBeNull();
    const saved = readWorkspaceStateValue<Record<string, Record<string, unknown>>>("editor-clip-workspaces")!;
    const workspaceKey = getClipWorkspaceKey(document.video)!;
    expect(saved[workspaceKey]).toMatchObject({ mode: "clips", activeClipId: id,
      candidates: [{ id, title: "Keep this cut", selected: false }] });
    expect(saved[workspaceKey].exportScope).toBeUndefined();
    expect(saved[workspaceKey].isDetectingHighlights).toBeUndefined();
    act(() => restored.result.current.handleDeleteClip(id));
    restored.unmount();
    const empty = mount(document);
    expect(empty.result.current.candidates).toEqual([]);
    expect(empty.result.current.activeClipId).toBeNull();
  });

  it("adopts saved path-only clips once when a video gains a file version", () => {
    const document = createDocument();
    const videoElementRef = createVideoElementRef();
    const open = (video: NonNullable<EditorDocument["video"]>) => renderHook(() => useEditorClipWorkspace({
      document: { ...document, video }, mediaUrl: document.previewUrl, waveformReady: true,
      videoElementRef, setContextMenu: vi.fn(),
    }));
    const legacy = open(document.video!);
    act(() => {
      legacy.result.current.setWorkspaceMode("clips");
      legacy.result.current.handleCreateManualClip();
    });
    const id = legacy.result.current.activeClipId;
    legacy.unmount();
    const current = { ...document.video!, size: 100, file_version: "100:1" };
    const restored = open(current);
    expect(restored.result.current.activeClipId).toBe(id);
    expect(restored.result.current.workspaceMode).toBe("clips");
    expect(readWorkspaceStateValue<Record<string, unknown>>("editor-clip-workspaces")![getClipWorkspaceKey(current)!])
      .toMatchObject({ activeClipId: id });
    restored.unmount();
    const replaced = open({ ...current, file_version: "100:2" });
    expect(replaced.result.current.candidates).toEqual([]);
    replaced.unmount();
    expect(open(current).result.current.activeClipId).toBe(id);
  });

  it("submits the canonical MediaReference when detecting highlights", async () => {
    const document = createDocument();
    editorServiceMock.detectHighlightCandidates.mockResolvedValue({
      candidates: [
        {
          id: "clip-1",
          start: 4,
          end: 18,
          title: "Highlight",
          reason: "Reason",
          score: 95,
          transcript: "subtitle",
          selected: true,
        },
      ],
      source: "llm",
      duration: 120,
    });

    const { result } = renderHook(() =>
      useEditorClipWorkspace({
        document,
        mediaUrl: document.previewUrl,
        waveformReady: true,
        videoElementRef: createVideoElementRef(),
        setContextMenu: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleDetectHighlights();
    });

    expect(editorServiceMock.detectHighlightCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ video_ref: document.video }),
      { signal: expect.any(AbortSignal) },
    );
    expect(result.current.workspaceMode).toBe("clips");
    expect(result.current.candidates).toHaveLength(1);
    expect(result.current.activeClipId).toBe("clip-1");
  });

  it.each(["video", "subtitles"])("rejects late highlights after the %s changes", async (change) => {
    let resolve!: (value: unknown) => void;
    editorServiceMock.detectHighlightCandidates.mockReturnValue(new Promise((done) => { resolve = done; }));
    const first = createDocument("D:/media/first.mp4");
    const second = change === "video" ? createDocument("D:/media/second.mp4")
      : { ...first, regions: [{ id: "1", start: 0, end: 4, text: "edited subtitles" }], revision: 2 };
    const videoElementRef = createVideoElementRef();
    const { result, rerender } = renderHook(({ document }) => useEditorClipWorkspace({
      document, mediaUrl: document.previewUrl, waveformReady: true, videoElementRef,
       setContextMenu: vi.fn(),
    }), { initialProps: { document: first } });
    let pending!: Promise<void>;
    act(() => { pending = result.current.handleDetectHighlights(); });
    const signal = editorServiceMock.detectHighlightCandidates.mock.calls[0][1].signal;
    rerender({ document: second });
    expect(signal.aborted).toBe(true);
    await act(async () => {
      resolve({ candidates: [{ id: "old-clip", start: 1, end: 10, selected: true }], source: "llm", duration: 120 });
      await pending;
    });
    expect(result.current.candidates).toEqual([]);
    expect(result.current.isDetectingHighlights).toBe(false);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("does not attach a completed submission to a newly opened MediaReference", async () => {
    const firstDocument = createDocument("D:/media/first.mp4");
    const secondDocument = createDocument("D:/media/second.mp4");
    let resolveExport: ((value: ReturnType<typeof createOutcome>) => void) | null = null;
    executionServiceMock.exportClips.mockReturnValue(
      new Promise((resolve) => {
        resolveExport = resolve;
      }),
    );

    const videoElementRef = createVideoElementRef();

    const setContextMenu = vi.fn();
    const { result, rerender } = renderHook(
      ({ document }: { document: EditorDocument }) =>
        useEditorClipWorkspace({
          document,
          mediaUrl: document.previewUrl,
          waveformReady: true,
          videoElementRef,
          setContextMenu,
        }),
      { initialProps: { document: firstDocument } },
    );

    let submission: Promise<boolean>;
    act(() => {
      submission = result.current.submitClipExport(
        [{ id: "clip-1", start: 0, end: 10, title: "Clip" }],
        {
          options: {},
          outputRef: null,
          outputDir: "D:/media/first_clips",
          watermarkRef: null,
          subtitleEnabled: false,
          watermarkEnabled: false,
        },
      );
    });

    rerender({ document: secondDocument });
    await act(async () => {
      resolveExport?.(createOutcome("clip-export-1"));
      await submission!;
    });

    expect(executionServiceMock.exportClips).toHaveBeenCalledWith(
      expect.objectContaining({ video_ref: firstDocument.video }),
    );
    expect(taskContextMock.addTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: "clip-export-1", type: "pipeline" }),
    );
    expect(toastMock.success).not.toHaveBeenCalledWith("clips.exportQueued");
    expect(result.current.exportTask).toBeNull();
  });

  it("tracks the submitted task and projects completed output artifacts", async () => {
    const document = createDocument();
    executionServiceMock.exportClips.mockResolvedValue(
      createOutcome("clip-export-2"),
    );
    const videoElementRef = createVideoElementRef();
    const mount = () => renderHook(() => useEditorClipWorkspace({
      document,
      mediaUrl: document.previewUrl,
      waveformReady: true,
      videoElementRef,
      setContextMenu: vi.fn(),
    }));
    const { result, rerender, unmount } = mount();

    await act(async () => {
      await result.current.submitClipExport(
        [{ id: "clip-1", start: 0, end: 10, title: "Clip" }],
        {
          options: {},
          outputRef: null,
          outputDir: "D:/media/source_clips",
          watermarkRef: null,
          subtitleEnabled: false,
          watermarkEnabled: false,
        },
      );
    });

    const submittedTask = taskContextMock.addTask.mock.calls[0]?.[0] as Task;
    taskContextMock.tasks = [
      {
        ...submittedTask,
        status: "completed",
        progress: 100,
        queue_state: "completed",
        artifacts: [
          {
            kind: "video",
            role: "output",
            ref: { path: "D:/media/source_clips/clip-1.mp4", name: "clip-1.mp4" },
          },
        ],
      },
    ];
    await act(async () => {
      rerender();
    });

    expect(result.current.exportTask).toMatchObject({
      status: "completed",
      outputCount: 1,
    });
    expect(toastMock.success).toHaveBeenCalledWith("clips.exportQueued");
    expect(toastMock.success).toHaveBeenCalledWith("clips.exportCompleted");
    unmount();
    toastMock.success.mockClear();
    const restored = mount();
    expect(restored.result.current.exportTask?.outputCount).toBe(1);
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
