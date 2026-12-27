import { registerDocumentDraft } from "../../services/persistence/documentDrafts";
import { FileUploader } from './FileUploader';
import type { SubtitleSegment } from '../../types/task';
import { Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
    memo,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type MouseEvent,
    type ReactElement,
} from 'react';
import { List, useDynamicRowHeight, type RowComponentProps } from 'react-window';
import { ContextMenu, type ContextMenuItem } from '../ui/ContextMenu';
import { createOpenSubtitleFolderMenuItem } from '../ui/subtitleFileContextMenuItems';
import { isDesktopRuntime } from '../../services/desktop';
import type { MediaReference } from '../../services/ui/mediaReference';

type ContentSizingStyle = CSSProperties & {
    fieldSizing: 'content';
};

const contentSizingStyle: ContentSizingStyle = { fieldSizing: 'content' };

interface SegmentsTableProps {
    sourceSegments: SubtitleSegment[];
    targetSegments: SubtitleSegment[];
    onUpdateTarget: (index: number, text: string) => void;
    onFileSelect: (reference: MediaReference) => void;
    sourceSubtitlePath?: string | null;
    targetSubtitlePath?: string | null;
    readOnly?: boolean;
}

const formatTime = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    
    if (h > 0) {
        return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

type SubtitleColumnMenuState = {
    position: { x: number; y: number };
    label: string;
    subtitlePath: string;
};

type SegmentRowLabels = {
    generatedSegment: string;
    noSourceSegment: string;
    openSourceFolder: string;
    openTargetFolder: string;
    targetLabel: string;
};

type SegmentRowData = {
    readOnly: boolean;
    labels: SegmentRowLabels;
    onColumnContextMenu: (
        event: MouseEvent<HTMLDivElement>,
        label: string,
        subtitlePath?: string | null,
    ) => void;
    onUpdateTarget: (index: number, text: string, source: SubtitleSegment[], segment: SubtitleSegment) => void;
    sourceSegments: SubtitleSegment[];
    sourceSubtitlePath?: string | null;
    targetSegments: SubtitleSegment[];
    targetSubtitlePath?: string | null;
};

function EditableTargetText({
    index,
    segment,
    sourceSegments,
    label,
    onCommit,
    readOnly,
}: {
    index: number;
    segment: SubtitleSegment;
    sourceSegments: SubtitleSegment[];
    label: string;
    onCommit: SegmentRowData['onUpdateTarget'];
    readOnly: boolean;
}) {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [draft, setDraft] = useState(segment.text);
    const latestDraftRef = useRef(segment.text);
    const committedTextRef = useRef(segment.text);
    const commitHandlerRef = useRef(onCommit);
    const bindingRef = useRef({ index, segment, sourceSegments });

    useLayoutEffect(() => {
        commitHandlerRef.current = onCommit;
    }, [onCommit]);

    useLayoutEffect(() => {
        const previous = bindingRef.current;
        bindingRef.current = { index, segment, sourceSegments };
        if (previous.segment === segment && previous.sourceSegments === sourceSegments) return;
        committedTextRef.current = segment.text;
        latestDraftRef.current = segment.text;
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            setDraft(segment.text);
        });
        return () => {
            cancelled = true;
        };
    }, [index, segment, sourceSegments]);

    const commitDraft = useCallback(() => {
        const text = latestDraftRef.current;
        if (text === committedTextRef.current) return;
        committedTextRef.current = text;
        const binding = bindingRef.current;
        commitHandlerRef.current(binding.index, text, binding.sourceSegments, binding.segment);
    }, []);

    useEffect(() => {
        if (draft === committedTextRef.current) return;
        const timer = window.setTimeout(commitDraft, 350);
        return () => window.clearTimeout(timer);
    }, [commitDraft, draft]);

    useLayoutEffect(() => registerDocumentDraft(commitDraft), [commitDraft]);
    useEffect(() => () => commitDraft(), [commitDraft]);

    useLayoutEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const resize = () => {
            textarea.style.height = 'auto';
            textarea.style.height = `${textarea.scrollHeight}px`;
        };
        resize();
        if (typeof ResizeObserver === 'undefined' || !textarea.parentElement) return;
        let width = textarea.clientWidth;
        const observer = new ResizeObserver(() => {
            if (width === textarea.clientWidth) return;
            width = textarea.clientWidth;
            resize();
        });
        observer.observe(textarea.parentElement);
        return () => observer.disconnect();
    }, [draft]);

    return (
        <textarea
            ref={textareaRef}
            aria-label={label}
            readOnly={readOnly}
            className="w-full h-full bg-transparent text-sm text-indigo-100 placeholder-slate-400 focus:outline-none resize-none leading-relaxed whitespace-pre-wrap break-words overflow-hidden min-h-[min-content]"
            value={draft}
            onBlur={commitDraft}
            onChange={(event) => {
                const text = event.target.value;
                latestDraftRef.current = text;
                setDraft(text);
                event.target.style.height = 'auto';
                event.target.style.height = `${event.target.scrollHeight}px`;
            }}
            placeholder=""
            spellCheck={false}
            style={contentSizingStyle}
        />
    );
}

