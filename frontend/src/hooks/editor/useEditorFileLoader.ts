import { sameMediaPath } from "../../services/ui/mediaReference";
import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useEditorStore } from "../../stores/editorStore";
import { isDesktopRuntime } from "../../services/domain";
import { verifyMediaSource } from "../../services/ui/mediaIdentity";
import { fileService } from "../../services/fileService";
import {
  mediaReferenceFromPath,
  normalizeMediaReference,
  type MediaReference,
} from "../../services/ui/mediaReference";
import {
  buildHtmlFileAccept,
  fileMatchesOpenDialogProfile,
} from "../../contracts/openFileContract";
import {
  buildRelatedSubtitleCandidates,
  isSupportedEditorSubtitlePath,
  loadEditorSubtitle,
} from "./editorFileHelpers";
import { findRelatedVideoForSubtitle } from "../../services/ui/relatedMedia";
import { resolveEditorPreviewMediaUrl } from "./editorPreviewSource";
import { useEditorDocumentWriters } from "./useEditorDocumentWriters";
import { useConfirmation } from "../../components/ui/confirmationContext";
import { toast } from "../../utils/toast";
import { beginEditorDocumentLoad, cancelEditorDocumentLoad } from "./editorDocumentLoad";
import { isApiError } from '../../api/errors';

