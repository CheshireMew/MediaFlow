import { useState, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { SubtitleSegment } from "../../../../types/task";
import {
  computeDefaultSubtitleFontSize,
  DEFAULT_SUBTITLE_POSITION,
  type SubtitlePreset,
  type SubtitleStyleValues,
} from "../../../../services/domain";
import { detectFontAvailability } from "../fontUtils";
import {
  DEFAULT_SYNTHESIS_EXECUTION_PREFERENCES,
  updateStoredSynthesisExecutionPreferences,
  type SynthesisExecutionPreferences,
} from "../../../../services/persistence/synthesisExecutionPreferences";
import { presetStyle, useSubtitlePresets } from "./useSubtitlePresets";

function styleValues(preferences: SynthesisExecutionPreferences["subtitleStyle"]): SubtitleStyleValues {
  const { fontName, fontSize, fontColor, isBold, isItalic, outlineSize, shadowSize, outlineColor,
    bgEnabled, bgColor, bgOpacity, bgPadding, alignment, multilineAlign } = preferences;
  return { fontName, fontSize, fontColor, isBold, isItalic, outlineSize, shadowSize, outlineColor,
    bgEnabled, bgColor, bgOpacity, bgPadding, alignment, multilineAlign };
}

export interface SubtitleStyleState extends SubtitleStyleValues {
  isFontAvailable: boolean;
  // Setters
  setFontSize: (v: number) => void;
  setFontColor: (v: string) => void;
  setFontName: (v: string) => void;
  setIsBold: (v: boolean) => void;
  setIsItalic: (v: boolean) => void;
  setOutlineSize: (v: number) => void;
  setShadowSize: (v: number) => void;
  setOutlineColor: (v: string) => void;
  setBgEnabled: (v: boolean) => void;
  setBgColor: (v: string) => void;
  setBgOpacity: (v: number) => void;
  setBgPadding: (v: number) => void;
  setAlignment: (v: number) => void;
  setMultilineAlign: (v: "bottom" | "center" | "top") => void;
  // Presets
  customPresets: SubtitlePreset[];
  presetNameInput: string | null;
  setPresetNameInput: (v: string | null) => void;
  confirmSavePreset: () => void;
  applyPreset: (preset: SubtitlePreset) => void;
  deletePreset: (label: string) => void;
  // Position
  subPos: { x: number; y: number };
  setSubPos: (v: { x: number; y: number }) => void;
  resetSubPos: () => void;
  // Computed
  currentSubtitle: string;
  fontAvailabilityMessage: string | null;
  // Init guard (shared with other hooks)
  isInitialized: React.MutableRefObject<boolean>;
}

export function useSubtitleStyle(
  isOpen: boolean,
  regions: SubtitleSegment[],
  currentTime: number,
  outputSize: { w: number; h: number },
  videoPath: string | null,
  persistedPreferences: SynthesisExecutionPreferences,
): SubtitleStyleState {
  const { t } = useTranslation("synthesis");
  const [subtitleStyleValues, setStyle] = useState<SubtitleStyleValues>(
    () => styleValues(DEFAULT_SYNTHESIS_EXECUTION_PREFERENCES.subtitleStyle),
  );
  const { fontName } = subtitleStyleValues;
  const { setCustomPresets, setPresetNameInput, ...presets } = useSubtitlePresets(subtitleStyleValues);
  const patchStyle = (patch: Partial<SubtitleStyleValues>) => setStyle(previous => ({ ...previous, ...patch }));
  const [fontAvailable, setFontAvailable] = useState(true);
  const [subPos, setSubPos] = useState({ ...DEFAULT_SUBTITLE_POSITION });

  const isInitialized = useRef(false);
  const outputSizeRef = useRef(outputSize);
  const lastRecommendedVideoKey = useRef<string | null>(null);
  const lastManualFontSizeVideoKey = useRef<string | null>(null);

  const resolveVideoKey = (path: string | null) => path ?? "__unknown_video__";
  const setFontSize = (value: number) => {
    patchStyle({ fontSize: value });
    lastManualFontSizeVideoKey.current = resolveVideoKey(videoPath);
  };

  const currentSubtitle = useMemo(() => {
    const seg = regions.find(
      (r) => currentTime >= r.start && currentTime < r.end,
    );
    return seg ? seg.text : "";
  }, [currentTime, regions]);

  useEffect(() => {
    let cancelled = false;

    const availabilityCheck = detectFontAvailability(fontName);

    void availabilityCheck.then((available) => {
      if (!cancelled) {
        setFontAvailable(available);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [fontName]);

  const fontAvailabilityMessage = fontAvailable
    ? null
    : t("style.fontUnavailable", { fontName });

  useEffect(() => {
    outputSizeRef.current = outputSize;
  }, [outputSize]);

  // --- Restore from shared settings ---
  useEffect(() => {
    if (!isOpen) {
      isInitialized.current = false;
      lastRecommendedVideoKey.current = null;
      lastManualFontSizeVideoKey.current = null;
      return;
    }

    isInitialized.current = false;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }

      try {
        const subtitleStyle = persistedPreferences.subtitleStyle;
        const recommendedFontSize = computeDefaultSubtitleFontSize({
          width: outputSizeRef.current.w,
          height: outputSizeRef.current.h,
        });

        setCustomPresets(subtitleStyle.customPresets);
        lastRecommendedVideoKey.current = null;
        lastManualFontSizeVideoKey.current = null;
        setStyle({ ...styleValues(subtitleStyle), fontSize: recommendedFontSize });
        setSubPos(subtitleStyle.subPos);
      } catch (e) {
        console.error("Failed to restore subtitle styles", e);
      }

      isInitialized.current = true;
      setPresetNameInput(null);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, persistedPreferences, setCustomPresets, setPresetNameInput]);

  useEffect(() => {
    if (!isOpen) {
      lastRecommendedVideoKey.current = null;
      lastManualFontSizeVideoKey.current = null;
      return;
    }

    if (outputSize.w <= 0 && outputSize.h <= 0) {
      return;
    }

    const currentVideoKey = resolveVideoKey(videoPath);
    const shouldRecommend =
      lastRecommendedVideoKey.current !== currentVideoKey ||
      lastRecommendedVideoKey.current === null;

    if (!shouldRecommend) {
      return;
    }

    if (lastManualFontSizeVideoKey.current === currentVideoKey) {
      lastRecommendedVideoKey.current = currentVideoKey;
      return;
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      const fontSize = computeDefaultSubtitleFontSize({ width: outputSize.w, height: outputSize.h });
      setStyle(previous => ({ ...previous, fontSize }));
      lastRecommendedVideoKey.current = currentVideoKey;
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, outputSize.h, outputSize.w, videoPath]);

  // --- Save position ---
  useEffect(() => {
    if (!isInitialized.current) return;
    updateStoredSynthesisExecutionPreferences({
      subtitleStyle: { subPos },
    });
  }, [subPos]);

  // --- Save style settings ---
  useEffect(() => {
    if (!isInitialized.current) return;
    updateStoredSynthesisExecutionPreferences({
      subtitleStyle: subtitleStyleValues,
    });
  }, [subtitleStyleValues]);

  return {
    ...subtitleStyleValues,
    isFontAvailable: fontAvailable,
    setFontSize,
    setFontColor: value => patchStyle({ fontColor: value }),
    setFontName: value => patchStyle({ fontName: value }),
    setIsBold: value => patchStyle({ isBold: value }),
    setIsItalic: value => patchStyle({ isItalic: value }),
    setOutlineSize: value => patchStyle({ outlineSize: value }),
    setShadowSize: value => patchStyle({ shadowSize: value }),
    setOutlineColor: value => patchStyle({ outlineColor: value }),
    setBgEnabled: value => patchStyle({ bgEnabled: value }),
    setBgColor: value => patchStyle({ bgColor: value }),
    setBgOpacity: value => patchStyle({ bgOpacity: value }),
    setBgPadding: value => patchStyle({ bgPadding: value }),
    setAlignment: value => patchStyle({ alignment: value }),
    setMultilineAlign: value => patchStyle({ multilineAlign: value }),
    ...presets,
    setPresetNameInput,
    applyPreset: (preset) => {
      lastManualFontSizeVideoKey.current = resolveVideoKey(videoPath);
      patchStyle(presetStyle(preset));
    },
    subPos,
    setSubPos,
    resetSubPos: () => setSubPos({ ...DEFAULT_SUBTITLE_POSITION }),
    currentSubtitle,
    fontAvailabilityMessage,
    isInitialized,
  };
}
