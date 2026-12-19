import {
  useTranslatorStore,
  type TranslatorMode,
  type TranslatorState,
} from "../stores/translatorStore";
import { useTranslationTask } from "./useTranslationTask";
import { useGlossary } from "./useGlossary";
import { useFileIO } from "./useFileIO";
import type { GlossaryTerm } from "../services/domain";
import type { MediaReference } from "../services/ui/mediaReference";
import type { NullableExecutionMode } from "../services/domain";
import { useShallow } from "zustand/react/shallow";
import { useCallback } from "react";

// --- Types ---
export type { TranslatorMode };

type UseTranslatorReturn = Pick<
  TranslatorState,
  | "sourceSegments"
  | "targetSegments"
  | "sourceFileRef"
  | "targetSubtitleRef"
  | "targetLang"
  | "mode"
  | "activeMode"
  | "resultMode"
  | "resultLanguage"
  | "setSourceSegments"
  | "updateTargetSegment"
  | "setTargetLang"
  | "setMode"
> & {
  taskId: string | null;
  taskStatus: string;
  progress: number;
  taskError: string | null;
  executionMode: NullableExecutionMode;
  glossary: GlossaryTerm[];
  glossaryLoading: boolean;
  glossaryLoadFailed: boolean;
  isTranslating: boolean;
  isResultReadOnly: boolean;
  handleFileUpload: (input: MediaReference) => Promise<void>;
  refreshGlossary: () => Promise<void>;
  startTranslation: () => Promise<void>;
  proofreadSubtitle: () => Promise<void>;
  exportSRT: () => Promise<void>;
  handleOpenInEditor: () => Promise<void>;
};

export const useTranslator = (): UseTranslatorReturn => {
  // 1. Core State (Direct Store Access for simple updates)
  const {
    sourceSegments,
    targetSegments,
    sourceFileRef,
    activeMode,
    resultMode,
    resultLanguage,
    targetSubtitleRef,
    setSourceSegments,
  } = useTranslatorStore(useShallow((state) => ({
    sourceSegments: state.sourceSegments,
    targetSegments: state.targetSegments,
    sourceFileRef: state.sourceFileRef,
    activeMode: state.activeMode,
    resultMode: state.resultMode,
    resultLanguage: state.resultLanguage,
    targetSubtitleRef: state.targetSubtitleRef,
    setSourceSegments: state.setSourceSegments,
  })));

  const updateTargetSegment = useCallback((index: number, text: string) => {
    const current = useTranslatorStore.getState();
    if (current.sourceSegments !== sourceSegments || current.targetSegments[index] !== targetSegments[index]) return;
    current.updateTargetSegment(index, text);
  }, [sourceSegments, targetSegments]);

  // 2. Sub-hooks
  const task = useTranslationTask();
  const glo = useGlossary();
  const io = useFileIO();

  // 3. Aggregation
  return {
    // Data
    sourceSegments,
    targetSegments,
    glossary: glo.glossary,
    glossaryLoading: glo.loading,
    glossaryLoadFailed: glo.loadFailed,
    sourceFileRef: io.sourceFileRef ?? sourceFileRef,
    targetSubtitleRef,

    // UI State
    targetLang: task.targetLang,
    mode: task.mode,
    activeMode,
    resultMode,
    resultLanguage,
    taskId: task.taskId,
    taskStatus: task.taskStatus,
    progress: task.progress,
    taskError: task.taskError,
    executionMode: task.executionMode,
    isTranslating: task.isTranslating,
    isResultReadOnly: task.isResultReadOnly,

    // Actions
    setSourceSegments,
    updateTargetSegment,
    setTargetLang: task.setTargetLang,
    setMode: task.setMode,
    handleFileUpload: io.handleFileUpload,
    refreshGlossary: glo.refreshGlossary,
    startTranslation: task.startTranslation,
    proofreadSubtitle: task.proofreadSubtitle,
    exportSRT: io.exportSRT,
    handleOpenInEditor: io.handleOpenInEditor,
  };
};
