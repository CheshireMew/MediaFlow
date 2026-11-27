import { memo, useMemo } from 'react';
import { List, useDynamicRowHeight, type RowComponentProps } from 'react-window';
import type { TranscribeSegment } from '../../types/transcriber';

function formatTimestamp(time: number) {
  const seconds = Math.max(0, Math.floor(Number.isFinite(time) ? time : 0));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

type RowData = { segments: TranscribeSegment[] };

function TranscriptionRow({ index, style, ariaAttributes, segments }: RowComponentProps<RowData>) {
  const segment = segments[index];
  return (
    <div style={style} {...ariaAttributes}>
      <div className="group flex min-h-full gap-4 border-b border-white/5 p-4 transition-colors hover:bg-white/[0.02]">
        <div className="w-8 shrink-0 select-none pt-1 text-right font-mono text-xs text-slate-400">{index + 1}</div>
        <div className="w-20 shrink-0 select-none pt-1 font-mono text-xs text-slate-400">{formatTimestamp(segment.start)}</div>
        <div className="min-w-0 break-words whitespace-pre-wrap text-sm leading-relaxed text-slate-300 transition-colors group-hover:text-white">{segment.text}</div>
      </div>
    </div>
  );
}

const MemoRow = memo(TranscriptionRow) as typeof TranscriptionRow;

export function TranscriptionSegmentsList({ segments }: RowData) {
  const rowProps = useMemo(() => ({ segments }), [segments]);
  const rowHeight = useDynamicRowHeight({ defaultRowHeight: 56, key: segments.length });
  return (
    <List
      className="custom-scrollbar"
      defaultHeight={500}
      overscanCount={5}
      rowComponent={MemoRow}
      rowCount={segments.length}
      rowHeight={rowHeight}
      rowProps={rowProps}
      style={{ height: '100%', width: '100%' }}
    />
  );
}
