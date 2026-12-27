import { request } from "./http";
import type {
  ElectronCookie,
  CookieStatusResponse,
  UserSettings,
  UserPreferencesPatch,
  UiStatePatch,
  ActiveProviderResponse,
  ProviderConnectionRequest,
  ProviderConnectionResponse,
  ToolUpdateResponse,
  FasterWhisperCliInstallResponse,
  FasterWhisperCliPrewarmRequest,
  FasterWhisperCliPrewarmResponse,
  CudaReadinessResponse,
} from "../types/api";

export const settingsEndpoints = {
  // Cookie management
  saveCookies: (domain: string, cookies: ElectronCookie[]) => {
    return request<CookieStatusResponse>("/cookies/save", {
      method: "POST",
      body: JSON.stringify({ domain, cookies }),
    });
  },

  // Settings API
  getSettings: () => {
    return request<UserSettings>("/settings/");
  },

  updatePreferences: (patch: UserPreferencesPatch) => {
    return request<UserSettings>("/settings/preferences", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  },

  patchUiState: (patch: UiStatePatch, options?: { keepalive?: boolean }) => {
    return request<UserSettings>("/settings/ui-state", {
      method: "PATCH",
      body: JSON.stringify(patch),
      keepalive: options?.keepalive,
    });
  },

  setActiveProvider: (providerId: string) => {
    return request<ActiveProviderResponse>("/settings/active-provider", {
      method: "POST",
      body: JSON.stringify({ provider_id: providerId }),
    });
  },

  testProviderConnection: (provider: ProviderConnectionRequest) => {
    return request<ProviderConnectionResponse>("/settings/test-provider", {
      method: "POST",
      body: JSON.stringify(provider),
    });
  },

  updateYtDlp: () => {
    return request<ToolUpdateResponse>("/settings/update-yt-dlp", {
      method: "POST",
    }, 300_000);
  },

  installFasterWhisperCli: () => {
    return request<FasterWhisperCliInstallResponse>("/settings/install-faster-whisper-cli", {
      method: "POST",
    }, 1_800_000);
  },

  prewarmFasterWhisperCli: (payload: FasterWhisperCliPrewarmRequest) => {
    return request<FasterWhisperCliPrewarmResponse>("/settings/prewarm-faster-whisper-cli", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  getCudaReadiness: () => {
    return request<CudaReadinessResponse>("/settings/cuda-readiness");
  },
};