export function useEditorFileLoader() {
  useEffect(() => () => cancelEditorDocumentLoad(), []);
  const { t } = useTranslation("editor");
  const confirmAction = useConfirmation();
  const fileProfile = "editor-media" as const;
  const {
    replaceEditorDocument,
  } = useEditorDocumentWriters();

  const confirmDocumentSwitch = useCallback(async () => {
    const { document } = useEditorStore.getState();
    if (document.revision === document.savedRevision) {
      return true;
    }
    return await confirmAction({
      title: t("document.discardChangesTitle"),
      message: t("document.discardChangesMessage"),
      confirmLabel: t("document.discardChangesConfirm"),
      cancelLabel: t("document.discardChangesCancel"),
      tone: "danger",
    });
  }, [confirmAction, t]);

  const findRelatedSubtitle = useCallback(
    async (videoPath: string) => {
      for (const subtitlePath of buildRelatedSubtitleCandidates(videoPath)) {
        try {
          const parsed = await loadEditorSubtitle(subtitlePath);
          if (parsed.regions.length > 0) {
            const subtitle = mediaReferenceFromPath(subtitlePath);
            if (!subtitle) {
              continue;
            }
            return {
              ...parsed,
              subtitle,
            };
          }
        } catch {
          // Ignore missing files.
        }
      }
      return null;
    },
    [],
  );

  const loadMediaAndResources = useCallback(
    async (fileRef: MediaReference) => {
      const path = fileRef.path;
      const isCurrent = beginEditorDocumentLoad();
      try {
        if (!(await confirmDocumentSwitch()) || !isCurrent()) return false;
        fileRef = await verifyMediaSource(fileRef);
        if (!isCurrent()) return false;
        const [previewUrl, relatedSubtitle] = await Promise.all([
          resolveEditorPreviewMediaUrl(fileRef, { signal: isCurrent.signal, onProgress: isCurrent.preparePreview(fileRef) }),
          findRelatedSubtitle(path),
        ]);
        if (!isCurrent()) return false;
        replaceEditorDocument({
          video: fileRef,
          subtitle: relatedSubtitle?.subtitle ?? null,
          subtitleVersion: relatedSubtitle?.subtitleVersion ?? null,
          previewUrl,
          regions: relatedSubtitle?.regions ?? [],
        });
        return true;
      } catch (error) {
        if (isCurrent.signal.aborted || (isApiError(error) && error.kind === 'aborted')) return false;
        throw error;
      } finally { isCurrent.finish(); }
    },
    [
      confirmDocumentSwitch,
      findRelatedSubtitle,
      replaceEditorDocument,
    ],
  );

  const loadSubtitleFromPath = useCallback(
    async (subtitleRef: MediaReference, { preserveCurrentMedia = true } = {}) => {
      const path = subtitleRef.path;
      if (!isSupportedEditorSubtitlePath(path)) {
        toast.warning(t("document.unsupportedSubtitle"));
        return false;
      }
      const currentSubtitlePath = useEditorStore.getState().document.subtitle?.path;
      const isCurrent = beginEditorDocumentLoad();
      try {
        if (!(await confirmDocumentSwitch()) || !isCurrent()) return false;
        const videoPath = await findRelatedVideoForSubtitle(path, subtitleRef.source_path);
        const parsed = await loadEditorSubtitle(path);
        if (!isCurrent()) return false;
        if (parsed.regions.length === 0) {
          toast.error(t("document.invalidSubtitle"));
          return false;
        }
        const currentDocument = useEditorStore.getState().document;
        const video = videoPath
          ? await verifyMediaSource(mediaReferenceFromPath(videoPath)!)
          : preserveCurrentMedia ? currentDocument.video : null;
        if (videoPath && !video) {
          return false;
        }
        const previewUrl = videoPath
          ? await resolveEditorPreviewMediaUrl(video!, { signal: isCurrent.signal, onProgress: isCurrent.preparePreview(video!) })
          : preserveCurrentMedia ? currentDocument.previewUrl : null;
        if (!isCurrent()) return false;
        replaceEditorDocument({
          video,
          subtitle: subtitleRef,
          previewUrl,
          ...parsed,
        }, {
          preserveSelection: sameMediaPath(path, currentSubtitlePath),
        });
        return true;
      } catch (error) {
        if (isCurrent.signal.aborted || (isApiError(error) && error.kind === 'aborted')) return false;
        console.error("[EditorIO] Failed to load subtitle:", error);
        toast.error(t("document.loadSubtitleError"));
        return false;
      } finally { isCurrent.finish(); }
    },
    [
      confirmDocumentSwitch,
      replaceEditorDocument,
      t,
    ],
  );

  const handleOpenFile = useCallback(async () => {
    if (isDesktopRuntime()) {
      try {
        const result = await fileService.openFile({
          profile: fileProfile,
        });
        const fileRef = normalizeMediaReference(result);

        if (fileRef) {
          await loadMediaAndResources(fileRef);
        }
      } catch (error) {
        console.error("Failed to open file:", error);
        toast.error(t("document.previewLoadError"));
      }
      return;
    }

    const input = document.createElement("input");
    input.type = "file";
    input.accept = buildHtmlFileAccept(fileProfile);
    input.onchange = async () => {
      const file = input.files?.[0];
      if (file && fileMatchesOpenDialogProfile(file, fileProfile)) {
        const isCurrent = beginEditorDocumentLoad();
        try {
          if (!(await confirmDocumentSwitch()) || !isCurrent()) return;
          replaceEditorDocument({
            video: null,
            subtitle: null,
            previewUrl: URL.createObjectURL(file),
            regions: [],
          });
        } finally {
          isCurrent.finish();
        }
      }
    };
    input.click();
  }, [confirmDocumentSwitch, fileProfile, loadMediaAndResources, replaceEditorDocument, t]);

  const handleOpenSubtitle = useCallback(async () => {
    if (!isDesktopRuntime()) {
      return;
    }

    try {
      const result = await fileService.openFile({ profile: "editor-subtitle" });
      const subtitleRef = normalizeMediaReference(result);

      if (subtitleRef) {
        await loadSubtitleFromPath(subtitleRef);
      }
    } catch (error) {
      console.error("Failed to open subtitle file:", error);
    }
  }, [loadSubtitleFromPath]);

  return {
    handleOpenFile,
    handleOpenSubtitle,
    loadMediaAndResources,
    loadSubtitleFromPath,
    findRelatedSubtitle,
    confirmDocumentSwitch,
  };
}
