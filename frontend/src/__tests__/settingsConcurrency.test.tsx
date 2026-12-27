import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { TFunction } from "i18next";
import { apiClient } from "../api/client";
import { settingsService } from "../services/domain/settingsService";
import { useSettingsData } from "../pages/settings/useSettingsData";
import { createMockUserSettings } from "./testUtils/mockUserSettings";

import { useLlmProviderSettings } from "../pages/settings/useLlmProviderSettings";
vi.mock("../components/ui/confirmationContext", () => ({ useConfirmation: () => vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test("settings changes are sent in order and reads cannot pass an unfinished write", async () => {
  const first = deferred<Awaited<ReturnType<typeof apiClient.updatePreferences>>>();
  const original = createMockUserSettings({ auto_execute_flow: false, auto_trim_silence: false });
  const final = { ...original, auto_execute_flow: true, auto_trim_silence: true };
  const write = vi.spyOn(apiClient, "updatePreferences").mockReturnValueOnce(first.promise).mockResolvedValueOnce(final);
  const read = vi.spyOn(apiClient, "getSettings").mockResolvedValue(final);
  const one = settingsService.updatePreferences({ auto_execute_flow: true });
  const two = settingsService.updatePreferences({ auto_trim_silence: true });
  const snapshot = settingsService.getSettings();
  await Promise.resolve(); await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  first.resolve({ ...original, auto_execute_flow: true });
  await Promise.all([one, two]);
  expect(await snapshot).toMatchObject({ auto_execute_flow: true, auto_trim_silence: true });
  expect(write.mock.calls.map(([patch]) => patch)).toEqual([{ auto_execute_flow: true }, { auto_trim_silence: true }]);
});

test("a late older mutation response cannot replace a newer settings snapshot", async () => {
  const original = createMockUserSettings({ auto_execute_flow: false, auto_trim_silence: false });
  vi.spyOn(settingsService, "getSettings").mockResolvedValue(original);
  const older = deferred<Awaited<ReturnType<typeof settingsService.updatePreferences>>>();
  const newer = deferred<Awaited<ReturnType<typeof settingsService.updatePreferences>>>();
  vi.spyOn(settingsService, "updatePreferences").mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  const t = ((key: string) => key) as TFunction<"settings">;
  const { result } = renderHook(() => useSettingsData("?tab=general", t));
  await act(async () => { await Promise.resolve(); });
  let one!: Promise<unknown>, two!: Promise<unknown>;
  act(() => {
    one = result.current.updatePreferences({ auto_execute_flow: true });
    two = result.current.updatePreferences({ auto_trim_silence: true });
  });
  await act(async () => { newer.resolve({ ...original, auto_execute_flow: true, auto_trim_silence: true }); await two; });
  await act(async () => { older.resolve({ ...original, auto_execute_flow: true }); await one; });
  expect(result.current.settings).toMatchObject({ auto_execute_flow: true, auto_trim_silence: true });
});

test("a stale initial read cannot overwrite a preference saved while the read was pending", async () => {
  const original = createMockUserSettings({ auto_execute_flow: false });
  const initial = deferred<Awaited<ReturnType<typeof settingsService.getSettings>>>();
  vi.spyOn(settingsService, "getSettings").mockReturnValue(initial.promise);
  vi.spyOn(settingsService, "updatePreferences").mockResolvedValue({ ...original, auto_execute_flow: true });
  const t = ((key: string) => key) as TFunction<"settings">;
  const { result } = renderHook(() => useSettingsData("", t));
  await act(async () => { await result.current.updatePreferences({ auto_execute_flow: true }); });
  await act(async () => { initial.resolve(original); await initial.promise; });
  expect(result.current.settings?.auto_execute_flow).toBe(true);
});

test("independent setting drafts survive unrelated saves and edits made after a save starts", async () => {
  const original = createMockUserSettings({ smart_split_text_limit: 18, faster_whisper_cli_path: null });
  vi.spyOn(settingsService, "getSettings").mockResolvedValue(original);
  const pending = deferred<Awaited<ReturnType<typeof settingsService.updatePreferences>>>();
  vi.spyOn(settingsService, "updatePreferences")
    .mockResolvedValueOnce({ ...original, auto_execute_flow: true })
    .mockReturnValueOnce(pending.promise);
  const t = ((key: string) => key) as TFunction<"settings">;
  const { result } = renderHook(() => useSettingsData("", t));
  await act(async () => { await Promise.resolve(); });
  act(() => {
    result.current.setSmartSplitTextLimitInput("32");
    result.current.setFasterWhisperCliPathInput("D:/Tools/new-whisper.exe");
  });
  await act(async () => { await result.current.updatePreferences({ auto_execute_flow: true }); });
  expect(result.current.smartSplitTextLimitInput).toBe("32");
  expect(result.current.fasterWhisperCliPathInput).toBe("D:/Tools/new-whisper.exe");
  let save!: Promise<unknown>;
  act(() => { save = result.current.updatePreferences({ smart_split_text_limit: 32 }); });
  act(() => result.current.setSmartSplitTextLimitInput("18"));
  await act(async () => { pending.resolve({ ...original, smart_split_text_limit: 32 }); await save; });
  expect(result.current.settings?.smart_split_text_limit).toBe(32);
  expect(result.current.smartSplitTextLimitInput).toBe("18");
  expect(result.current.fasterWhisperCliPathInput).toBe("D:/Tools/new-whisper.exe");
});

test("provider credentials and late connection results stay with the chosen endpoint", async () => {
  const pending = deferred<Awaited<ReturnType<typeof settingsService.testProviderConnection>>>();
  const probe = vi.spyOn(settingsService, "testProviderConnection").mockReturnValue(pending.promise);
  const save = vi.spyOn(settingsService, "updatePreferences");
  const notify = vi.fn();
  const { result } = renderHook(() => useLlmProviderSettings({
    settings: createMockUserSettings(), setSettings: vi.fn(), fetchSettings: vi.fn(),
    showNotification: notify, clearNotification: vi.fn(), t: ((key: string) => key) as TFunction<"settings">,
  }));
  act(() => result.current.openAdd());
  act(() => result.current.setFormData(prev => ({ ...prev, api_key: "fixture" })));
  let first!: Promise<void>;
  act(() => { first = result.current.handleTestConnection(); });
  act(() => result.current.applyProviderPreset("openai"));
  expect(result.current.formData.api_key).toBe("");
  expect(result.current.isTestingConnection).toBe(false);
  await act(() => result.current.handleSaveProvider());
  await act(() => result.current.handleTestConnection());
  expect(save).not.toHaveBeenCalled();
  expect(probe).toHaveBeenCalledTimes(1);
  act(() => result.current.setFormData(prev => ({ ...prev, api_key: "next" })));
  act(() => result.current.handleBaseUrlChange("https://example.invalid/v2"));
  expect(result.current.formData.api_key).toBe("");
  notify.mockClear();
  pending.resolve({ message: "old" } as Awaited<typeof pending.promise>);
  await act(() => first);
  expect(notify).not.toHaveBeenCalled();
});
