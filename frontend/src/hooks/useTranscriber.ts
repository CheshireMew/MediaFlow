import { useEffect, useState } from "react";
import { getDesktopApi } from "../services/desktop";
import { useTaskStatus } from "../context/taskContext";
import { useTasks } from "../context/taskStoreContext";
import type { TranscribeResult } from "../types/transcriber";
import type { ElectronFile } from "../types/electron";
import {
  selectTaskById,
} from "./tasks/taskSelectors";
import {
  restoreStoredTranscriberFile,
  restoreStoredTranscriberResult,
  useTranscriberPersistence,
} from "./transcriber/useTranscriberPersistence";
import {
  persistStoredAsrExecutionPreferences,
  restoreStoredAsrExecutionPreferences,
  type AsrExecutionPreferences,
} from "../services/persistence/asrExecutionPreferences";
import { subscribeUiStateSettingsInitialized } from "../services/persistence/uiStateSettings";
import { useTranscriberNavigation } from "./transcriber/useTranscriberNavigation";
import { useTranscriberCommands } from "./transcriber/useTranscriberCommands";
import { useTranscriberTaskSync } from "./transcriber/useTranscriberTaskSync";
import { useTranscriberFileActions } from "./transcriber/useTranscriberFileActions";
import {
  matchesRecordedMedia,
  mediaReferenceFromElectronFile,
  normalizeMediaReference,
} from "../services/ui/mediaReference";
import { normalizeTranscribeResult } from "../services/tasks/resultMediaReferences";
import { useExecutionModeState } from "./execution/useExecutionModeState";
import { prewarmFasterWhisperCliFromStoredPreferences } from "../services/asrCliPrewarm";

export function useTranscriber() {
  const tasks = useTasks();
  const { tasksSettled } = useTaskStatus();
  const { executionMode, setExecutionMode } = useExecutionModeState("transcriber");

  // Settings
  const [model, setModelState] = useState(
    () => restoreStoredAsrExecutionPreferences().model,
  );
  const [device, setDeviceState] = useState(
    () => restoreStoredAsrExecutionPreferences().device,
  );
  const [engine, setEngineState] = useState<"builtin" | "cli">(
    () => restoreStoredAsrExecutionPreferences().engine,
  );

  const [isUploading, setIsUploading] = useState(false);
  const [isSmartSplitting, setIsSmartSplitting] = useState(false);
  const [currentTranscriptionTaskId, setCurrentTranscriptionTaskId] = useState<string | null>(null);

  // Persistence
  const [result, setResult] = useState<TranscribeResult | null>(
    restoreStoredTranscriberResult,
  );
  const [file, setFile] = useState<ElectronFile | null>(
    restoreStoredTranscriberFile,
  );

  const inspectSnapshot = file?.__mediaflow_source === "transcriber_snapshot"
    ? getDesktopApi()?.inspectMedia : undefined;
  useEffect(() => {
    if (!inspectSnapshot || !file) return;
    const stored = mediaReferenceFromElectronFile(file);
    if (!stored) return;
    let stale = false;
    void inspectSnapshot(stored.path).then(current => {
      if (stale) return;
      if (!matchesRecordedMedia(current && { ...stored, ...current }, stored)) {
        setResult(null);
        setCurrentTranscriptionTaskId(null);
      }
      setFile(current ? { ...file, ...current, __mediaflow_source: "file-selection" } : null);
    }).catch(() => { if (!stale) { setResult(null); setFile(null); } });
    return () => { stale = true; };
  }, [file, inspectSnapshot]);

  useTranscriberPersistence({
    result,
    file,
  });

  useEffect(() => {
    return subscribeUiStateSettingsInitialized(() => {
      const preferences = restoreStoredAsrExecutionPreferences();
      setEngineState(preferences.engine);
      setModelState(preferences.model);
      setDeviceState(preferences.device);
    });
  }, []);

  const persistAsrPreferenceUpdate = (updates: Partial<AsrExecutionPreferences>) => {
    persistStoredAsrExecutionPreferences({
      ...restoreStoredAsrExecutionPreferences(),
      ...updates,
    });
  };

  const setEngine = (value: "builtin" | "cli") => {
    setEngineState(value);
    persistAsrPreferenceUpdate({ engine: value });
  };

  const setModel = (value: string) => {
    setModelState(value);
    persistAsrPreferenceUpdate({ model: value });
  };

  const setDevice = (value: string) => {
    setDeviceState(value);
    persistAsrPreferenceUpdate({ device: value });
  };

  useEffect(() => {
    if (engine !== "cli") {
      return;
    }
    const timeoutId = window.setTimeout(() => {
      prewarmFasterWhisperCliFromStoredPreferences();
    }, 300);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [device, engine, model]);

  useTranscriberNavigation({ setFile, setResult, setCurrentTranscriptionTaskId });
  useTranscriberTaskSync({
    tasks,
    tasksSettled,
    currentTranscriptionTaskId,
    fileRef: isUploading || inspectSnapshot ? null : normalizeMediaReference(file),
    currentResult: result,
    setCurrentTranscriptionTaskId,
    setResult,
    setExecutionMode,
  });
  const fileActions = useTranscriberFileActions({
    file,
    setFile,
    setResult,
    setCurrentTranscriptionTaskId,
  });
  const {
    setFile: setResolvedFile,
    onFileDrop,
    onFileSelect,
  } = fileActions;
  const commands = useTranscriberCommands({
    file,
    engine,
    model,
    device,
    result,
    setResult: (nextResult) => setResult(normalizeTranscribeResult(nextResult, file)),
    setFile: setResolvedFile,
    setCurrentTranscriptionTaskId,
    setExecutionMode,
    setIsUploading,
    setIsSmartSplitting,
  });

  return {
    state: {
      file,
      engine,
      model,
      device,
      isUploading,
      isSmartSplitting,
      executionMode,
      currentTranscriptionTaskId,
      result,
      currentTranscriptionTask: selectTaskById(tasks, currentTranscriptionTaskId),
    },
    actions: {
      setFile: setResolvedFile,
      setEngine,
      setModel,
      setDevice,
      startTranscription: commands.startTranscription,
      smartSplitSegments: commands.smartSplitSegments,
      sendToTranslator: commands.sendToTranslator,
      sendToEditor: commands.sendToEditor,
      onFileDrop,
      onFileSelect,
    },
  };
}
