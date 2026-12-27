import { lazy, Suspense } from "react";
import { useEditorController } from "../hooks/editor/useEditorController";
import { useTranslation } from 'react-i18next';
import { SubtitleList } from "../components/editor/SubtitleList";
import { ClipCandidateList } from "../components/editor/ClipCandidateList";
import { FindReplaceDialog } from "../components/dialogs/FindReplaceDialog";
import { ContextMenu } from "../components/ui/ContextMenu";
import { EditorHeader } from "../components/editor/EditorHeader";
import { VideoPreview } from "../components/editor/VideoPreview";
import { PageShell } from "../components/ui/PageChrome";

const VideoExportDialog = lazy(async () => {
  const mod = await import("../components/dialogs/SynthesisDialog");
  return { default: mod.VideoExportDialog };
});

const WaveformPlayer = lazy(async () => {
  const mod = await import("../components/editor/WaveformPlayer");
  return { default: mod.WaveformPlayer };
});

export function EditorPage() {
  const { t } = useTranslation('editor');
  const {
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
  } = useEditorController();

  return (
    <PageShell padded={false} className="flex flex-col">
        <EditorHeader
            mode={clipWorkspace.workspaceMode}
            onModeChange={clipWorkspace.setWorkspaceMode}
            onOpenFile={openFile}
            onOpenSubtitle={openSubtitle}
            onSave={handleSave}
            onSaveAs={handleSaveAs}
            onExport={videoExport.openFullVideoExport}
            onTranslate={handleTranslate}
            selectedCount={clipWorkspace.selectedClipIds.length}
            isExporting={clipWorkspace.isQuickExportingClips}
            onConfigureExport={clipWorkspace.handleConfigureClipExport}
            onQuickExport={clipWorkspace.handleQuickExportSelectedClips}
            canExport={Boolean(currentFileRef)}
            canSave={Boolean(currentFileRef || currentSubtitleRef) || regions.length > 0}
            canTranslate={regions.length > 0}
        />

        <div className="flex-1 flex min-h-0 bg-[#0a0a0a] gap-[1px]">
             {/* Left: Subtitle List */}
             <div className="w-[34%] min-w-[340px] max-w-[540px] flex flex-col bg-[var(--surface-panel)] max-[900px]:w-[42%] max-[900px]:min-w-[260px] max-[900px]:max-w-[300px]"
                 onDrop={handleSubtitleDrop} onDragOver={handleDragOver}>
                 <div className="flex-1 min-h-0">
                     {clipWorkspace.workspaceMode === "subtitles" ? (
                        <SubtitleList
                            segments={regions}
                            activeSegmentId={activeSegmentId}
                            autoScroll
                            selectedIds={selectedIds}
                            scrollResetKey={currentSubtitlePath || currentFilePath}
                            onSegmentClick={(id, multi, shift) => handleRegionClick(id, { ctrlKey: multi, metaKey: false, shiftKey: shift, seek: false })}
                            onSegmentDelete={(id) => deleteSegments([id])}
                            onSegmentMerge={(ids) => mergeSegments(ids)}
                            onSegmentDoubleClick={(id) => {
                                const seg = regions.find(r => r.id === id);
                                if (seg && videoRef.current) videoRef.current.currentTime = seg.start;
                            }}
                            onContextMenu={handleContextMenu}
                            onSmartSplit={handleSmartSplit}
                            isSmartSplitting={isSmartSplitting}
                            onAutoFix={(newSegments) => replaceRegionsWithUndo(newSegments)}
                            searchTerm={searchTerm}
                            matchCase={matchCase}
                            onOpenSubtitle={openSubtitle}
                        />
                     ) : (
                        <ClipCandidateList
                            candidates={clipWorkspace.candidates}
                            activeClipId={clipWorkspace.activeClipId}
                            isDetecting={clipWorkspace.isDetectingHighlights}
                            exportTask={clipWorkspace.exportTask}
                            canDetect={clipWorkspace.hasSubtitleContent}
                            canCreate={clipWorkspace.canCreateClip}
                            onDetect={clipWorkspace.handleDetectHighlights}
                            onCreateClip={clipWorkspace.handleCreateManualClip}
                            onClipClick={clipWorkspace.handleClipClick}
                            onToggleSelected={clipWorkspace.handleToggleClipSelected}
                            onDeleteClip={clipWorkspace.handleDeleteClip}
                        />
                     )}
                 </div>

                 {/* Detail Editor */}
                 {clipWorkspace.workspaceMode === "clips" ? (
                    clipWorkspace.activeClip ? (
                        <div className="h-[clamp(88px,14vh,112px)] shrink-0 bg-[var(--surface-panel)] p-2 flex flex-col gap-1 border-t border-white/5 shadow-[0_-4px_20px_-5px_rgba(0,0,0,0.5)] z-20">
                            <div className="flex justify-between items-center text-xs px-1 select-none">
                                <div className="flex items-center gap-2">
                                    <span className={`w-1.5 h-1.5 rounded-full ${clipWorkspace.activeClip.selected ? 'bg-emerald-500' : 'bg-slate-500'}`} />
                                    <span className="font-bold text-slate-400 tracking-wider uppercase opacity-80">
                                        {t('clips.detailTitle')}
                                    </span>
                                </div>
                                <span className="font-mono text-amber-300/90 bg-amber-500/5 px-1 py-0 rounded border border-amber-500/10 text-xs">
                                    {(clipWorkspace.activeClip.end - clipWorkspace.activeClip.start).toFixed(2)}s
                                    {!clipWorkspace.activeClip.id.startsWith("manual-") && ` · ${clipWorkspace.activeClip.score.toFixed(1)}`}
                                </span>
                            </div>
                            <input
                                aria-label={t('clips.titlePlaceholder')}
                                value={clipWorkspace.activeClip.title || ""}
                                onChange={(event) => clipWorkspace.updateClipCandidate(clipWorkspace.activeClip!.id, { title: event.target.value })}
                                className="h-8 w-full bg-black/20 border border-white/5 rounded-lg px-2 text-sm focus:outline-none focus:border-indigo-400/60 focus:bg-black/40 transition-all font-medium text-slate-200 placeholder-slate-400"
                                placeholder={t('clips.titlePlaceholder')}
                            />
                            <p className="min-h-0 flex-1 overflow-hidden px-1 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] text-xs leading-relaxed text-slate-400">
                                {clipWorkspace.activeClip.transcript || clipWorkspace.activeClip.reason || t('clips.noReason')}
                            </p>
                        </div>
                    ) : clipWorkspace.candidates.length ? (
                        <div className="shrink-0 border-t border-white/5 p-4 text-center text-slate-400 text-xs">
                            {t('clips.noSelection')}
                        </div>
                    ) : null
                 ) : displaySegment ? (
                    <div className="h-[clamp(88px,14vh,112px)] shrink-0 bg-[var(--surface-panel)] p-2 flex flex-col gap-1 border-t border-white/5 shadow-[0_-4px_20px_-5px_rgba(0,0,0,0.5)] z-20">
                         <div className="flex justify-between items-center text-xs px-1 select-none">
                             <div className="flex items-center gap-2">
                                <span className={`w-1.5 h-1.5 rounded-full ${activeSegmentId ? 'bg-indigo-500 animate-pulse' : 'bg-slate-500'}`} />
                                <span className="font-bold text-slate-400 tracking-wider uppercase opacity-80">
                                   {activeSegmentId ? t('detailEditor.editingSelection') : t('detailEditor.editingDefault')}
                                </span>
                             </div>
                             <span className="font-mono text-indigo-400/80 bg-indigo-500/5 px-1 py-0 rounded border border-indigo-500/10 text-xs">
                                {((displaySegment.end - displaySegment.start).toFixed(2))}s
                             </span>
                         </div>
                         <textarea
                            aria-label={t('detailEditor.placeholder')}
                            value={displaySegment.text}
                            onChange={(e) => handleDetailUpdate('text', e.target.value)}
                            className="flex-1 w-full bg-black/20 border border-white/5 rounded-lg p-2 text-sm resize-none focus:outline-none focus:border-indigo-500/50 focus:bg-black/40 transition-all font-medium leading-normal text-slate-200 placeholder-slate-400"
                            placeholder={t('detailEditor.placeholder')}
                         />
                    </div>
                 ) : regions.length ? (
                    <div className="shrink-0 border-t border-white/5 p-4 text-center text-slate-400 text-xs">
                        {t('detailEditor.noSelection')}
                    </div>
                 ) : null}
             </div>

             {/* Right: Video Preview */}
             <div className="flex-1 min-h-0 min-w-0 overflow-hidden bg-[var(--surface-canvas)] relative flex flex-col"
                 onDrop={handleVideoDrop} onDragOver={handleDragOver}>
                <VideoPreview
                    mediaUrl={mediaUrl}
                    preparation={previewPreparation}
                    onCancelPreparation={cancelPreviewPreparation}
                    videoRef={videoRef}
                    regions={regions}
                    onLoadedMetadata={handleVideoMetadataReady}
                    onOpenMedia={openFile}
                />
             </div>
        </div>

        {/* Bottom: Waveform Timeline */}
        <div className={mediaUrl ? "h-[clamp(116px,20vh,176px)] bg-[var(--surface-canvas)] border-t border-white/5 relative z-30 shrink-0" : "hidden"}>
             {mediaUrl && currentFileRef && waveformReadySource === mediaUrl && (
               <Suspense fallback={null}>
                 <WaveformPlayer
                    mediaUrl={mediaUrl}
                    video={currentFileRef}
                    videoRef={videoRef}
                    regions={clipWorkspace.workspaceMode === "clips" ? clipWorkspace.timelineRegions : regions}
                    onRegionUpdate={clipWorkspace.workspaceMode === "clips" ? clipWorkspace.handleClipRegionUpdate : handleRegionUpdateCallback}
                     onRegionClick={clipWorkspace.workspaceMode === "clips" ? clipWorkspace.handleClipRegionClick : handleRegionClick}
                     onContextMenu={clipWorkspace.workspaceMode === "clips" ? clipWorkspace.handleClipContextMenu : handleContextMenu}
                     selectedIds={clipWorkspace.workspaceMode === "clips" ? clipWorkspace.selectedClipIds : selectedIds}
                     activeSegmentId={clipWorkspace.workspaceMode === "clips" ? clipWorkspace.activeClipId : activeSegmentId}
                     autoScroll
                     onInteractStart={clipWorkspace.workspaceMode === "clips" ? undefined : snapshot}
                 />
               </Suspense>
             )}
        </div>

        <ContextMenu
            items={contextMenu?.items || []}
            position={contextMenu?.position || null}
            onClose={() => setContextMenu(null)}
        />

        <FindReplaceDialog
            isOpen={showFindReplace.isOpen}
            initialMode={showFindReplace.mode}
            onClose={handleCloseFindReplace}
            regions={regions}
            onSelectSegment={handleFindReplaceSelectSegment}
            onUpdateSegment={handleFindReplaceUpdateSegment}
            onUpdateSegments={updateSegments}
            searchTerm={searchTerm}
            setSearchTerm={setSearchTerm}
            matchCase={matchCase}
            setMatchCase={setMatchCase}
        />

        {videoExport.exportScope && (
            <Suspense fallback={null}>
                <VideoExportDialog
                    isOpen={Boolean(videoExport.exportScope)}
                    onClose={videoExport.closeVideoExport}
                    regions={regions}
                    video={currentFileRef}
                    mediaUrl={mediaUrl}
                    exportScope={videoExport.exportScope}
                    onExport={videoExport.submitVideoExport}
                />
            </Suspense>
        )}
    </PageShell>
  );
}
