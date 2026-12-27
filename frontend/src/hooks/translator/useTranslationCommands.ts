import { useConfirmation } from "../../components/ui/confirmationContext";
import { handleExecutionSetupError } from "../../services/ui/executionSetupError";
import type { SubtitleSegment } from "../../types/task";
import { commitDocumentDrafts } from "../../services/persistence/documentDrafts";
import { useTranslatorStore } from "../../stores/translatorStore";
import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import { useOperationScope } from "../useOperationScope";
import type {
  TranslatorExecutionMode,
  TranslatorMode,
} from "../../stores/translatorStore";
import { useTaskActions } from "../../context/taskContext";
import {
  applyExecutionOutcome,
  enqueueExecutionTask,
  type NullableExecutionMode,
  type TranslationTargetLanguage,
} from "../../services/domain";
import { executionService } from "../../services/domain/executionService";
import type { MediaReference } from "../../services/ui/mediaReference";
import { toast } from "../../utils/toast";

type UseTranslationCommandsParams = {
  sourceSegments: SubtitleSegment[];
  sourceFileRef: MediaReference | null;
  targetLang: TranslationTargetLanguage;
  mode: TranslatorMode;
  setSubmissionPhase: (phase: "idle" | "submitting") => void;
  setLocalError: (error: string | null) => void;
  setExecutionMode: (mode: NullableExecutionMode) => void;
  setTaskId: (id: string | null) => void;
  setSourceFileRef: (reference: MediaReference | null) => void;
  setActiveMode: (mode: TranslatorExecutionMode | null) => void;
  activeTaskModeRef: React.MutableRefObject<TranslatorExecutionMode>;
  previousTranslateModeRef: React.MutableRefObject<TranslatorMode>;
};

export function useTranslationCommands({
  sourceSegments,
  sourceFileRef,
  targetLang,
  mode,
  setSubmissionPhase,
  setLocalError,
  setExecutionMode,
  setTaskId,
  setActiveMode,
  activeTaskModeRef,
  previousTranslateModeRef,
}: UseTranslationCommandsParams) {
  const { t } = useTranslation("translator");
  const { addTask } = useTaskActions();
  const confirmAction = useConfirmation();
  const contextRef = sourceFileRef;
  const sourceVersion = useMemo(() => ({ sourceSegments, path: sourceFileRef?.path }), [sourceSegments, sourceFileRef?.path]);
  const beginSubmission = useOperationScope(sourceVersion, () => setSubmissionPhase("idle"));

  const submit = async (effectiveMode: TranslatorExecutionMode) => {
    if (sourceSegments.length === 0) return;
    commitDocumentDrafts();
    const current = useTranslatorStore.getState();
    const operation = beginSubmission();
    if (current.originalTarget) {
      const accepted = await confirmAction({ message: t("feedback.replaceDraft"), tone: "danger" });
      if (!accepted || !operation.isCurrent() || useTranslatorStore.getState().targetSegments !== current.targetSegments) {
        operation.finish();
        return;
      }
    }
    if (effectiveMode === "proofread") previousTranslateModeRef.current = mode;
    setSubmissionPhase("submitting");
    setLocalError(null);
    setExecutionMode(null);

    try {
      activeTaskModeRef.current = effectiveMode;
      setActiveMode(effectiveMode);
      const executionResult = await executionService.translate({
        segments: sourceSegments,
        target_language: targetLang,
        mode: effectiveMode,
        context_ref: contextRef,
      });
      const submission = enqueueExecutionTask({
        addTask,
        outcome: executionResult,
        descriptor: {
          type: "pipeline",
          name: t(effectiveMode === "proofread" ? "task.proofreadName" : "task.translateName",
            { name: contextRef?.name ?? t("task.subtitleFallback") }),
        },
      });
      // The backend task remains in the global monitor even if its document
      // was replaced while the submission was awaiting a response.
      if (!operation.isCurrent()) return;
      applyExecutionOutcome({ outcome: executionResult, setExecutionMode });
      if (useTranslatorStore.getState().targetSegments !== current.targetSegments) return;
      setTaskId(submission.task_id);
      setLocalError(null);
    } catch (e) {
      if (!operation.isCurrent()) return;
      console.error(e);
      if (handleExecutionSetupError(e)) {
        activeTaskModeRef.current = effectiveMode === "proofread" ? previousTranslateModeRef.current : effectiveMode;
        setActiveMode(null);
        setExecutionMode(null);
        setTaskId(null);
        setLocalError(null);
        return;
      }
      setExecutionMode(null);
      setActiveMode(null);
      const detail = e instanceof Error ? e.message : t("feedback.unknownError");
      setLocalError(detail);
      toast.error(t(effectiveMode === "proofread" ? "feedback.startProofreadFailed" : "feedback.startTranslationFailed", { detail }));
    } finally {
      if (operation.ownsLatest()) setSubmissionPhase("idle");
      operation.finish();
    }
  };

  return {
    startTranslation: () => submit(mode),
    proofreadSubtitle: () => submit("proofread"),
  };
}
