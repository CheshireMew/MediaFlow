import { useState, useRef, useEffect } from "react";
import { useTaskActions } from "../../context/taskContext";
import { useEditorIO } from "./useEditorIO";
import { useEditorShortcuts } from "./useEditorShortcuts";
import { useEditorActions } from "./useEditorActions";
import { useContextMenuBuilder } from "./useContextMenuBuilder";
import { useEditorDragDrop } from "./useEditorDragDrop";
import { useEditorPlaybackPersistence } from "./useEditorPlaybackPersistence";
import { useEditorFindReplace } from "./useEditorFindReplace";
import { useEditorRegionHandlers } from "./useEditorRegionHandlers";
import {
  useEditorClipWorkspace,
} from "./useEditorClipWorkspace";
import { useEditorVideoExport } from "./useEditorVideoExport";
import type { EditorContextMenuState } from "./editorClipTypes";
import { useEditorStore } from "../../stores/editorStore";
import { isEditorDocumentDirty } from "../../stores/editorDocument";
import { isDesktopRuntime } from "../../services/desktop";

export function useEditorController() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const { addTask } = useTaskActions();

  // ── UI State ────────────────────────────────────────────────
  const [waveformReadySource, setWaveformReadySource] = useState<string | null>(null);
  const [contextMenu, setContextMenu] =
    useState<EditorContextMenuState | null>(null);

  // ── Store ───────────────────────────────────────────────────
  const editorDocument = useEditorStore(state => state.document);
  const regions = editorDocument.regions;
  const currentFileRef = editorDocument.video;
  const currentSubtitleRef = editorDocument.subtitle;
  const currentFilePath = currentFileRef?.path ?? null;
  const currentSubtitlePath = currentSubtitleRef?.path ?? null;
  const documentIsDirty = isEditorDocumentDirty(editorDocument);
  const replaceRegionsWithUndo = useEditorStore(state => state.replaceRegionsWithUndo);
  const activeSegmentId = useEditorStore(state => state.activeSegmentId);
  const selectedIds = useEditorStore(state => state.selectedIds);
  const undo = useEditorStore(state => state.undo);
  const redo = useEditorStore(state => state.redo);
  const deleteSegments = useEditorStore(state => state.deleteSegments);
  const mergeSegments = useEditorStore(state => state.mergeSegments);
  const splitSegment = useEditorStore(state => state.splitSegment);
  const updateRegion = useEditorStore(state => state.updateRegion);
  const updateRegionText = useEditorStore(state => state.updateRegionText);
  const snapshot = useEditorStore(state => state.snapshot);
  const selectSegment = useEditorStore(state => state.selectSegment);
  const addSegment = useEditorStore(state => state.addSegment);
  const addSegments = useEditorStore(state => state.addSegments);
  const updateSegments = useEditorStore(state => state.updateSegments);
  const {
    showFindReplace,
    searchTerm,
    setSearchTerm,
    matchCase,
    setMatchCase,
    handleCloseFindReplace,
    handleToggleFindReplace,
  } = useEditorFindReplace();

  // ── IO Hook ─────────────────────────────────────────────────
  const {
      mediaUrl, openFile, openSubtitle, saveSubtitleFile,
      loadVideo, loadSubtitleFromPath, previewPreparation, cancelPreviewPreparation,
  } = useEditorIO();

  // ── Action Hooks ────────────────────────────────────────────
  const { handleSave, handleTranslate, handleSmartSplit, isSmartSplitting } = useEditorActions({
      video: currentFileRef, subtitle: currentSubtitleRef, regions, saveSubtitleFile,
      replaceRegionsWithUndo,
  });

  const { handleContextMenu } = useContextMenuBuilder({
      regions, selectedIds, video: currentFileRef, subtitle: currentSubtitleRef, videoRef,
      selectSegment, addSegment, addSegments, updateSegments,
      mergeSegments, splitSegment, deleteSegments, setContextMenu,
  });

  // ── Persistence & Safety ────────────────────────────────────
  const {
    displaySegment,
    handleRegionClick,
    handleDetailUpdate,
    handleRegionUpdateCallback,
    handleFindReplaceSelectSegment,
    handleFindReplaceUpdateSegment,
  } = useEditorRegionHandlers({
    regions,
    activeSegmentId,
    selectSegment,
    updateRegion,
    updateRegionText,
    snapshot,
    videoRef,
  });

  const clipWorkspace = useEditorClipWorkspace({
    document: editorDocument,
    mediaUrl,
    waveformReady: Boolean(mediaUrl && waveformReadySource === mediaUrl),
    videoElementRef: videoRef,
    setContextMenu,
  });
  const videoExport = useEditorVideoExport({
    clipExportScope: clipWorkspace.exportScope,
    video: currentFileRef,
    subtitle: currentSubtitleRef,
    regions,
    addTask,
    submitClipExport: clipWorkspace.submitClipExport,
    closeClipExport: clipWorkspace.closeClipExport,
  });

  useEffect(() => {
      const handleBeforeUnload = (e: BeforeUnloadEvent) => {
          // Desktop close is owned by BootApp's acknowledged workspace flush.
          if (documentIsDirty && !isDesktopRuntime()) { e.preventDefault(); e.returnValue = ''; }
      };
      window.addEventListener('beforeunload', handleBeforeUnload);
      return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [documentIsDirty]);

  const handleSaveAs = () => saveSubtitleFile(regions, true);
  // ── Shortcuts ───────────────────────────────────────────────
  useEditorShortcuts({
      mode: clipWorkspace.workspaceMode,
      videoRef, selectedIds, activeSegmentId,
      undo, redo, deleteSegments, splitSegment,
      onSave: handleSave,
      onSaveAs: handleSaveAs,
      onOpenMedia: openFile,
      onToggleFindReplace: handleToggleFindReplace,
  });

  const { handleVideoDrop, handleSubtitleDrop, handleDragOver } =
    useEditorDragDrop({
      loadVideo,
      loadSubtitleFromPath,
    });
  const { handleLoadedMetadata } = useEditorPlaybackPersistence({
    video: currentFileRef,
    videoRef,
  });

  const handleVideoMetadataReady = () => {
    handleLoadedMetadata();
    setWaveformReadySource(mediaUrl);
  };

  return {
    currentFileRef, currentSubtitleRef, currentFilePath, currentSubtitlePath, regions,
    videoRef, waveformReadySource, handleVideoMetadataReady, contextMenu, setContextMenu,
    clipWorkspace, videoExport, handleSave, handleSaveAs, handleTranslate,
    handleSmartSplit, isSmartSplitting, handleContextMenu, selectedIds, activeSegmentId,
    handleSubtitleDrop, handleVideoDrop, handleDragOver, replaceRegionsWithUndo,
    openFile, openSubtitle, mediaUrl, previewPreparation, cancelPreviewPreparation,
    deleteSegments, mergeSegments, snapshot, updateSegments,
    displaySegment, handleRegionClick, handleDetailUpdate, handleRegionUpdateCallback,
    handleFindReplaceSelectSegment, handleFindReplaceUpdateSegment, showFindReplace,
    searchTerm, setSearchTerm, matchCase, setMatchCase, handleCloseFindReplace,
  };
}
