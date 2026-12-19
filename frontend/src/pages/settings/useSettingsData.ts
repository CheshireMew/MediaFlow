import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import type { TFunction } from "i18next";
import type { UserPreferencesPatch } from "../../types/api";
import { isApiError } from "../../api/client";
import {
  settingsService,
  type ResolvedUserSettings,
} from "../../services/domain";
import {
  DEFAULT_SMART_SPLIT_TEXT_LIMIT,
  normalizeSmartSplitTextLimit,
} from "../../utils/subtitleSmartSplit";
import { isSettingsTab, type SettingsTab } from "./settingsTabModel";

export interface Notification {
  message: string;
  type: "success" | "error";
}

export type ShowSettingsNotification = (
  message: string,
  type?: Notification["type"],
) => void;

export function resolveSettingsTab(search: string): SettingsTab {
  const tab = new URLSearchParams(search).get("tab");
  return isSettingsTab(tab) ? tab : "llm";
}

function useSettingDraft(initialValue: string) {
  const [value, setValueState] = useState(initialValue);
  const draft = useRef({ value: initialValue, baseline: initialValue, revision: 0 });
  const setValue = useCallback((update: SetStateAction<string>) => {
    const next = typeof update === "function" ? update(draft.current.value) : update;
    if (next === draft.current.value) return;
    draft.current.value = next;
    draft.current.revision += 1;
    setValueState(next);
  }, []);
  const capture = useCallback(() => draft.current.revision, []);
  const accept = useCallback((saved: string, submittedRevision?: number) => {
    const current = draft.current;
    if (submittedRevision === undefined ? current.value === current.baseline : submittedRevision === current.revision) {
      current.value = saved;
      setValueState(saved);
    }
    current.baseline = saved;
  }, []);
  return { value, setValue, capture, accept };
}

export function useSettingsData(search: string, t: TFunction<"settings">) {
  const [settings, setSettings] = useState<ResolvedUserSettings | null>(null);
  const mutationRevision = useRef(0);
  const appliedRevision = useRef(0);
  const readRevision = useRef(0);
  const [notification, setNotification] = useState<Notification | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => resolveSettingsTab(search));
  const notificationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { value: smartSplitTextLimitInput, setValue: setSmartSplitTextLimitInput,
    capture: captureSmartSplit, accept: acceptSmartSplit } = useSettingDraft(
    String(DEFAULT_SMART_SPLIT_TEXT_LIMIT),
  );
  const { value: fasterWhisperCliPathInput, setValue: setFasterWhisperCliPathInput,
    capture: captureCliPath, accept: acceptCliPath } = useSettingDraft("");

  const clearNotification = useCallback(() => {
    if (notificationTimer.current) clearTimeout(notificationTimer.current);
    notificationTimer.current = null;
    setNotification(null);
  }, []);
  useEffect(() => () => {
    if (notificationTimer.current) clearTimeout(notificationTimer.current);
  }, []);

  const showNotification: ShowSettingsNotification = useCallback((message, type = "success") => {
    if (notificationTimer.current) clearTimeout(notificationTimer.current);
    setNotification({ message, type });
    notificationTimer.current = type === "success" ? setTimeout(clearNotification, 3000) : null;
  }, [clearNotification]);

  const updatePreferences = async (patch: UserPreferencesPatch, successMessage?: string) => {
    const revision = ++mutationRevision.current;
    const smartSplitSubmission = "smart_split_text_limit" in patch ? captureSmartSplit() : undefined;
    const cliPathSubmission = "faster_whisper_cli_path" in patch ? captureCliPath() : undefined;
    try {
      const res = await settingsService.updatePreferences(patch);
      if (revision >= appliedRevision.current) {
        appliedRevision.current = revision;
        acceptSmartSplit(String(normalizeSmartSplitTextLimit(res.smart_split_text_limit)), smartSplitSubmission);
        acceptCliPath(res.faster_whisper_cli_path ?? "", cliPathSubmission);
        setSettings(res);
      }
      showNotification(successMessage || t("general.updateSuccess"));
      return res;
    } catch (error) {
      const invalidCliPath = "faster_whisper_cli_path" in patch &&
        isApiError(error) && error.status === 400;
      showNotification(
        t(invalidCliPath ? "general.cliPathInvalid" : "general.updateFailed"),
        "error",
      );
      return null;
    }
  };

  const fetchSettings = async () => {
    const mutation = mutationRevision.current;
    const read = ++readRevision.current;
    try {
      const data = await settingsService.getSettings();
      if (mutation === mutationRevision.current && read === readRevision.current) setSettings(data);
    } catch (error) {
      console.error("Failed to load settings:", error);
      showNotification(t("loadFailed"), "error");
    }
  };

  useEffect(() => {
    let cancelled = false;
    const mutation = mutationRevision.current;
    const read = ++readRevision.current;
    settingsService
      .getSettings()
      .then((data) => {
        if (!cancelled && mutation === mutationRevision.current && read === readRevision.current) setSettings(data);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Failed to load settings:", error);
        showNotification(t("loadFailed"), "error");
      });
    return () => {
      cancelled = true;
    };
  }, [showNotification, t]);

  useEffect(() => {
    setActiveTab(resolveSettingsTab(search));
  }, [search]);

  useEffect(() => {
    if (!settings) return;
    acceptSmartSplit(String(normalizeSmartSplitTextLimit(settings.smart_split_text_limit)));
    acceptCliPath(settings.faster_whisper_cli_path ?? "");
  }, [acceptCliPath, acceptSmartSplit, settings]);

  return {
    activeTab,
    fetchSettings,
    clearNotification,
    fasterWhisperCliPathInput,
    notification,
    setActiveTab,
    setSettings,
    setSmartSplitTextLimitInput,
    setFasterWhisperCliPathInput,
    settings,
    showNotification,
    smartSplitTextLimitInput,
    updatePreferences,
  };
}
