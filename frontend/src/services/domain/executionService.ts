import type {
  ClipExportRequest,
  DownloadParams,
  PipelineRequest,
  SynthesizeOptions,
} from "../../types/api";
import type { SubtitleSegment } from "../../types/task";
import {
  isVideoMediaReference,
  type MediaReference,
} from "../ui/mediaReference";
import type { ExecutionOutcome } from "./taskSubmission";
import {
  requireExecutionMediaReference,
} from "./executionPayload";
import {
  ensureAiTranslationConfigured,
  ensureCliTranscriptionConfigured,
} from "./executionAccess";
import { settingsService } from "./settingsService";
import {
  executeTaskSubmission,
} from "./executionExecutor";
import type { TranslationTargetLanguage } from "./translationTargetLanguages";
import i18n from "../../i18n";
import { buildSharedAutoExecutionSteps, type DownloadExecutionSettings } from "./autoExecution";

export { createDownloadBatch } from "./autoExecution";
export { isDesktopRuntime } from "../desktop";

function omitUndefinedFields<T extends Record<string, unknown>>(payload: T) {
  return Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== undefined),
  ) as T;
}

export const executionService = {
  async transcribe(payload: {
    audio_ref: MediaReference;
    task_name: string;
    engine?: "builtin" | "cli";
    model: string;
    device: string;
    language?: string | null;
    initial_prompt?: string | null;
  }): Promise<ExecutionOutcome> {
    await ensureCliTranscriptionConfigured(payload.engine);

    const audio = requireExecutionMediaReference(payload.audio_ref, "Transcription audio");
    const settings = await settingsService.getSettings();
    const extraSteps = settings.auto_execute_flow
      ? await buildSharedAutoExecutionSteps({
          includeTranscription: false,
          includeSynthesis: isVideoMediaReference(audio),
        })
      : [];
    return executeTaskSubmission({
      pipeline_id: "transcriber_tool",
      task_name: payload.task_name,
      steps: [
        {
          step_name: "transcribe",
          params: omitUndefinedFields({
            audio_ref: audio,
            engine: payload.engine ?? "builtin",
            model: payload.model,
            device: payload.device,
            language: payload.language,
            initial_prompt: payload.initial_prompt,
          }),
        },
        ...extraSteps,
      ],
    });
  },

  async translate(payload: {
    segments: SubtitleSegment[];
    target_language: TranslationTargetLanguage;
    mode: "standard" | "intelligent" | "proofread";
    context_ref?: MediaReference | null;
  }): Promise<ExecutionOutcome> {
    await ensureAiTranslationConfigured();

    return executeTaskSubmission({
      pipeline_id: "translator_tool",
      task_name: payload.context_ref?.name || i18n.t("common:taskNames.translation"),
      steps: [{
        step_name: "translate",
        params: { ...payload, context_ref: payload.context_ref ?? null },
      }],
    });
  },

  async synthesize(payload: {
    task_id?: string;
    video_ref: MediaReference;
    srt_ref?: MediaReference | null;
    subtitle_snapshot?: string;
    overwrite_version?: string;
    watermark_ref?: MediaReference | null;
    output_ref?: MediaReference | null;
    options: SynthesizeOptions;
  }): Promise<ExecutionOutcome> {
    return executeTaskSubmission({
      pipeline_id: "synthesis_tool",
      task_name: payload.video_ref?.name || i18n.t("common:taskNames.synthesis"),
      steps: [{
        step_name: "synthesize",
        params: omitUndefinedFields({
          video_ref: requireExecutionMediaReference(payload.video_ref, "Synthesis video"),
          srt_ref: payload.srt_ref ? requireExecutionMediaReference(payload.srt_ref, "Synthesis subtitle") : null,
          subtitle_snapshot: payload.subtitle_snapshot,
          overwrite_version: payload.overwrite_version,
          watermark_ref: payload.watermark_ref ? requireExecutionMediaReference(payload.watermark_ref, "Synthesis watermark") : null,
          output_ref: payload.output_ref ? requireExecutionMediaReference(payload.output_ref, "Synthesis output") : null,
          options: payload.options,
        }),
      }],
    });
  },

  async exportClips(payload: ClipExportRequest): Promise<ExecutionOutcome> {
    return executeTaskSubmission({
      pipeline_id: "clip_export_tool",
      task_name: payload.video_ref?.name || i18n.t("common:taskNames.exportClips"),
      steps: [{
        step_name: "clip_export",
        params: {
          ...payload,
          video_ref: requireExecutionMediaReference(payload.video_ref, "Video"),
          srt_ref: payload.srt_ref ? requireExecutionMediaReference(payload.srt_ref, "Subtitle") : null,
          watermark_ref: payload.watermark_ref ? requireExecutionMediaReference(payload.watermark_ref, "Watermark") : null,
        },
      }],
    });
  },

  async download(
    pipeline: PipelineRequest,
    settings?: DownloadExecutionSettings,
  ): Promise<ExecutionOutcome> {
    const downloadStep = pipeline.steps.find((step) => step.step_name === "download");
    const download = downloadStep?.params as DownloadParams | undefined;
    const audioOnly = download?.media_kind === "audio" || download?.resolution === "audio";
    const extraSteps = settings?.auto_execute_flow && pipeline.steps.length === 1
      ? await (settings.stepsForDownload?.(audioOnly) ?? buildSharedAutoExecutionSteps({
          includeTranscription: true, includeSynthesis: !audioOnly,
        }))
      : [];
    return executeTaskSubmission({
      ...pipeline,
      steps: [...pipeline.steps, ...extraSteps].map((step) => {
        if (step.step_name !== "download") {
          return step;
        }
        const downloadParams = step.params as DownloadParams;
        return {
          ...step,
          params: omitUndefinedFields({
            ...downloadParams,
            output_dir: undefined,
          }),
        };
      }),
    });
  },
};
