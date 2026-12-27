import { sameSubtitleSource } from "../utils/subtitleSource";
import { mediaPathKey, sameMediaPath } from "../services/ui/mediaReference";
import { create } from "zustand";
import { getTranslationTargetLanguageFromPath, isTranslationTargetLanguage } from "../services/domain";
import type { SubtitleSegment } from "../types/task";
import type {
  GlossaryTerm,
  TranslationTargetLanguage,
} from "../services/domain";
import {
  normalizeMediaReference,
  type MediaReference,
} from "../services/ui/mediaReference";
import {
  persistStoredTranslationPreferences,
  restoreStoredTranslationPreferences,
  type TranslationExecutionMode,
  type TranslationPreferenceMode,
} from "../services/persistence/translationPreferences";
import {
  subscribeUiStateSettingsInitialized,
} from "../services/persistence/uiStateSettings";
import {
  ensureWorkspaceKeySaved,
  readWorkspaceStateValue,
  subscribeWorkspaceStateInitialized,
  writeWorkspaceStateValue,
} from "../services/persistence/workspaceState";

export type TranslatorMode = TranslationPreferenceMode;
export type TranslatorExecutionMode = TranslationExecutionMode;
export type TranslatorResultMode = TranslatorExecutionMode | null;
export type TranslatorSubmissionPhase = "idle" | "submitting";

export interface TranslatorTaskResult {
  key: string;
  taskId: string;
  segments: SubtitleSegment[];
  sourceSubtitleRef: MediaReference | null;
  targetSubtitleRef: MediaReference | null;
  mode: TranslatorExecutionMode;
  language?: TranslationTargetLanguage | null;
}

export interface TranslatorState {
  // Data
  sourceSegments: SubtitleSegment[];
  targetSegments: SubtitleSegment[];
  originalTarget?: SubtitleSegment[];
  glossary: GlossaryTerm[];
  sourceFileRef: MediaReference | null;
  targetSubtitleRef: MediaReference | null;

  // UI State
  targetLang: TranslationTargetLanguage;
  mode: TranslatorMode;
  activeMode: TranslatorExecutionMode | null;
  resultMode: TranslatorResultMode;
  resultLanguage: TranslationTargetLanguage | null;
  taskId: string | null;
  submissionPhase: TranslatorSubmissionPhase;
  localError: string | null;
  appliedTaskResult: string | null;

  // Actions
  setSourceSegments: (segments: SubtitleSegment[]) => void;
  setTargetSegments: (segments: SubtitleSegment[], identity?: {
    mode: TranslatorResultMode; language: TranslationTargetLanguage | null;
  }) => void;
  updateTargetSegment: (index: number, text: string) => void;
  setGlossary: (terms: GlossaryTerm[]) => void;
  setSourceFileRef: (reference: MediaReference | null) => void;
  setTargetSubtitleRef: (reference: MediaReference | null) => void;
  setTargetLang: (lang: TranslationTargetLanguage) => void;
  setMode: (mode: TranslatorMode) => void;
  setActiveMode: (mode: TranslatorExecutionMode | null) => void;
  setResultMode: (mode: TranslatorResultMode) => void;
  setTaskId: (id: string | null) => void;
  setSubmissionPhase: (phase: TranslatorSubmissionPhase) => void;
  setLocalError: (error: string | null) => void;
  applyTaskResult: (result: TranslatorTaskResult) => void;
  resetTask: () => void;
}

const TRANSLATOR_STORE_KEY = "translator-storage";

type TranslatorSnapshot = Pick<
  TranslatorState,
  | "sourceSegments"
  | "targetSegments"
  | "originalTarget"
  | "sourceFileRef"
  | "targetSubtitleRef"
  | "resultMode"
  | "resultLanguage"
  | "appliedTaskResult"
>;

function normalizeTranslatorSnapshot(
  payload: Partial<TranslatorSnapshot> | null | undefined,
): TranslatorSnapshot {
  const sourceFileRef = normalizeMediaReference(payload?.sourceFileRef);
  const candidateTargetSubtitleRef = normalizeMediaReference(payload?.targetSubtitleRef);
  const targetSubtitleRef =
    sameMediaPath(sourceFileRef?.path, candidateTargetSubtitleRef?.path)
      ? null
      : candidateTargetSubtitleRef;

  return {
    sourceSegments: Array.isArray(payload?.sourceSegments)
      ? payload.sourceSegments
      : [],
    originalTarget: Array.isArray(payload?.originalTarget) ? payload.originalTarget : undefined,
    targetSegments: Array.isArray(payload?.targetSegments)
      ? payload.targetSegments
      : [],
    sourceFileRef,
    appliedTaskResult: typeof payload?.appliedTaskResult === "string" ? payload.appliedTaskResult : null,
    targetSubtitleRef,
    resultLanguage: isTranslationTargetLanguage(payload?.resultLanguage)
      ? payload.resultLanguage : getTranslationTargetLanguageFromPath(targetSubtitleRef?.path),
    resultMode:
      payload?.resultMode === "standard" ||
      payload?.resultMode === "intelligent" ||
      payload?.resultMode === "proofread"
        ? payload.resultMode
        : null,
  };
}

