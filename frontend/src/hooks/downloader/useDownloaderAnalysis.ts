import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { isApiError, type AnalyzeResult } from "../../api/client";
import { translateMediaError } from "../../services/ui/taskMessage";
import { desktopBrowserService } from "../../services/desktop";
import { downloaderService, isDesktopRuntime } from "../../services/domain";
import { prewarmFasterWhisperCliFromStoredPreferences } from "../../services/asrCliPrewarm";

type UseDownloaderAnalysisOptions = {
  url: string;
  onSingleAnalysis: (analysis: AnalyzeResult) => Promise<void>;
};

export function useDownloaderAnalysis({ url, onSingleAnalysis }: UseDownloaderAnalysisOptions) {
  const { t } = useTranslation("downloader");
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playlistInfo, setPlaylistInfo] = useState<AnalyzeResult | null>(null);
  const [showPlaylistDialog, setShowPlaylistDialog] = useState(false);
  const [selectedItems, setSelectedItems] = useState<number[]>([]);
  const [lastAnalysis, setLastAnalysis] = useState<AnalyzeResult | null>(null);

  const generation = useRef(0);
  const [login, setLogin] = useState<{ url: string; domain: string; generation: number } | null>(null);
  useEffect(() => () => { generation.current++; }, []);
  const resetAnalysis = useCallback(() => {
    generation.current++;
    setAnalyzing(false);
    setLogin(null);
    setLastAnalysis(null);
    setPlaylistInfo(null);
    setSelectedItems([]);
    setShowPlaylistDialog(false);
    setError(null);
  }, []);

  const processAnalysis = useCallback(async (analysis: AnalyzeResult) => {
    setLastAnalysis(analysis);
    if (analysis.type === "playlist" && analysis.items && analysis.items.length > 1) {
      setPlaylistInfo(analysis);
      setSelectedItems([]);
      setShowPlaylistDialog(true);
      return;
    }
    await onSingleAnalysis(analysis);
  }, [onSingleAnalysis]);

  const runAnalysis = useCallback(async (domain?: string) => {
    if (!url) return;
    resetAnalysis();
    const id = generation.current;
    const current = () => generation.current === id;
    prewarmFasterWhisperCliFromStoredPreferences();
    setAnalyzing(true);
    try {
      if (domain) {
        if (!isDesktopRuntime()) {
          setError(t("feedback.desktopRequired"));
          return;
        }
        setError(t("feedback.openingBrowser"));
        try {
          const cookies = await desktopBrowserService.fetchCookies(`https://${domain}`);
          if (!current()) return;
          if (!cookies.length) {
            setError(t("feedback.cookiesMissing", { domain }));
            return;
          }
          const saved = await downloaderService.saveCookies(domain, cookies);
          if (!current()) return;
          if (!saved.has_valid_cookies || saved.domain !== domain) {
            setError(t("feedback.cookiesMissing", { domain }));
            return;
          }
          setError(null);
        } catch (error) {
          if (current()) setError(t("feedback.cookiesFailed", { detail: error instanceof Error ? error.message : "" }));
          return;
        }
      }
      const response = await downloaderService.analyzeUrl(url);
      if (current()) await processAnalysis(response);
    } catch (error) {
      if (!current()) return;
      if (isApiError(error) && error.endpoint === "/analyze/") {
        if (error.kind === "timeout") {
          setError(t("feedback.analysisTimeout"));
          return;
        }
        const host = error.details.cookie_domain;
        if (error.code === "auth_required" && typeof host === "string" && matchesLoginDomain(url, host)) {
          setLogin({ domain: host, url, generation: id });
          setError(t("feedback.loginRequired", { domain: host }));
          return;
        }
        setError(translateMediaError(t, error.kind === "network" ? "network" : error.code,
          error.message || t("feedback.analysisFailed")));
        return;
      }
      setError(error instanceof Error ? error.message : t("feedback.analysisFailed"));
    } finally {
      if (current()) setAnalyzing(false);
    }
  }, [processAnalysis, resetAnalysis, t, url]);

  const analyzeAndDownload = useCallback(() => runAnalysis(), [runAnalysis]);
  const retryWithLogin = useCallback(async () => {
    if (login?.url === url && login.generation === generation.current) await runAnalysis(login.domain);
  }, [login, runAnalysis, url]);
  const toggleItemSelection = useCallback((index: number) => {
    setSelectedItems((current) => current.includes(index)
      ? current.filter((item) => item !== index)
      : [...current, index]);
  }, []);

  return {
    analyzing,
    error,
    setError,
    playlistInfo,
    showPlaylistDialog,
    setShowPlaylistDialog,
    selectedItems,
    setSelectedItems,
    lastAnalysis,
    analyzeAndDownload,
    loginDomain: login?.url === url ? login.domain : null,
    retryWithLogin,
    resetAnalysis,
    toggleItemSelection,
  };
}

function matchesLoginDomain(url: string, domain: string) {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    if (hostname === "youtu.be" || hostname.endsWith(".youtube.com")) return domain === "youtube.com";
    return hostname === domain && /^[a-z0-9.-]+$/.test(domain);
  } catch {
    return false;
  }
}
