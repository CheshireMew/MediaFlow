import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTranscriber } from "../hooks/useTranscriber";
import type { Task, TaskArtifact } from "../types/task";
import { apiClient } from "../api/client";
import {
  BACKEND_TASK_CONTRACT_FIELDS,
  createTranscribeStepRequestParams,
} from "./testFixtures";
import { clearElectronMock, installElectronMock } from "./testUtils/electronMock";
import type { MockedElectronAPI } from "./testUtils/electronMock";
import { readUiStateValue } from "../services/persistence/uiStateSettings";
import {
  readWorkspaceStateValue,
  writeWorkspaceStateValue,
} from "../services/persistence/workspaceState";
import {
  ASR_EXECUTION_PREFERENCES,
  TASK_CONTRACT_VERSION,
} from "../contracts/runtimeContracts";

const useTaskContextMock = vi.fn();
const addTaskMock = vi.fn();

vi.spyOn(apiClient, "runPipeline");
vi.spyOn(apiClient, "getSettings");
vi.spyOn(apiClient, "prewarmFasterWhisperCli");

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      key === "feedback.taskName"
        ? `Transcribe ${options?.name ?? "Media"}`
        : key,
  }),
}));

vi.mock("../context/taskContext", () => ({
  useTaskActions: () => useTaskContextMock(),
  useTaskStatus: () => useTaskContextMock(),
}));

vi.mock("../context/taskStoreContext", () => ({
  useTasks: () => useTaskContextMock().tasks,
  useTaskById: (taskId: string | null) =>
    useTaskContextMock().tasks.find((task: Task) => task.id === taskId) ?? null,
}));