function SegmentRowComponent({
    readOnly,
    index,
    style,
    ariaAttributes,
    labels,
    onColumnContextMenu,
    onUpdateTarget,
    sourceSegments,
    sourceSubtitlePath,
    targetSegments,
    targetSubtitlePath,
}: RowComponentProps<SegmentRowData>): ReactElement {
    const srcSeg = sourceSegments[index];
    const tgtSeg = targetSegments[index];

    return (
        <div style={style} {...ariaAttributes}>
            <div className="translation-row grid min-h-full grid-cols-2 group border-b border-white/5 hover:bg-white/[0.02] transition-colors">
                <div
                    className="translation-source p-4 border-r border-white/5 min-w-0 flex flex-col gap-2"
                    onContextMenu={(event) =>
                        onColumnContextMenu(event, labels.openSourceFolder, sourceSubtitlePath)
                    }
                >
                    {srcSeg ? (
                        <>
                            <div className="flex items-center gap-2 text-xs text-slate-400 font-mono select-none">
                                <span className="opacity-50">#{srcSeg.id}</span>
                                <div className="flex items-center gap-1 bg-white/5 px-1.5 py-0.5 rounded text-slate-400">
                                    <Clock size={10} />
                                    {formatTime(srcSeg.start)} - {formatTime(srcSeg.end)}
                                </div>
                            </div>
                            <div className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap break-words">
                                {srcSeg.text}
                            </div>
                        </>
                    ) : (
                        <div className="h-full min-h-20 flex items-center justify-center text-xs text-slate-400 italic">
                            {labels.noSourceSegment}
                        </div>
                    )}
                </div>

                <div
                    className="translation-target p-4 min-w-0 bg-indigo-500/[0.035] relative group/edit"
                    onContextMenu={(event) =>
                        onColumnContextMenu(event, labels.openTargetFolder, targetSubtitlePath)
                    }
                >
                    {tgtSeg ? (
                        <>
                            {!srcSeg && (
                                    <span className="bg-amber-500/10 text-amber-300 px-1.5 py-0.5 rounded border border-amber-500/20">
                                        {labels.generatedSegment}
                                    </span>
                            )}
                            <div className="flex items-center gap-2 text-xs text-slate-400 font-mono select-none mb-2">
                                <span className="opacity-50">#{tgtSeg.id}</span>
                                <div className="flex items-center gap-1 bg-indigo-500/10 px-1.5 py-0.5 rounded text-indigo-300">
                                    <Clock size={10} />
                                    {formatTime(tgtSeg.start)} - {formatTime(tgtSeg.end)}
                                </div>
                            </div>
                            <EditableTargetText
                                index={index}
                                segment={tgtSeg}
                                sourceSegments={sourceSegments}
                                label={labels.targetLabel}
                                onCommit={onUpdateTarget}
                                readOnly={readOnly}
                            />
                        </>
                    ) : (
                        <div className="h-full flex items-center justify-center opacity-10">
                            <span className="text-xs text-slate-400">...</span>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

const SegmentRow = memo(SegmentRowComponent) as typeof SegmentRowComponent;

export const SegmentsTable = ({
    sourceSegments,
    targetSegments,
    onUpdateTarget,
    onFileSelect,
    sourceSubtitlePath,
    targetSubtitlePath,
    readOnly = false,
}: SegmentsTableProps) => {
    const { t } = useTranslation('translator');
    const currentDocument = useRef({ sourceSegments, targetSegments, onUpdateTarget });
    useLayoutEffect(() => {
        currentDocument.current = { sourceSegments, targetSegments, onUpdateTarget };
    }, [onUpdateTarget, sourceSegments, targetSegments]);
    const commitTarget = useCallback<SegmentRowData['onUpdateTarget']>((index, text, source, segment) => {
        const current = currentDocument.current;
        if (current.sourceSegments !== source || current.targetSegments[index] !== segment) return;
        current.onUpdateTarget(index, text);
    }, []);
    const rowCount = Math.max(sourceSegments.length, targetSegments.length);
    const dynamicRowHeight = useDynamicRowHeight({
        defaultRowHeight: 118,
        key: rowCount,
    });
    const [subtitleColumnMenu, setSubtitleColumnMenu] = useState<SubtitleColumnMenuState | null>(null);
    const menuItems = useMemo<ContextMenuItem[]>(
        () =>
            subtitleColumnMenu
                ? [
                    createOpenSubtitleFolderMenuItem({
                        label: subtitleColumnMenu.label,
                        subtitlePath: subtitleColumnMenu.subtitlePath,
                    }),
                ]
                : [],
        [subtitleColumnMenu],
    );
    const handleSubtitleColumnContextMenu = useCallback(
        (
            event: MouseEvent<HTMLDivElement>,
            params: {
                label: string;
                subtitlePath?: string | null;
            },
        ) => {
            if (!params.subtitlePath || !isDesktopRuntime()) {
                return;
            }

            event.preventDefault();
            event.stopPropagation();
            setSubtitleColumnMenu({
                position: { x: event.clientX, y: event.clientY },
                label: params.label,
                subtitlePath: params.subtitlePath,
            });
        },
        [],
    );
    const labels = useMemo<SegmentRowLabels>(() => ({
        generatedSegment: t('table.generatedSegment'),
        noSourceSegment: t('table.noSourceSegment'),
        openSourceFolder: t('contextMenu.openSourceSubtitleFolder'),
        openTargetFolder: t('contextMenu.openTargetSubtitleFolder'),
        targetLabel: t('table.targetLabel'),
    }), [t]);
    const rowProps = useMemo<SegmentRowData>(() => ({
        readOnly,
        labels,
        onColumnContextMenu: (event, label, subtitlePath) => {
            handleSubtitleColumnContextMenu(event, { label, subtitlePath });
        },
        onUpdateTarget: commitTarget,
        sourceSegments,
        sourceSubtitlePath,
        targetSegments,
        targetSubtitlePath,
    }), [
        readOnly,
        handleSubtitleColumnContextMenu,
        labels,
        commitTarget,
        sourceSegments,
        sourceSubtitlePath,
        targetSegments,
        targetSubtitlePath,
    ]);

    return (
        <div className="flex-1 overflow-hidden min-h-0 relative bg-black/20">
            {sourceSegments.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full p-4">
                    <div className="max-w-md w-full">
                        <FileUploader onFileSelect={onFileSelect} currentFile={null} />
                    </div>
                </div>
            ) : (
                <List
                    className="custom-scrollbar"
                    defaultHeight={600}
                    overscanCount={6}
                    rowComponent={SegmentRow}
                    rowCount={rowCount}
                    rowHeight={dynamicRowHeight}
                    rowProps={rowProps}
                    style={{ height: '100%', width: '100%' }}
                />
            )}
            <ContextMenu
                items={menuItems}
                position={subtitleColumnMenu?.position ?? null}
                onClose={() => setSubtitleColumnMenu(null)}
            />
        </div>
    );
};
