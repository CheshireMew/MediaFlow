import { getTranslationTargetLanguageFromPath } from "../services/domain/translationTargetLanguages";
import { stripTranslationLanguageSuffix } from "../services/ui/relatedMedia";
import { parseSRT, toSRT } from "../utils/subtitleParser";
import { describe, expect, it } from "vitest";
import {
  BACKEND_TASK_CONTRACT_FIELDS,
  createTranscribeStepRequestParams,
} from "./testFixtures";
import {
  findActiveTranscribeTask,
  findActiveTranslationTask,
  findCompletedTranscribeTask,
  findCompletedTranslationTask,
  getTranslationTaskSegments,
  getTranslationTaskMediaRefs,
  mapTaskToTranscribeResult,
} from "../hooks/tasks/taskSelectors";
import type { Task, TaskArtifact } from "../types/task";

const artifact = (
  kind: "video" | "audio" | "subtitle" | "image" | "file",
  role: "input" | "output" | "context",
  path: string,
  name: string,
): TaskArtifact => ({ kind, role, ref: { path, name } });

const transcriptionOutput = (
  text: string,
  segments: Array<{ id: string; start: number; end: number; text: string }> = [],
) => ({
  task_id: "transcribe-test",
  language: "auto",
  duration: 1,
  segments,
  text,
});

