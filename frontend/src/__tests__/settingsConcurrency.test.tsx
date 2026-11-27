import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { TFunction } from "i18next";
import { apiClient } from "../api/client";
import { settingsService } from "../services/domain/settingsService";
import { useSettingsData } from "../pages/settings/useSettingsData";
import { createMockUserSettings } from "./testUtils/mockUserSettings";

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
