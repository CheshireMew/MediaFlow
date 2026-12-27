import { hasSubtitleText } from "../utils/subtitleParser";
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { 
    Wand2, FolderOpen, Loader2, Book, Globe, Download, FileEdit, Sparkles 
} from 'lucide-react';

import { useTranslator } from '../hooks/useTranslator';
import {
    glossaryService,
    TRANSLATION_TARGET_LANGUAGES,
    type TranslationTargetLanguage,
} from '../services/domain';
import { fileService } from '../services/fileService';
import { SegmentsTable } from '../components/translator/SegmentsTable';
import { Sidebar } from '../components/translator/Sidebar';
import type { TranslatorMode } from '../hooks/useTranslator';
import { PageContent, PageHeader, PageShell, ToolbarButton, WorkPanel } from '../components/ui/PageChrome';
import { normalizeMediaReference } from '../services/ui/mediaReference';

export const TranslatorPage = () => {
    const {
        sourceSegments,
        targetSegments,
        resultLanguage,
        resultMode,
        glossary,
        glossaryLoading,
        glossaryLoadFailed,
        sourceFileRef,
        targetSubtitleRef,
        targetLang,
        mode,
        activeMode,
        taskStatus,
        progress,
        taskError,
        isTranslating,
        isResultReadOnly,
        updateTargetSegment,
        setTargetLang,
        setMode,
        handleFileUpload,
        refreshGlossary,
        startTranslation,
        proofreadSubtitle,
        exportSRT,
        handleOpenInEditor
    } = useTranslator();
    const sourceFilePath = sourceFileRef?.path ?? null;
    const targetSubtitlePath = targetSubtitleRef?.path ?? null;
    const resultLocked = isResultReadOnly || isTranslating || taskStatus === 'paused';

    const { t } = useTranslation('translator');
    
    // UI Local State for Sidebar
    const [showGlossary, setShowGlossary] = useState(false);
    const targetLanguageId = useId();
    const translationModeId = useId();

    const handleOpenFile = async () => {
         try {
            const fileData = await fileService.openFile({ profile: "translator-subtitle" });
            const reference = normalizeMediaReference(fileData);
            if (reference) {
                await handleFileUpload(reference);
            }
         } catch (error) {
            console.error("Failed to open subtitle file:", error);
         }
    };
    
    // --- Glossary Handlers ---
    const handleAddTerm = async (source: string, target: string) => {
        await glossaryService.addTerm({ source, target });
        await refreshGlossary();
    };
    
    const handleDeleteTerm = async (id: string) => {
        await glossaryService.deleteTerm(id);
        await refreshGlossary();
    };

    const hasTranslation = hasSubtitleText(targetSegments);
    return (
        <PageShell padded={false} className="flex flex-col relative">
             <PageHeader
                icon={Globe}
                title={t('title')}
                subtitle={sourceFilePath ? (
                    <span className="text-indigo-400" title={sourceFilePath}>
                        {sourceFilePath.split(/[/\\]/).pop()}
                    </span>
                ) : (
                    t('subtitle')
                )}
                className="translator-header"
                actions={(
                    <>
                        <ToolbarButton onClick={handleOpenFile} aria-label={t('buttons.import.label')} icon={FolderOpen}
                            title={t('buttons.import.tooltip')}>
                            {t('buttons.import.label')}
                        </ToolbarButton>
                        <ToolbarButton onClick={() => setShowGlossary(open => !open)} aria-label={t('glossary.button')}
                            icon={Book} variant={showGlossary ? 'accent' : 'subtle'} title={t('glossary.tooltip')}
                            aria-expanded={showGlossary} aria-controls="translator-glossary">
                            {t('glossary.button')}
                        </ToolbarButton>
                        {hasTranslation && (
                            <>
                                <div className="mx-1 h-5 w-px bg-white/10" />
                                <ToolbarButton onClick={handleOpenInEditor} icon={FileEdit} aria-label={t('buttons.editor.label')}
                                    title={t('buttons.editor.tooltip')}>
                                    {t('buttons.editor.label')}
                                </ToolbarButton>
                                <ToolbarButton onClick={exportSRT} icon={Download} variant="accent" aria-label={t('buttons.export.label')}
                                    title={t('buttons.export.tooltip')}>
                                    {t('buttons.export.label')}
                                </ToolbarButton>
                            </>
                        )}
                    </>
                )}
             />
             
             {/* Progress Bar */}
             {progress > 0 && progress < 100 && (
                 <div role="progressbar" aria-label={t('loading.message')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)} className="h-1 w-full shrink-0 bg-slate-900">
                     <div className="h-full bg-indigo-400 transition-[width] duration-200" style={{ width: `${progress}%` }}></div>
                 </div>
             )}

             <PageContent className="translation-layout flex gap-3">
             {/* Main Card */}
             <WorkPanel className="translation-panel flex-1 min-h-0 flex flex-col relative">
                 {/* Table Header Controls */}
                 <div className="translation-toolbar">
                     <div className="translation-info">
                         <span className="text-xs font-medium text-slate-400 tabular-nums">{t('table.sourceHeader')} ({sourceSegments.length})</span>
                         {hasTranslation && (resultMode === 'proofread' || resultLanguage && resultLanguage !== targetLang) && (
                             <span className="text-xs text-indigo-300">
                                 {t('table.targetLabel')} · {resultMode === 'proofread' ? t('modes.proofread') : t(`languages.${resultLanguage}`)}
                             </span>
                         )}
                     </div>
                     <div className="translation-options">
                         <div className="translation-field">
                              <label htmlFor={targetLanguageId} className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t('table.targetLangLabel')}</label>
                             <div className="relative group">
                                 <select
                                    id={targetLanguageId}
                                    value={targetLang} 
                                    onChange={e => setTargetLang(e.target.value as TranslationTargetLanguage)}
                                    className="translation-select"
                                >
                                    {TRANSLATION_TARGET_LANGUAGES.map(({ value, labelKey }) => (
                                        <option key={value} value={value}>{t(labelKey)}</option>
                                    ))}
                                </select>
                             </div>
                         </div>

                         <div className="translation-field">
                              <label htmlFor={translationModeId} className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t('table.modeLabel')}</label>
                             <div className="relative group">
                                 <select
                                    id={translationModeId}
                                    value={mode} 
                                    onChange={e => setMode(e.target.value as TranslatorMode)}
                                    className="translation-select"
                                >
                                    <option value="standard">{t('modes.standard')}</option>
                                    <option value="intelligent">{t('modes.intelligent')}</option>
                                </select>
                             </div>
                         </div>
                     </div>
                     <div className="translation-run">
                         <ToolbarButton
                             onClick={proofreadSubtitle}
                             aria-label={t('buttons.proofread.label')}
                             disabled={resultLocked || sourceSegments.length === 0}
                             icon={isTranslating && activeMode === 'proofread' ? Loader2 : Sparkles}
                             variant="subtle"
                             className={isTranslating && activeMode === 'proofread' ? '[&>svg]:animate-spin' : ''}
                             title={t('buttons.proofread.tooltip')}
                         >
                             {t('buttons.proofread.label')}
                         </ToolbarButton>

                         <ToolbarButton
                             onClick={startTranslation}
                             aria-label={t('buttons.translate.label')}
                             disabled={resultLocked || sourceSegments.length === 0}
                             icon={isTranslating && activeMode !== 'proofread' ? Loader2 : Wand2}
                             variant="primary"
                             className={isTranslating && activeMode !== 'proofread' ? '[&>svg]:animate-spin' : ''}
                             title={t('buttons.translate.tooltip')}
                         >
                             {t('buttons.translate.label')}
                         </ToolbarButton>
                     </div>
                 </div>

                 {taskStatus === "failed" && taskError && (
                     <div role="alert" className="flex-none max-h-[20vh] overflow-auto break-words px-4 py-3 border-b border-rose-500/20 bg-rose-500/10 text-sm text-rose-200">
                        {taskError}
                     </div>
                 )}
    
                 <SegmentsTable 
                    sourceSegments={sourceSegments} 
                    targetSegments={targetSegments}
                    onUpdateTarget={updateTargetSegment}
                    onFileSelect={handleFileUpload}
                    sourceSubtitlePath={sourceFilePath}
                    targetSubtitlePath={targetSubtitlePath}
                    readOnly={resultLocked}
                 />
                     
                 {/* Loading Overlay */}
                 {isTranslating && !hasTranslation && (
                     <div className="absolute inset-0 z-50 bg-black/60 backdrop-blur-sm flex flex-col items-center justify-center gap-4">
                         <div className="relative">
                             <Loader2 className="animate-spin text-indigo-400 relative z-10" size={48} />
                         </div>
                         <div className="text-center">
                             <p className="text-lg font-bold text-white mb-1">{t('loading.message')}</p>
                         </div>
                     </div>
                 )}
            </WorkPanel>
             
             <Sidebar 
                isOpen={showGlossary} 
                onClose={() => setShowGlossary(false)} 
                glossary={glossary}
                loading={glossaryLoading}
                loadFailed={glossaryLoadFailed}
                onRetry={refreshGlossary}
                onAddTerm={handleAddTerm}
                onDeleteTerm={handleDeleteTerm}
             />
             </PageContent>
        </PageShell>
    );
};
