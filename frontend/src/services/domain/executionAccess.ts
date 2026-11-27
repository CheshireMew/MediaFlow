import type { TranscriptionEngine } from "../../types/api";
import { settingsService } from "./settingsService";

const AI_TRANSLATION_SETUP_REQUIRED = "AI_TRANSLATION_SETUP_REQUIRED";
const CLI_TRANSCRIPTION_SETUP_REQUIRED = "CLI_TRANSCRIPTION_SETUP_REQUIRED";

export class AiTranslationSetupRequiredError extends Error {
  code = AI_TRANSLATION_SETUP_REQUIRED;

  constructor() {
    super("AI translation provider configuration is required");
    this.name = "AiTranslationSetupRequiredError";
  }
}

export class CliTranscriptionSetupRequiredError extends Error {
  code = CLI_TRANSCRIPTION_SETUP_REQUIRED;

  readonly path: string;

  constructor(path = "") {
    super(path ? `Configured CLI executable is unavailable: ${path}` : "CLI executable configuration is required");
    this.name = "CliTranscriptionSetupRequiredError";
    this.path = path;
  }
}

export function isAiTranslationSetupRequiredError(
  error: unknown,
): error is AiTranslationSetupRequiredError {
  return (
    error instanceof AiTranslationSetupRequiredError ||
    (error instanceof Error &&
      "code" in error &&
      error.code === AI_TRANSLATION_SETUP_REQUIRED)
  );
}

export function isCliTranscriptionSetupRequiredError(
  error: unknown,
): error is CliTranscriptionSetupRequiredError {
  return (
    error instanceof CliTranscriptionSetupRequiredError ||
    (error instanceof Error &&
      "code" in error &&
      error.code === CLI_TRANSCRIPTION_SETUP_REQUIRED)
  );
}

export async function ensureAiTranslationConfigured(): Promise<void> {
  const settings = await settingsService.getSettings();
  const activeProvider = settings.llm_providers.find((provider) => provider.is_active);
  const apiKey = activeProvider?.api_key?.trim();

  if (apiKey) {
    return;
  }

  throw new AiTranslationSetupRequiredError();
}

export async function ensureCliTranscriptionConfigured(
  engine?: TranscriptionEngine,
): Promise<void> {
  if (engine !== "cli") {
    return;
  }

  const settings = await settingsService.getSettings();
  const cliPath = settings.faster_whisper_cli_path?.trim();

  if (cliPath && settings.faster_whisper_cli_available) {
    return;
  }

  throw new CliTranscriptionSetupRequiredError(cliPath);
}
