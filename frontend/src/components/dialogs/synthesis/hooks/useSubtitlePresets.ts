import { useState } from "react";
import { DEFAULT_PRESETS, type SubtitlePreset, type SubtitleStyleValues } from "../../../../services/domain";
import { updateStoredSynthesisExecutionPreferences } from "../../../../services/persistence/synthesisExecutionPreferences";

export function useSubtitlePresets(subtitleStyleValues: SubtitleStyleValues) {
  const [customPresets, setCustomPresets] = useState<SubtitlePreset[]>([]);
  const [presetNameInput, setPresetNameInput] = useState<string | null>(null);

  function savePresets(updated: SubtitlePreset[]) {
    setCustomPresets(updated);
    updateStoredSynthesisExecutionPreferences({ subtitleStyle: { customPresets: updated } });
  }

  const confirmSavePreset = () => {
    if (!presetNameInput) return;
    const trimmed = presetNameInput.trim();
    if (!trimmed) return;
    const allLabels = [...DEFAULT_PRESETS, ...customPresets].map(
      (p) => p.label,
    );
    if (allLabels.includes(trimmed)) return;
    const newPreset: SubtitlePreset = {
      label: trimmed,
      fontName: subtitleStyleValues.fontName,
      fontSize: subtitleStyleValues.fontSize,
      fontColor: subtitleStyleValues.fontColor,
      bold: subtitleStyleValues.isBold,
      italic: subtitleStyleValues.isItalic,
      outline: subtitleStyleValues.outlineSize,
      shadow: subtitleStyleValues.shadowSize,
      outlineColor: subtitleStyleValues.outlineColor,
      bgEnabled: subtitleStyleValues.bgEnabled,
      bgColor: subtitleStyleValues.bgColor,
      bgOpacity: subtitleStyleValues.bgOpacity,
      bgPadding: subtitleStyleValues.bgPadding,
    };
    savePresets([...customPresets, newPreset]);
    setPresetNameInput(null);
  };

  return {
    customPresets,
    setCustomPresets,
    presetNameInput,
    setPresetNameInput,
    confirmSavePreset,
    deletePreset: (label: string) => savePresets(customPresets.filter(preset => preset.label !== label)),
  };
}

export function presetStyle(preset: SubtitlePreset): Partial<SubtitleStyleValues> {
  return {
    fontName: preset.fontName,
    fontSize: preset.fontSize,
    fontColor: preset.fontColor,
    isBold: preset.bold,
    isItalic: preset.italic,
    outlineSize: preset.outline,
    shadowSize: preset.shadow,
    outlineColor: preset.outlineColor,
    bgEnabled: preset.bgEnabled,
    bgColor: preset.bgColor,
    bgOpacity: preset.bgOpacity,
    bgPadding: preset.bgPadding ?? 5,
  };
}
