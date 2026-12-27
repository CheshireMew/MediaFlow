import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useEditorStore } from "../../stores/editorStore";
import type { MediaReference } from "../../services/ui/mediaReference";
import {
  consumePendingMediaNavigation,
  clearPendingMediaNavigation,
  readPendingMediaNavigation,
} from "../../services/ui/pendingMediaNavigation";
import {
  NavigationService,
  type NavigationPayload,
  resolveNavigationMediaPayload,
} from "../../services/ui/navigation";
import { verifyMediaSource } from "../../services/ui/mediaIdentity";
import { loadEditorSubtitle } from "./editorFileHelpers";
import { resolveEditorPreviewMediaUrl } from "./editorPreviewSource";
import { useEditorFileLoader } from "./useEditorFileLoader";
import { useEditorSubtitleActions } from "./useEditorSubtitleActions";
import { useEditorDocumentWriters } from "./useEditorDocumentWriters";
import { toast } from "../../utils/toast";
import { beginEditorDocumentLoad, cancelEditorDocumentLoad, useEditorPreviewPreparation } from "./editorDocumentLoad";
import { isApiError } from "../../api/errors";

export { isSupportedEditorSubtitlePath } from "./editorFileHelpers";

export function useEditorIO() {
  const { t } = useTranslation("editor");
  const mediaUrl = useEditorStore((state) => state.document.previewUrl);
  const currentFilePath = useEditorStore((state) => state.document.video?.path ?? null);
  const currentSubtitlePath = useEditorStore(
    (state) => state.document.subtitle?.path ?? null,
  );
  const currentSubtitlePathRef = useRef(currentSubtitlePath);
  const recoveryComplete = useRef(false);
  const previewPreparation = useEditorPreviewPreparation();
  const {
    replaceEditorDocument,
    setDocumentPreviewUrl,
  } = useEditorDocumentWriters();
  const {
    handleOpenFile,
    handleOpenSubtitle,
    loadMediaAndResources,
    loadSubtitleFromPath,
    findRelatedSubtitle,
    confirmDocumentSwitch,
  } =
    useEditorFileLoader();
  const { saveSubtitleFile } = useEditorSubtitleActions();

  useEffect(() => {
    currentSubtitlePathRef.current = currentSubtitlePath;
  }, [currentSubtitlePath]);

  useEffect(() => {
    const applyEditorPayload = async (payload?: NavigationPayload | null) => {
      const { videoRef, subtitleRef } = resolveNavigationMediaPayload(payload);
      const videoPath = videoRef?.path ?? null;
      const subtitlePath = subtitleRef?.path ?? null;

      if (!videoRef || !videoPath) {
        return subtitleRef ? loadSubtitleFromPath(subtitleRef, { preserveCurrentMedia: false }) : false;
      }

      const isCurrent = beginEditorDocumentLoad();
      try {
        const shouldPreserveSelection = Boolean(
          subtitlePath && subtitlePath === currentSubtitlePathRef.current,
        );

        const resolvedVideoRef = await verifyMediaSource(videoRef);
        if (!isCurrent()) return false;
        if (!(await confirmDocumentSwitch()) || !isCurrent()) {
          return false;
        }

        let loadedSubtitle: {
          regions: Awaited<ReturnType<typeof loadEditorSubtitle>>["regions"];
          subtitleVersion: string | null;
          subtitle: MediaReference;
        } | null = null;

        if (subtitleRef && subtitlePath) {
          try {
            const parsed = await loadEditorSubtitle(subtitlePath);
            if (parsed.regions.length > 0) {
              loadedSubtitle = {
                ...parsed,
                subtitle: subtitleRef,
              };
            } else {
              toast.error(t("document.invalidSubtitle"));
              return false;
            }
          } catch (e) {
            console.error("[EditorIO] Failed to load pending subtitle", e);
            toast.error(t("document.loadSubtitleError"));
            return false;
          }
        } else if (!payload?.task_id) {
          loadedSubtitle = await findRelatedSubtitle(videoPath);
        }
        const previewUrl = await resolveEditorPreviewMediaUrl(resolvedVideoRef, {
          signal: isCurrent.signal,
          onProgress: isCurrent.preparePreview(resolvedVideoRef),
        });
        if (!isCurrent()) return false;
        replaceEditorDocument(
          {
            video: resolvedVideoRef,
            subtitle: loadedSubtitle?.subtitle ?? null,
            subtitleVersion: loadedSubtitle?.subtitleVersion ?? null,
            previewUrl,
            regions: payload?.subtitle_segments ?? loadedSubtitle?.regions ?? [],
            unsaved: Boolean(payload?.subtitle_segments),
          },
          { preserveSelection: shouldPreserveSelection },
        );
        return true;
      } catch (e) {
        if (isCurrent.signal.aborted || (isApiError(e) && e.kind === "aborted")) return false;
        console.error("Failed to apply navigation payload for editor", e);
        toast.error(t("document.previewLoadError"));
        return false;
      } finally {
        isCurrent.finish();
      }
    };

    const restoreSession = async () => {
      const pendingFile = readPendingMediaNavigation();
      if (pendingFile) {
        const isValidTarget =
          !pendingFile.target || pendingFile.target === "editor";
        if (isValidTarget) {
          await applyEditorPayload(pendingFile);
          clearPendingMediaNavigation();
          return;
        }
      }

      const document = useEditorStore.getState().document;
      if (document.video || document.subtitle) {
        const isCurrent = beginEditorDocumentLoad();
        try {
          const video = document.video ? await verifyMediaSource(document.video) : null;
          if (!isCurrent()) return;
          const previewUrl = video ? await resolveEditorPreviewMediaUrl(video, {
            signal: isCurrent.signal,
            onProgress: isCurrent.preparePreview(video),
          }) : null;
          if (!isCurrent()) return;
          const subtitlePath = document.subtitle?.path;
          if (
            subtitlePath &&
            document.revision === document.savedRevision
          ) {
            try {
              const parsed = await loadEditorSubtitle(subtitlePath);
              if (!isCurrent()) return;
              if (parsed.regions.length > 0) {
                replaceEditorDocument(
                  {
                    video,
                    subtitle: document.subtitle,
                    previewUrl,
                    ...parsed,
                    documentId: document.documentId,
                  },
                  { preserveSelection: true },
                );
                return;
              }
            } catch (error) {
              console.warn(
                "[EditorIO] Failed to reload the saved subtitle during recovery.",
                error,
              );
            }
          }
          setDocumentPreviewUrl(previewUrl, video);
        } catch (error) {
          if (isCurrent()) setDocumentPreviewUrl(null);
          if (!isCurrent.signal.aborted && !(isApiError(error) && error.kind === "aborted")) throw error;
        } finally {
          isCurrent.finish();
        }
      }
    };
    let active = true;
    if (!recoveryComplete.current) void restoreSession().catch((error: unknown) => {
      console.error("[EditorIO] Failed to restore editor preview", error);
      toast.error(t("document.previewLoadError"));
    }).finally(() => {
      if (active) recoveryComplete.current = true;
    });

    const cleanup = NavigationService.subscribe((detail) => {
      if (detail.destination === "editor") {
        void applyEditorPayload(detail.payload).then((applied) => {
          if (applied) {
            consumePendingMediaNavigation(detail.payload);
          }
        });
      }
    });
    return () => { active = false; cleanup(); };
  }, [
    confirmDocumentSwitch,
    findRelatedSubtitle,
    loadSubtitleFromPath,
    replaceEditorDocument,
    setDocumentPreviewUrl,
    t,
  ]);

  return {
    mediaUrl,
    previewPreparation,
    cancelPreviewPreparation: cancelEditorDocumentLoad,
    currentFilePath,
    openFile: handleOpenFile,
    openSubtitle: handleOpenSubtitle,
    loadVideo: loadMediaAndResources,
    loadSubtitleFromPath,
    saveSubtitleFile,
  };
}
