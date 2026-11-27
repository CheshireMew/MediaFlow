import React, { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, FolderOpen, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useVideoPreviewPlayback } from "../../hooks/editor/useVideoPreviewPlayback";
import {
  resolveContainedViewportFrame,
  resolvePreviewViewportMetrics,
} from "../../services/domain";
import type { SubtitleSegment } from "../../types/task";
import { SubtitleOverlay } from "./video-preview/SubtitleOverlay";
import { VideoPlaybackControls } from "./video-preview/VideoPlaybackControls";
import { isKeyboardEventComposing } from "../../utils/keyboardShortcuts";
import type { PreviewPreparation } from "../../hooks/editor/editorDocumentLoad";

interface VideoPreviewProps {
  mediaUrl: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  regions: SubtitleSegment[];
  onLoadedMetadata?: () => void;
  onOpenMedia?: () => void;
  preparation?: PreviewPreparation | null;
  onCancelPreparation?: () => void;
}

function useElementSize(ref: RefObject<HTMLDivElement | null>, dependency: unknown) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setSize((current) => current.width === next.width && current.height === next.height ? current : next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [dependency, ref]);
  return size;
}

function VideoPreviewComponent({
  mediaUrl,
  videoRef,
  regions,
  onLoadedMetadata,
  onOpenMedia,
  preparation,
  onCancelPreparation,
}: VideoPreviewProps) {
  const { t } = useTranslation("editor");
  const panelRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoFrameRef = useRef<HTMLDivElement>(null);
  const [failedMediaUrl, setFailedMediaUrl] = useState<string | null>(null);
  const playback = useVideoPreviewPlayback({
    mediaUrl,
    videoRef,
    panelRef,
    onLoadedMetadata,
  });
  const stageSize = useElementSize(stageRef, mediaUrl);

  const hasError = mediaUrl !== null && failedMediaUrl === mediaUrl;

  const currentSubtitleIndex = useMemo(
    () => regions.findIndex(
      (region) => playback.currentTime >= region.start && playback.currentTime < region.end,
    ),
    [playback.currentTime, regions],
  );
  const currentSubtitle = currentSubtitleIndex >= 0
    ? regions[currentSubtitleIndex]?.text ?? ""
    : "";
  const viewportMetrics = useMemo(
    () => resolvePreviewViewportMetrics({
      sourceWidth: playback.mediaSize.width,
      sourceHeight: playback.mediaSize.height,
    }),
    [playback.mediaSize.height, playback.mediaSize.width],
  );
  const frameSize = useMemo(
    () => resolveContainedViewportFrame({
      containerWidth: stageSize.width,
      containerHeight: stageSize.height,
      aspectRatio: viewportMetrics.aspectRatio,
    }),
    [stageSize.height, stageSize.width, viewportMetrics.aspectRatio],
  );

  const handleFrameKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.target !== event.currentTarget || event.defaultPrevented ||
      isKeyboardEventComposing(event.nativeEvent) || event.ctrlKey || event.metaKey || event.altKey
    ) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat) playback.playPause();
  };

  return (
    <div className="flex-1 bg-[#0b0b0b] flex flex-col relative justify-center items-center">
      {mediaUrl && !hasError ? (
        <div
          ref={panelRef}
          data-testid="editor-video-preview-panel"
          className="w-full h-full min-h-0 relative flex flex-col bg-transparent"
        >
          <div
            ref={stageRef}
            className="flex-1 min-h-0 relative flex items-center justify-center overflow-hidden border border-white/[0.07] bg-black shadow-2xl"
          >
            <div
              ref={videoFrameRef}
              role="button"
              tabIndex={0}
              aria-label={playback.isPlaying ? t("videoPreview.pauseFrame") : t("videoPreview.playFrame")}
              aria-keyshortcuts="Space Enter K"
              onClick={playback.playPause}
              onKeyDown={handleFrameKeyDown}
              className="relative overflow-hidden bg-black shadow-2xl max-w-full max-h-full cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-400/70"
              style={{
                width: frameSize.width > 0 ? `${frameSize.width}px` : "100%",
                height: frameSize.height > 0 ? `${frameSize.height}px` : "100%",
              }}
            >
              <video
                key={mediaUrl}
                ref={videoRef}
                src={mediaUrl}
                className="block w-full h-full object-contain"
                playsInline
                onTimeUpdate={playback.handleTimeUpdate}
                onLoadedMetadata={playback.handleLoadedMetadata}
                onError={() => setFailedMediaUrl(mediaUrl)}
              />
              <SubtitleOverlay
                text={currentSubtitle}
                currentIndex={currentSubtitleIndex}
                total={regions.length}
                isFullscreen={playback.isFullscreen}
                frameRef={videoFrameRef}
              />
            </div>
          </div>
          <VideoPlaybackControls
            width={frameSize.width}
            currentTime={playback.currentTime}
            duration={playback.duration}
            playbackRate={playback.playbackRate}
            volume={playback.volume}
            isMuted={playback.isMuted}
            isPlaying={playback.isPlaying}
            isFullscreen={playback.isFullscreen}
            onPlayPause={playback.playPause}
            onSeek={playback.seek}
            onRateChange={playback.setRate}
            onVolumeChange={playback.setPlaybackVolume}
            onMuteToggle={playback.toggleMute}
            onFullscreenToggle={playback.toggleFullscreen}
          />
        </div>
      ) : !preparation ? (
        <div className="text-slate-400 flex flex-col items-center gap-4 px-6 text-center">
          <div className="p-6 rounded-3xl bg-white/[0.02] border border-white/5 shadow-inner">
            <Clapperboard size={64} className="opacity-20" />
          </div>
          <p className="text-sm font-medium tracking-wide">
            {hasError ? t("videoPreview.mediaFailed") : t("videoPreview.noMedia")}
          </p>
          {onOpenMedia && (
            <>
              <button
                type="button"
                onClick={onOpenMedia}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-indigo-400/30 bg-indigo-500/15 px-4 text-sm font-semibold text-indigo-200 transition-colors hover:bg-indigo-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              >
                <FolderOpen size={16} />
                {hasError ? t("videoPreview.replaceMedia") : t("videoPreview.openMedia")}
              </button>
              <p className="text-xs text-slate-400">{t("videoPreview.dropHint")}</p>
            </>
          )}
        </div>
      ) : null}
      {preparation && (
        <div role="status" aria-live="polite" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-[#0b0b0b]/95 px-6 text-center">
          <Loader2 size={28} className="animate-spin text-indigo-400" />
          <p className="text-sm text-slate-200">{t(`videoPreview.${preparation.phase === 'converting' ? 'converting' : 'probing'}`)}</p>
          <p className="max-w-full truncate text-xs text-slate-400">{preparation.name}</p>
          {preparation.phase === 'converting' && (
            <div className="w-full max-w-xs">
              <progress aria-label={t('videoPreview.converting')} max={100} value={preparation.progress} className="h-2 w-full accent-indigo-400" />
              <p className="mt-1 text-xs tabular-nums text-slate-400">{Math.floor(preparation.progress ?? 0)}%</p>
            </div>
          )}
          <button type="button" onClick={onCancelPreparation} className="rounded-lg border border-white/15 px-4 py-2 text-sm text-slate-200 hover:bg-white/10">{t('videoPreview.cancelPreparation')}</button>
        </div>
      )}
    </div>
  );
}

export const VideoPreview = React.memo(VideoPreviewComponent);