function readTranslatorSnapshot() {
  return normalizeTranslatorSnapshot(
    readWorkspaceStateValue<Partial<TranslatorSnapshot>>(TRANSLATOR_STORE_KEY),
  );
}

let isHydratingTranslatorSnapshot = false;

function persistTranslatorSnapshot(state: TranslatorState) {
  if (isHydratingTranslatorSnapshot) {
    return;
  }

  if (
    state.sourceSegments === lastPersistedTranslatorState.sourceSegments &&
    state.originalTarget === lastPersistedTranslatorState.originalTarget &&
    state.targetSegments === lastPersistedTranslatorState.targetSegments &&
    state.sourceFileRef === lastPersistedTranslatorState.sourceFileRef &&
    state.targetSubtitleRef === lastPersistedTranslatorState.targetSubtitleRef &&
    state.resultMode === lastPersistedTranslatorState.resultMode &&
    state.resultLanguage === lastPersistedTranslatorState.resultLanguage &&
    state.appliedTaskResult === lastPersistedTranslatorState.appliedTaskResult
  ) {
    return;
  }
  const snapshot = {
    sourceSegments: state.sourceSegments,
    targetSegments: state.targetSegments,
    originalTarget: state.originalTarget,
    sourceFileRef: state.sourceFileRef,
    targetSubtitleRef: state.targetSubtitleRef,
    resultMode: state.resultMode,
    resultLanguage: state.resultLanguage,
    appliedTaskResult: state.appliedTaskResult,
  } satisfies TranslatorSnapshot;
  lastPersistedTranslatorState = snapshot;
  writeWorkspaceStateValue(TRANSLATOR_STORE_KEY, snapshot);
}

const draftKey = "translator-drafts";
type Drafts = Record<string, TranslatorSnapshot[]>;

// Keep distinct revisions of a source apart, even if a file is replaced in place.
export async function preserveTranslatorDraft() {
  const state = useTranslatorStore.getState();
  if (!state.sourceFileRef || !state.sourceSegments.length) return;
  const drafts = readWorkspaceStateValue<Drafts>(draftKey) ?? {};
  const key = mediaPathKey(state.sourceFileRef.path);
  const versions = drafts[key] ?? [];
  const kept = versions.filter(draft => !sameSubtitleSource(draft.sourceSegments, state.sourceSegments));
  if (!state.originalTarget && kept.length === versions.length) return;
  if (state.originalTarget) kept.push(normalizeTranslatorSnapshot(state));
  const next = { ...drafts };
  if (kept.length) next[key] = kept;
  else delete next[key];
  writeWorkspaceStateValue(draftKey, next);
  await ensureWorkspaceKeySaved(draftKey);
}

export function openTranslatorDocument(sourceFileRef: MediaReference, sourceSegments: SubtitleSegment[]) {
  const versions = readWorkspaceStateValue<Drafts>(draftKey)?.[mediaPathKey(sourceFileRef.path)] ?? [];
  const draft = versions.find(item => sameSubtitleSource(item.sourceSegments, sourceSegments));
  useTranslatorStore.setState({
    ...normalizeTranslatorSnapshot(draft),
    sourceFileRef, sourceSegments,
    targetSegments: draft?.targetSegments ?? sourceSegments.map(segment => ({ ...segment, text: "" })),
    taskId: null, submissionPhase: "idle", activeMode: null, localError: null,
  });
  return Boolean(draft);
}

const initialTranslationPreferences = restoreStoredTranslationPreferences();
const initialTranslatorSnapshot = readTranslatorSnapshot();
let lastPersistedTranslatorState = initialTranslatorSnapshot;