describe("useTranscriber", () => {
  let electronMock: MockedElectronAPI;

  const artifact = (
    kind: "video" | "audio" | "subtitle" | "image" | "file",
    role: "input" | "output" | "context",
    path: string,
    name: string,
  ): TaskArtifact => ({ kind, role, ref: { path, name } });

  const expectTranscriberResultMedia = (
    currentResult: ReturnType<typeof useTranscriber>["state"]["result"],
    expected: {
      subtitleRef: { path: string; name: string; size?: number; type?: string };
      videoRef?: { path: string; name: string; size?: number; type?: string };
    },
  ) => {
    expect(currentResult?.video_ref).toEqual(expected.videoRef);
    expect(currentResult?.subtitle_ref).toEqual(expected.subtitleRef);
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      llm_providers: [],
      default_download_path: null,
      faster_whisper_cli_path: null,
      language: "zh",
      auto_execute_flow: false,
      smart_split_text_limit: 24,
      ui_state: {},
    });

    useTaskContextMock.mockReturnValue({
      tasks: [],
      connected: true,
      remoteTasksReady: true,
      tasksSettled: true,
      addTask: addTaskMock,
    });
    addTaskMock.mockReset();
    electronMock = installElectronMock();
  });

  it("opens the desktop picker with the transcriber media profile", async () => {
    electronMock.openFile = vi.fn().mockResolvedValue({
      path: "E:/sample.mp4",
      name: "sample.mp4",
      size: 1024,
    });

    const { result } = renderHook(() => useTranscriber());

    await act(async () => {
      await result.current.actions.onFileSelect();
    });

    expect(electronMock.openFile).toHaveBeenCalledWith({
      profile: "transcriber-media",
    });
    expect(result.current.state.file).toMatchObject({
      path: "E:/sample.mp4",
      name: "sample.mp4",
    });
  });

  it("recovers an active pipeline task containing a transcribe step", async () => {
    writeWorkspaceStateValue("transcriber_snapshot", JSON.stringify({
      schema_version: 2,
      payload: { file: { path: "E:/sample.mp4", name: "sample.mp4", size: 1024 }, result: null },
    }));
    const pipelineTask: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "pipeline-123",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "running",
      progress: 35,
      name: "Transcribe sample.mp4",
      message_code: "pipeline_step_running",
      message_params: { step: "transcribe" },
      request_params: {
        pipeline_id: "transcriber_tool",
        steps: [
          {
            step_name: "transcribe",
            params: {
              audio_ref: {
                path: "E:/sample.mp4",
                name: "sample.mp4",
              },
              model: "base",
              device: "cpu",
            },
          },
        ],
      },
      artifacts: [artifact("video", "input", "E:/sample.mp4", "sample.mp4")],
      created_at: Date.now(),
    };

    useTaskContextMock.mockReturnValue({
      tasks: [pipelineTask],
      connected: true,
      remoteTasksReady: true,
      tasksSettled: true,
      addTask: vi.fn(),
    });

    const { result } = renderHook(() => useTranscriber());

    await waitFor(() => {
      expect(result.current.state.currentTranscriptionTaskId).toBe("pipeline-123");
    });
    expect(result.current.state.currentTranscriptionTask?.id).toBe("pipeline-123");
  });

  it("submits a transcribe pipeline with cpu as the default device", async () => {
    vi.mocked(apiClient.runPipeline).mockResolvedValue({
      task_id: "task-123",
      status: "pending",
      task_source: "backend",
      task_contract_version: TASK_CONTRACT_VERSION,
      revision: 0,
      persistence_scope: "runtime",
      lifecycle: "resumable",
      queue_state: "queued",
      queue_position: null,
      primary_operation: "transcribe",
      message_code: "queued",
      message_params: {},
    });
    clearElectronMock();

    const { result } = renderHook(() => useTranscriber());

    act(() => {
      result.current.actions.setFile({
        name: "sample.mp4",
        path: "E:/sample.mp4",
        size: 1024,
        type: "video/mp4",
      } as unknown as File);
    });

    await act(async () => {
      await result.current.actions.startTranscription();
    });

    expect(apiClient.runPipeline).toHaveBeenCalledTimes(1);
    expect(apiClient.runPipeline).toHaveBeenCalledWith({
      pipeline_id: "transcriber_tool",
      task_name: "Transcribe sample.mp4",
      steps: [
        {
          step_name: "transcribe",
          params: {
            audio_ref: expect.objectContaining({
              path: "E:/sample.mp4",
              name: "sample.mp4",
              size: 1024,
              type: "video/mp4",
            }),
            engine: "builtin",
            model: "base",
            device: "cpu",
          },
        },
      ],
    });
    expect(addTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "task-123",
        type: "pipeline",
        task_source: "backend",
        task_contract_version: TASK_CONTRACT_VERSION,
        revision: 0,
        queue_state: "queued",
        request_params: expect.objectContaining({
          pipeline_id: "transcriber_tool",
          steps: [
            expect.objectContaining({
              step_name: "transcribe",
              params: expect.objectContaining({
                audio_ref: expect.objectContaining({
                  path: "E:/sample.mp4",
                  name: "sample.mp4",
                  size: 1024,
                  type: "video/mp4",
                }),
                engine: "builtin",
              }),
            }),
          ],
        }),
      }),
    );
  });

  it("blocks a stale CLI path before creating a transcription task", async () => {
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      faster_whisper_cli_path: "D:/old-location/faster-whisper-xxl.exe",
      faster_whisper_cli_available: false,
    });
    vi.mocked(apiClient.prewarmFasterWhisperCli).mockResolvedValue({
      status: "skipped", message: "unavailable",
    });
    const { result } = renderHook(() => useTranscriber());
    act(() => {
      result.current.actions.setEngine("cli");
      result.current.actions.setFile(Object.assign(
        new File(["audio"], "sample.wav", { type: "audio/wav" }),
        { path: "E:/sample.wav" },
      ));
    });

    await act(async () => {
      await result.current.actions.startTranscription();
    });

    expect(apiClient.runPipeline).not.toHaveBeenCalled();
    expect(addTaskMock).not.toHaveBeenCalled();
    expect(result.current.state.isUploading).toBe(false);
  });

  it("submits transcription as a backend task in desktop runtime", async () => {
    vi.mocked(apiClient.runPipeline).mockResolvedValue({
      task_id: "backend-transcribe-task",
      status: "pending",
      task_source: "backend",
      task_contract_version: TASK_CONTRACT_VERSION,
      revision: 0,
      persistence_scope: "runtime",
      lifecycle: "resumable",
      queue_state: "queued",
      queue_position: null,
      primary_operation: "transcribe",
      message_code: "queued",
      message_params: {},
    });

    const file = new File([new Uint8Array(1024)], "sample.mp4", { type: "video/mp4" });
    const getPathForFile = vi.fn(() => "E:/sample.mp4");
    installElectronMock({ getPathForFile });
    const { result } = renderHook(() => useTranscriber());
    act(() => {
      result.current.actions.onFileDrop({
        dataTransfer: { files: [file] }, preventDefault: vi.fn(),
      } as unknown as React.DragEvent);
    });
    expect(getPathForFile).toHaveBeenCalledWith(file);
    expect(result.current.state.file).toMatchObject({
      name: file.name, size: file.size, type: file.type, path: "E:/sample.mp4",
    });

    await act(async () => {
      await result.current.actions.startTranscription();
    });

    expect(apiClient.runPipeline).toHaveBeenCalledWith(expect.objectContaining({
      steps: expect.arrayContaining([
        expect.objectContaining({
          step_name: "transcribe",
          params: expect.objectContaining({
            audio_ref: expect.objectContaining({
              path: "E:/sample.mp4",
              name: "sample.mp4",
              size: 1024,
              type: "video/mp4",
            }),
            engine: "builtin",
            model: "base",
            device: "cpu",
          }),
        }),
      ]),
    }));
    expect(result.current.state.result).toBeNull();
    expect(addTaskMock).toHaveBeenCalledWith(expect.objectContaining({
      id: "backend-transcribe-task",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "pending",
      task_source: "backend",
    }));
  });


  it("restores transcriber state from the versioned snapshot only", async () => {
    installElectronMock({ inspectMedia: vi.fn(async () => ({ size: 2048, file_version: "2048:100" })) });
    writeWorkspaceStateValue(
      "transcriber_snapshot",
      JSON.stringify({
        schema_version: 2,
        payload: {
          model: "small",
          device: "cuda",
          currentTranscriptionTaskId: "task-snapshot",
          file: {
            path: "E:/snapshot.mp4",
            name: "snapshot.mp4",
            size: 2048,
            type: "video/mp4",
          },
          result: {
            segments: [{ id: "1", start: 0, end: 1, text: "snapshot" }],
            text: "snapshot",
            language: "en",
            subtitle_ref: {
              path: "E:/snapshot.srt",
              name: "snapshot.srt",
            },
          },
        },
      }),
    );

    useTaskContextMock.mockReturnValue({
      tasks: [],
      connected: true,
      remoteTasksReady: false,
      tasksSettled: false,
      addTask: vi.fn(),
    });

    const { result } = renderHook(() => useTranscriber());

    await waitFor(() => {
      expect(result.current.state.file?.path).toBe("E:/snapshot.mp4");
      expect(result.current.state.file?.file_version).toBe("2048:100");
    });

    expect(result.current.state.model).toBe("base");
    expect(result.current.state.device).toBe("cpu");
    expect(result.current.state.currentTranscriptionTaskId).toBeNull();
    expect(result.current.state.result?.text).toBe("snapshot");
    expect(readUiStateValue<string>(ASR_EXECUTION_PREFERENCES.key)).toBeNull();
  });

  it.each([
    { size: 4096, file_version: "4096:100" },
    { size: 2048, file_version: "2048:200" },
  ])("drops a snapshot after its media changed to $file_version", async (current) => {
    installElectronMock({ inspectMedia: vi.fn(async () => current) });
    writeWorkspaceStateValue("transcriber_snapshot", JSON.stringify({
      schema_version: 2,
      payload: {
        file: { path: "E:/old.mp4", name: "old.mp4", size: 2048,
          file_version: current.size === 2048 ? "2048:100" : undefined },
        result: { segments: [], text: "obsolete", language: "en" },
      },
    }));
    const { result } = renderHook(() => useTranscriber());
    await waitFor(() => expect(result.current.state.file?.file_version).toBe(current.file_version));
    expect(result.current.state.result).toBeNull();
  });

  it("checks the current file before attaching history to a legacy snapshot", async () => {
    const file = { path: "E:/legacy.mp4", name: "legacy.mp4", size: 2048 };
    installElectronMock({ inspectMedia: vi.fn(async () => ({ size: 2048, file_version: "2048:2000000000" })) });
    writeWorkspaceStateValue("transcriber_snapshot", JSON.stringify({
      schema_version: 2, payload: { file, result: null },
    }));
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "previous", type: "pipeline", primary_operation: "transcribe",
      status: "completed", progress: 100, created_at: 1000,
      artifacts: [{ kind: "video", role: "input", ref: file }],
      result: { success: true, artifacts: [], outputs: {
        transcription: { task_id: "previous", text: "outdated", language: "en", duration: 2, segments: [] },
      } },
    };
    useTaskContextMock.mockReturnValue({ tasks: [task], tasksSettled: true, addTask: addTaskMock });
    const { result } = renderHook(() => useTranscriber());
    await waitFor(() => expect(result.current.state.file?.file_version).toBe("2048:2000000000"));
    expect(result.current.state.result).toBeNull();
  });

  it("persists transcriber document state separately from shared ASR preferences", async () => {
    clearElectronMock();

    const { result } = renderHook(() => useTranscriber());

    act(() => {
      result.current.actions.setFile({
        name: "snapshot-only.mp4",
        path: "E:/snapshot-only.mp4",
        size: 1024,
        type: "video/mp4",
      } as unknown as File);
    });

    await waitFor(() => {
      expect(readWorkspaceStateValue("transcriber_snapshot")).toBeTruthy();
    });

    expect(readWorkspaceStateValue<string>("transcriber_snapshot")).not.toContain("\"currentTranscriptionTaskId\"");
    expect(readWorkspaceStateValue<string>("transcriber_snapshot")).not.toContain("\"model\"");
    expect(readWorkspaceStateValue<string>("transcriber_snapshot")).not.toContain("\"device\"");
    expect(readUiStateValue<string>(ASR_EXECUTION_PREFERENCES.key)).toBeNull();
  });

  it("persists shared ASR preferences only through ASR setting actions", async () => {
    const { result } = renderHook(() => useTranscriber());

    expect(readUiStateValue<string>(ASR_EXECUTION_PREFERENCES.key)).toBeNull();

    act(() => {
      result.current.actions.setModel("small");
      result.current.actions.setDevice("cuda");
      result.current.actions.setEngine("cli");
    });

    expect(readUiStateValue<string>(ASR_EXECUTION_PREFERENCES.key)).toContain("\"model\":\"small\"");
    expect(readUiStateValue<string>(ASR_EXECUTION_PREFERENCES.key)).toContain("\"device\":\"cuda\"");
    expect(readUiStateValue<string>(ASR_EXECUTION_PREFERENCES.key)).toContain("\"engine\":\"cli\"");
  });


  it("maps a completed task result back into transcriber state", async () => {
    const completedTask: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-789",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "completed",
      progress: 100,
      name: "Transcribe sample.mp4",
      message_code: "pipeline_completed",
      message_params: {},
      request_params: {
        pipeline_id: "transcriber_tool",
        ...createTranscribeStepRequestParams(),
      },
      result: {
        success: true,
        artifacts: [artifact("subtitle", "output", "E:/sample.srt", "sample.srt")],
        outputs: {
          transcription: {
            task_id: "task-completed",
            text: "hello\nworld",
            language: "en",
            duration: 2,
            segments: [
              { id: "1", start: 0, end: 1, text: "hello" },
              { id: "2", start: 1, end: 2, text: "world" },
            ],
          },
        },
      },
      artifacts: [
        artifact("video", "input", "E:/sample.mp4", "sample.mp4"),
        artifact("subtitle", "output", "E:/sample.srt", "sample.srt"),
      ],
      created_at: Date.now(),
    };

    writeWorkspaceStateValue(
      "transcriber_snapshot",
      JSON.stringify({
        schema_version: 2,
        lifecycle: {
          model: "history-only",
          device: "history-only",
          file: "history-only",
          result: "history-only",
          currentTranscriptionTaskId: "runtime-only",
        },
        payload: {
          model: "base",
          device: "cpu",
          file: {
            name: "sample.mp4",
            path: "E:/sample.mp4",
            size: 1024,
          },
          result: null,
        },
      }),
    );

    useTaskContextMock.mockReturnValue({
      tasks: [completedTask],
      connected: true,
      remoteTasksReady: true,
      tasksSettled: true,
      addTask: vi.fn(),
    });

    const { result } = renderHook(() => useTranscriber());

    await waitFor(() => {
      expect(result.current.state.currentTranscriptionTaskId).toBeNull();
    });

    expect(result.current.state.result).toMatchObject({
      segments: [
        { id: "1", start: 0, end: 1, text: "hello" },
        { id: "2", start: 1, end: 2, text: "world" },
      ],
      text: "hello\nworld",
      language: "en",
    });
    expectTranscriberResultMedia(result.current.state.result, {
      videoRef: {
        path: "E:/sample.mp4",
        name: "sample.mp4",
      },
      subtitleRef: {
        path: "E:/sample.srt",
        name: "sample.srt",
      },
    });
  });

  it("falls back to transcript when pipeline metadata has no text field", async () => {
    const completedTask: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-790",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "completed",
      progress: 100,
      name: "Transcribe sample.mp4",
      message_code: "pipeline_completed",
      message_params: {},
      request_params: {
        pipeline_id: "transcriber_tool",
        ...createTranscribeStepRequestParams(),
      },
      result: {
        success: true,
        artifacts: [artifact("subtitle", "output", "E:/sample.srt", "sample.srt")],
        outputs: {
          transcription: {
            task_id: "task-restored",
            text: "stored transcript",
            language: "auto",
            duration: 1,
            segments: [{ id: "1", start: 0, end: 1, text: "hello" }],
          },
        },
      },
      artifacts: [
        artifact("video", "input", "E:/sample.mp4", "sample.mp4"),
        artifact("subtitle", "output", "E:/sample.srt", "sample.srt"),
      ],
      created_at: Date.now(),
    };

    writeWorkspaceStateValue(
      "transcriber_snapshot",
      JSON.stringify({
        schema_version: 2,
        lifecycle: {
          model: "history-only",
          device: "history-only",
          file: "history-only",
          result: "history-only",
          currentTranscriptionTaskId: "runtime-only",
        },
        payload: {
          model: "base",
          device: "cpu",
          file: {
            name: "sample.mp4",
            path: "E:/sample.mp4",
            size: 1024,
          },
          result: null,
        },
      }),
    );

    useTaskContextMock.mockReturnValue({
      tasks: [completedTask],
      connected: true,
      remoteTasksReady: true,
      tasksSettled: true,
      addTask: vi.fn(),
    });

    const { result } = renderHook(() => useTranscriber());

    await waitFor(() => {
      expect(result.current.state.currentTranscriptionTaskId).toBeNull();
    });

    expect(result.current.state.result?.text).toBe("stored transcript");
    expect(result.current.state.result?.language).toBe("auto");
  });

  it("does not restore runtime-only currentTranscriptionTaskId during reload", async () => {
    writeWorkspaceStateValue(
      "transcriber_snapshot",
      JSON.stringify({
        schema_version: 2,
        lifecycle: {
          model: "history-only",
          device: "history-only",
          file: "history-only",
          result: "history-only",
          currentTranscriptionTaskId: "runtime-only",
        },
        payload: {
          model: "base",
          device: "cpu",
          currentTranscriptionTaskId: "task-pending-sync",
          file: {
            name: "sample.mp4",
            path: "E:/sample.mp4",
            size: 1024,
          },
          result: null,
        },
      }),
    );

    useTaskContextMock.mockReturnValue({
      tasks: [],
      connected: true,
      remoteTasksReady: false,
      tasksSettled: false,
      addTask: vi.fn(),
    });

    const { result } = renderHook(() => useTranscriber());

    expect(result.current.state.currentTranscriptionTaskId).toBeNull();
    expect(result.current.state.currentTranscriptionTask).toBeNull();
  });

  it("writes smart-split output only through subtitle_ref path in desktop mode", async () => {
    const writeFile = vi.fn().mockResolvedValue(undefined);
    writeWorkspaceStateValue(
      "transcriber_snapshot",
      JSON.stringify({
        schema_version: 2,
        payload: {
          model: "base",
          device: "cpu",
          file: {
            path: "E:/sample.mp4",
            name: "sample.mp4",
            size: 1024,
            type: "video/mp4",
          },
          result: {
            text:
              "hello world this sentence is intentionally long enough to trigger smart split behavior, and the desktop runtime should persist the split output",
            language: "en",
            subtitle_ref: {
              path: "E:/canonical/sample.srt",
              name: "sample.srt",
            },
            segments: [
              {
                ...BACKEND_TASK_CONTRACT_FIELDS,
                id: "1",
                start: 0,
                end: 6,
                text:
                  "hello world this sentence is intentionally long enough to trigger smart split behavior, and the desktop runtime should persist the split output",
              },
            ],
          },
        },
      }),
    );
    installElectronMock({
      writeFile,
    });

    const { result } = renderHook(() => useTranscriber());

    await waitFor(() => {
      expect(result.current.state.result?.subtitle_ref?.path).toBe(
        "E:/canonical/sample.srt",
      );
    });

    await act(async () => {
      await result.current.actions.smartSplitSegments();
    });

    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith(
      "E:/canonical/sample.srt",
      expect.any(String),
    );
    expect(result.current.state.result?.segments.length).toBeGreaterThan(2);
  });
});
