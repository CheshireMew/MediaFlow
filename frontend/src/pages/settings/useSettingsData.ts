import { useEffect, useRef, useState } from "react";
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

export function useSettingsData(search: string, t: TFunction<"settings">) {
  const [settings, setSettings] = useState<ResolvedUserSettings | null>(null);
  const mutationRevision = useRef(0);
  const appliedRevision = useRef(0);
  const readRevision = useRef(0);
  const [notification, setNotification] = useState<Notification | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => resolveSettingsTab(search));
  const [smartSplitTextLimitInput, setSmartSplitTextLimitInput] = useState(
    String(DEFAULT_SMART_SPLIT_TEXT_LIMIT),
  );

  const showNotification: ShowSettingsNotification = (message, type = "success") => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 3000);
  };

  const updatePreferences = async (patch: UserPreferencesPatch, successMessage?: string) => {
    const revision = ++mutationRevision.current;
    try {
      const res = await settingsService.updatePreferences(patch);
      if (revision >= appliedRevision.current) {
        appliedRevision.current = revision;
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
  }, [t]);

  useEffect(() => {
    setActiveTab(resolveSettingsTab(search));
  }, [search]);

  useEffect(() => {
    if (!settings) return;
    setSmartSplitTextLimitInput(String(normalizeSmartSplitTextLimit(settings.smart_split_text_limit)));
  }, [settings]);

  return {
    activeTab,
    fetchSettings,
    notification,
    setActiveTab,
    setSettings,
    setSmartSplitTextLimitInput,
    settings,
    showNotification,
    smartSplitTextLimitInput,
    updatePreferences,
  };
}