export const useTranslatorStore = create<TranslatorState>()((set) => ({
      // Initial State
      sourceSegments: initialTranslatorSnapshot.sourceSegments,
      originalTarget: initialTranslatorSnapshot.originalTarget,
      targetSegments: initialTranslatorSnapshot.targetSegments,
      glossary: [],
      sourceFileRef: initialTranslatorSnapshot.sourceFileRef,
      targetSubtitleRef: initialTranslatorSnapshot.targetSubtitleRef,
      targetLang: initialTranslationPreferences.targetLanguage,
      mode: initialTranslationPreferences.mode,
      activeMode: null,
      resultMode: initialTranslatorSnapshot.resultMode,
      resultLanguage: initialTranslatorSnapshot.resultLanguage,
      taskId: null,
      submissionPhase: "idle",
      localError: null,
      appliedTaskResult: initialTranslatorSnapshot.appliedTaskResult,

      // The result and its identity become visible in one notification/persistence snapshot.
      applyTaskResult: (result) => set((state) => {
        if (state.appliedTaskResult === result.key) return state;
        const sourceFileRef = result.sourceSubtitleRef ?? state.sourceFileRef;
        return {
          targetSegments: result.segments, originalTarget: undefined,
          sourceFileRef,
          targetSubtitleRef: sameMediaPath(sourceFileRef?.path, result.targetSubtitleRef?.path)
            ? null : result.targetSubtitleRef,
          resultMode: result.mode,
          resultLanguage: result.mode === "proofread" ? null
            : result.language ?? getTranslationTargetLanguageFromPath(result.targetSubtitleRef?.path),
          taskId: result.taskId,
          activeMode: null,
          localError: null,
          appliedTaskResult: result.key,
        };
      }),
      // Actions
      setSourceSegments: (segments) => set({ sourceSegments: segments }),
      setTargetSegments: (segments, identity) => set({ targetSegments: segments, originalTarget: undefined,
        ...(identity ? { resultMode: identity.mode, resultLanguage: identity.language } : {}),
      }),

      updateTargetSegment: (index, text) =>
        set((state) => {
          const newSegments = [...state.targetSegments];
          if (newSegments[index]) {
            newSegments[index] = { ...newSegments[index], text };
          }
          return { targetSegments: newSegments, taskId: null, activeMode: null,
            originalTarget: state.originalTarget ?? state.targetSegments,
            ...(state.resultMode === null ? { resultMode: state.mode, resultLanguage: state.targetLang } : {}),
          };
        }),

      setGlossary: (terms) => set({ glossary: terms }),
      setSourceFileRef: (sourceFileRef) =>
        set((state) => ({
          sourceFileRef,
          targetSubtitleRef:
            sameMediaPath(sourceFileRef?.path, state.targetSubtitleRef?.path)
              ? null
              : state.targetSubtitleRef,
        })),
      setTargetSubtitleRef: (targetSubtitleRef) =>
        set((state) => ({
          originalTarget: undefined,
          targetSubtitleRef:
            sameMediaPath(state.sourceFileRef?.path, targetSubtitleRef?.path)
              ? null
              : targetSubtitleRef,
        })),
      setTargetLang: (lang) => {
        persistStoredTranslationPreferences({
          ...restoreStoredTranslationPreferences(),
          targetLanguage: lang,
        });
        set({ targetLang: lang });
      },
      setMode: (mode) => {
        persistStoredTranslationPreferences({
          ...restoreStoredTranslationPreferences(),
          mode,
        });
        set({ mode });
      },
      setActiveMode: (activeMode) => set({ activeMode }),
      setResultMode: (resultMode) => set({ resultMode }),
      setTaskId: (id) => set({ taskId: id }),
      setSubmissionPhase: (submissionPhase) => set({ submissionPhase }),
      setLocalError: (localError) => set({ localError }),

      resetTask: () =>
        set({
          taskId: null,
          submissionPhase: "idle",
          localError: null,
          activeMode: null,
          resultMode: null,
          resultLanguage: null,
          targetSubtitleRef: null, originalTarget: undefined,
          appliedTaskResult: null,
        }),
}));

useTranslatorStore.subscribe(persistTranslatorSnapshot);

subscribeWorkspaceStateInitialized(() => {
  const snapshot = readTranslatorSnapshot();

  isHydratingTranslatorSnapshot = true;
  useTranslatorStore.setState({
    sourceSegments: snapshot.sourceSegments,
    targetSegments: snapshot.targetSegments,
    originalTarget: snapshot.originalTarget,
    sourceFileRef: snapshot.sourceFileRef,
    targetSubtitleRef: snapshot.targetSubtitleRef,
    resultMode: snapshot.resultMode,
    resultLanguage: snapshot.resultLanguage,
    appliedTaskResult: snapshot.appliedTaskResult,
  });
  lastPersistedTranslatorState = snapshot;
  isHydratingTranslatorSnapshot = false;
});

subscribeUiStateSettingsInitialized(() => {
  const preferences = restoreStoredTranslationPreferences();
  useTranslatorStore.setState({
    targetLang: preferences.targetLanguage,
    mode: preferences.mode,
  });
});
