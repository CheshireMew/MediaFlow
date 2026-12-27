import type { PipelineRequest } from "../../types/api";
import { restoreStoredAsrExecutionPreferences } from "../persistence/asrExecutionPreferences";
import { restoreStoredTranslationPreferences } from "../persistence/translationPreferences";
import {
  restoreStoredSynthesisExecutionPreferences,
} from "../persistence/synthesisExecutionPreferences";
import {
  buildSynthesisOptionsFromPreferences,
  resolveSynthesisWatermarkReference,
} from "./synthesisExecution";

export type DownloadExecutionSettings = {
  default_download_path: string | null;
  auto_execute_flow: boolean;
  stepsForDownload?: (audioOnly: boolean) => ReturnType<typeof buildSharedAutoExecutionSteps>;
};

export function createDownloadBatch(settings: DownloadExecutionSettings): DownloadExecutionSettings {
  if (!settings.auto_execute_flow) return settings;
  const flows = new Map<boolean, ReturnType<typeof buildSharedAutoExecutionSteps>>();
  return {
    ...settings,
    stepsForDownload(audioOnly) {
      let shared = flows.get(audioOnly);
      if (!shared) {
        shared = buildSharedAutoExecutionSteps({ includeTranscription: true, includeSynthesis: !audioOnly });
        flows.set(audioOnly, shared);
      }
      return shared;
    },
  };
}

async function buildSharedSynthesisExecutionPayload() {
  const synthesisPreferences = restoreStoredSynthesisExecutionPreferences();
  return {
    options: buildSynthesisOptionsFromPreferences(synthesisPreferences),
    watermarkRef: await resolveSynthesisWatermarkReference(synthesisPreferences),
  };
}

export async function buildSharedAutoExecutionSteps(options: {
  includeTranscription: boolean;
  includeSynthesis: boolean;
}) {
  const asrPreferences = restoreStoredAsrExecutionPreferences();
  const translationPreferences = restoreStoredTranslationPreferences();
  const steps: Array<PipelineRequest["steps"][number]> = [];

  if (options.includeTranscription) {
    steps.push({
      step_name: "transcribe",
      params: {
        engine: asrPreferences.engine,
        model: asrPreferences.model,
        device: asrPreferences.device,
      },
    });
  }

  steps.push({
    step_name: "translate",
    params: {
      target_language: translationPreferences.targetLanguage,
      mode: translationPreferences.mode,
    },
  });
  if (options.includeSynthesis) {
    const synthesisPayload = await buildSharedSynthesisExecutionPayload();
    steps.push({
      step_name: "synthesize",
      params: {
        options: synthesisPayload.options,
        watermark_ref: synthesisPayload.watermarkRef,
      },
    });
  }

  return steps;
}