describe("taskSelectors transcribe media matching", () => {
  it("recovers a legacy transcript only for an unchanged file at the recorded path", () => {
    const source = { path: "E:/sample.mp4", name: "sample.mp4", size: 1024 };
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "legacy-transcript", type: "pipeline", primary_operation: "transcribe",
      status: "completed", progress: 100, created_at: 1_700_000_000_000,
      artifacts: [{ kind: "video", role: "input", ref: source }],
      result: { success: true, artifacts: [], outputs: { transcription: transcriptionOutput("original") } },
    };
    const opened = { ...source, file_version: "1024:1699999999000000000" };
    expect(findCompletedTranscribeTask([task], opened)).toBe(task);
    expect(mapTaskToTranscribeResult(task, opened)?.text).toBe("original");
    for (const changed of [
      { ...opened, size: 2000, file_version: "2000:1699999999000000000" },
      { ...opened, file_version: "1024:1700000001000000000" },
    ]) {
      expect(findCompletedTranscribeTask([task], changed)).toBeUndefined();
      expect(mapTaskToTranscribeResult(task, changed)).toBeNull();
    }
  });

  it("matches the pipeline transcript after an SRT round trip but rejects edited cues", () => {
    const source = { path: "E:/demo.srt", name: "demo.srt" };
    const segments = [{ id: "1", start: 1.57, end: 4.17023, text: "hello" }];
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "translated", type: "pipeline", primary_operation: "download",
      status: "completed", progress: 100, created_at: 1,
      request_params: { steps: [{ step_name: "transcribe", params: {} }, { step_name: "translate", params: {} }] },
      artifacts: [
        { kind: "subtitle", role: "output", producer_step: "transcribe", ref: source },
        { kind: "subtitle", role: "output", producer_step: "translate", ref: { path: "E:/demo_EN.srt", name: "demo_EN.srt" } },
      ],
      result: { success: true, artifacts: [], outputs: { transcription: transcriptionOutput("hello", segments) } },
    };
    const parsed = parseSRT(toSRT(segments));
    expect(findCompletedTranslationTask([task], source, parsed)).toBe(task);
    expect(findCompletedTranslationTask([task], source, [{ ...parsed[0], end: 4.171 }])).toBeUndefined();
    expect(findCompletedTranslationTask([task], source, [{ ...parsed[0], text: "edited" }])).toBeUndefined();
  });

  it("matches an active transcribe task using structured media refs", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-1",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "running",
      progress: 10,
      created_at: Date.now(),
      request_params: createTranscribeStepRequestParams(),
      artifacts: [artifact("video", "input", "E:/sample.mp4", "sample.mp4")],
    };

    expect(
      findActiveTranscribeTask(
        [task],
        { path: "E:/sample.mp4", name: "sample.mp4" },
      )?.id,
    ).toBe("task-1");
  });

  it("uses explicit audio refs when matching active transcribe tasks", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-1-ref",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "running",
      progress: 10,
      created_at: Date.now(),
      request_params: {
        steps: [
          {
            step_name: "transcribe",
            params: {
              audio_ref: {
                path: "E:/canonical/sample.mp4",
                name: "sample.mp4",
              },
            },
          },
        ],
      },
      artifacts: [artifact("video", "input", "E:/canonical/sample.mp4", "sample.mp4")],
    };

    expect(
      findActiveTranscribeTask(
        [task],
        { path: "E:/canonical/sample.mp4", name: "sample.mp4" },
      )?.id,
    ).toBe("task-1-ref");
  });

  it("does not fall back to stale audio_path when transcribe refs disagree", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-1-ref-mismatch",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "completed",
      progress: 100,
      created_at: Date.now(),
      request_params: {
        steps: [
          {
            step_name: "transcribe",
            params: {
              audio_ref: {
                path: "E:/canonical/sample.mp4",
                name: "sample.mp4",
              },
            },
          },
        ],
      },
      result: {
        success: true,
        artifacts: [],
        outputs: {
          transcription: transcriptionOutput("hello"),
        },
      },
      artifacts: [artifact("video", "input", "E:/canonical/sample.mp4", "sample.mp4")],
    };

    expect(
      mapTaskToTranscribeResult(
        task,
        { path: "E:/another/input.mp4", name: "input.mp4" },
      ),
    ).toBeNull();
    expect(mapTaskToTranscribeResult(task, null)?.video_ref).toEqual({
      path: "E:/canonical/sample.mp4",
      name: "sample.mp4",
    });
  });

  it("does not synthesize source media refs when the task publishes no artifacts", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-2",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "completed",
      progress: 100,
      created_at: Date.now(),
      request_params: {
        steps: [{ step_name: "transcribe", params: {} }],
      },
      result: {
        success: true,
        artifacts: [],
        outputs: {
          transcription: transcriptionOutput(
            "hello",
            [{ id: "1", start: 0, end: 1, text: "hello" }],
          ),
        },
      },
    };

    expect(mapTaskToTranscribeResult(task, null)).toEqual({
      segments: [{ id: "1", start: 0, end: 1, text: "hello" }],
      text: "hello",
      language: "auto",
      video_ref: null,
      subtitle_ref: null,
    });
  });

  it("does not match a completed transcribe task when canonical refs differ", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-completed-ref",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "completed",
      progress: 100,
      created_at: Date.now(),
      request_params: {
        steps: [
          {
            step_name: "transcribe",
            params: {
              audio_ref: {
                path: "E:/canonical/sample.mp4",
                name: "sample.mp4",
              },
            },
          },
        ],
      },
      artifacts: [artifact("video", "input", "E:/canonical/sample.mp4", "sample.mp4")],
    };

    expect(
      findCompletedTranscribeTask(
        [task],
        { path: "E:/another/input.mp4", name: "input.mp4" },
      ),
    ).toBeUndefined();
  });

  it("matches an active translation task using structured subtitle refs", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-translate",
      type: "pipeline",
      primary_operation: "translate",
      status: "running",
      progress: 15,
      created_at: Date.now(),
      request_params: {
        steps: [{
          step_name: "translate",
          params: {
            context_ref: {
              path: "E:/subs/demo.srt",
              name: "demo.srt",
            },
            mode: "standard",
          },
        }],
      },
      artifacts: [artifact("subtitle", "context", "E:/subs/demo.srt", "demo.srt")],
    };

    expect(
      findActiveTranslationTask(
        [task],
        { path: "E:/subs/demo.srt", name: "demo.srt" },
      )?.id,
    ).toBe("task-translate");
    expect(findActiveTranslationTask([task], { path: "e:\\SUBS\\Demo.srt", name: "Demo.srt" })).toBe(task);
  });

  it("recognizes numbered translations and proofread files consistently", () => {
    expect(getTranslationTargetLanguageFromPath("movie_en (1).srt")).toBe("English");
    expect(stripTranslationLanguageSuffix("movie_en (1)")).toBe("movie (1)");
    expect(stripTranslationLanguageSuffix("movie_PR (2)")).toBe("movie (2)");
  });

  it("matches translation and transcription media from task artifacts", () => {
    const translateTask: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-translate-ref",
      type: "pipeline",
      primary_operation: "translate",
      status: "running",
      progress: 15,
      created_at: Date.now(),
      request_params: {
        steps: [{
          step_name: "translate",
          params: {
            context_ref: {
              path: "E:/canonical/demo.srt",
              name: "demo.srt",
            },
            mode: "standard",
          },
        }],
      },
      artifacts: [artifact("subtitle", "input", "E:/canonical/demo.srt", "demo.srt")],
    };

    const transcribeTask: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-transcribe-ref",
      type: "pipeline",
      primary_operation: "transcribe",
      status: "completed",
      progress: 100,
      created_at: Date.now(),
      request_params: {
        steps: [{ step_name: "transcribe", params: {} }],
      },
      result: {
        success: true,
        artifacts: [artifact("subtitle", "output", "E:/sample.srt", "sample.srt")],
        outputs: {
          transcription: transcriptionOutput("hello"),
        },
      },
      artifacts: [
        artifact("video", "input", "E:/canonical/sample.mp4", "sample.mp4"),
        artifact("subtitle", "output", "E:/sample.srt", "sample.srt"),
      ],
    };

    expect(
      findActiveTranslationTask(
        [translateTask],
        { path: "E:/canonical/demo.srt", name: "demo.srt" },
      )?.id,
    ).toBe(
      "task-translate-ref",
    );
    expect(mapTaskToTranscribeResult(transcribeTask, null)).toEqual(
      expect.objectContaining({
        video_ref: {
          path: "E:/canonical/sample.mp4",
          name: "sample.mp4",
        },
      }),
    );
  });

  it("distinguishes translation context refs from output refs", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-translate-refs",
      type: "pipeline",
      primary_operation: "translate",
      status: "completed",
      progress: 100,
      created_at: Date.now(),
      request_params: { steps: [] },
      result: {
        success: true,
        artifacts: [artifact("subtitle", "output", "E:/canonical/output.srt", "output.srt")],
        outputs: {},
      },
      artifacts: [
        artifact("subtitle", "context", "E:/canonical/source.srt", "source.srt"),
        artifact("subtitle", "output", "E:/canonical/output.srt", "output.srt"),
      ],
    };

    expect(getTranslationTaskMediaRefs(task)).toEqual({
      sourceSubtitleRef: {
        path: "E:/canonical/source.srt",
        name: "source.srt",
        size: undefined,
        type: undefined,
        media_id: undefined,
        media_kind: undefined,
        role: undefined,
        origin: undefined,
      },
      targetSubtitleRef: {
        path: "E:/canonical/output.srt",
        name: "output.srt",
        size: undefined,
        type: undefined,
        media_id: undefined,
        media_kind: undefined,
        role: undefined,
        origin: undefined,
      },
    });
  });

  it("reads translated segments from the pipeline result contract", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-translate-result",
      type: "pipeline",
      primary_operation: "translate",
      status: "completed",
      progress: 100,
      created_at: Date.now(),
      request_params: {
        steps: [{
          step_name: "translate",
          params: {
            segments: [{ id: "1", start: 0, end: 1, text: "hello" }],
            context_ref: { path: "E:/canonical/source.srt", name: "source.srt" },
            target_language: "SimplifiedChinese",
            mode: "standard",
          },
        }],
      },
      result: {
        success: true,
        artifacts: [artifact("subtitle", "output", "E:/canonical/output.srt", "output.srt")],
        outputs: {
          translation: {
            segments: [{ id: "1", start: 0, end: 1, text: "你好" }],
            language: "SimplifiedChinese",
            mode: "standard",
          },
        },
      },
      artifacts: [
        artifact("subtitle", "context", "E:/canonical/source.srt", "source.srt"),
        artifact("subtitle", "output", "E:/canonical/output.srt", "output.srt"),
      ],
    };

    expect(getTranslationTaskSegments(task)).toEqual([
      { id: "1", start: 0, end: 1, text: "你好" },
    ]);
  });

  it("requires published task artifacts for translation media identity", () => {
    const task: Task = {
      ...BACKEND_TASK_CONTRACT_FIELDS,
      id: "task-translate-no-artifacts",
      type: "pipeline",
      status: "completed",
      progress: 100,
      created_at: Date.now(),
      request_params: { steps: [] },
      result: {
        success: true,
        artifacts: [],
        outputs: {},
      },
    };

    expect(
      findCompletedTranslationTask(
        [task],
        { path: "E:/another/source.srt", name: "source.srt" },
      ),
    ).toBeUndefined();
    expect(getTranslationTaskMediaRefs(task)).toEqual({
      sourceSubtitleRef: null,
      targetSubtitleRef: null,
    });
  });
});
