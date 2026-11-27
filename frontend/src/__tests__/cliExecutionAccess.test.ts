import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../api/client";
import { ensureCliTranscriptionConfigured, ensureAiTranslationConfigured } from "../services/domain/executionAccess";
import { NavigationService } from "../services/ui/navigation";
import { handleExecutionSetupError } from "../services/ui/executionSetupError";
import { toast } from "../utils/toast";

vi.spyOn(apiClient, "getSettings");
vi.spyOn(NavigationService, "navigate").mockImplementation(() => undefined);
vi.spyOn(toast, "warning").mockImplementation(() => undefined);

describe("CLI executable preflight", () => {
  beforeEach(() => vi.clearAllMocks());

  it("accepts an existing executable returned by the backend", async () => {
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      faster_whisper_cli_path: "E:/MediaFlow/faster-whisper-xxl.exe",
      faster_whisper_cli_available: true,
    });
    await expect(ensureCliTranscriptionConfigured("cli")).resolves.toBeUndefined();
    expect(NavigationService.navigate).not.toHaveBeenCalled();
  });

  it("rechecks the backend before every attempt", async () => {
    const path = "E:/MediaFlow/faster-whisper-xxl.exe";
    vi.mocked(apiClient.getSettings)
      .mockResolvedValueOnce({ faster_whisper_cli_path: path, faster_whisper_cli_available: true })
      .mockResolvedValueOnce({ faster_whisper_cli_path: path, faster_whisper_cli_available: false });
    await ensureCliTranscriptionConfigured("cli");
    const error = await ensureCliTranscriptionConfigured("cli").catch(error => error);
    expect(error.message).toContain(path);
    expect(NavigationService.navigate).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(handleExecutionSetupError(error)).toBe(true);
    expect(NavigationService.navigate).toHaveBeenCalledWith("settings", { settings_tab: "general" });
    expect(toast.warning).toHaveBeenCalled();
  });

  it("does not require the external executable for builtin transcription", async () => {
    await ensureCliTranscriptionConfigured("builtin");
    expect(apiClient.getSettings).not.toHaveBeenCalled();
  });
});


it("AI preflight is side-effect-free until the UI chooses to guide the user", async () => {
  vi.clearAllMocks();
  vi.mocked(apiClient.getSettings).mockResolvedValue({ llm_providers: [] });
  const error = await ensureAiTranslationConfigured().catch(error => error);
  expect(error.code).toBe("AI_TRANSLATION_SETUP_REQUIRED");
  expect(NavigationService.navigate).not.toHaveBeenCalled();
  expect(toast.warning).not.toHaveBeenCalled();
  expect(handleExecutionSetupError(error)).toBe(true);
  expect(NavigationService.navigate).toHaveBeenCalledWith("settings", { settings_tab: "llm" });
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(handleExecutionSetupError(new Error("network"))).toBe(false);
  expect(toast.warning).toHaveBeenCalledTimes(1);
});
