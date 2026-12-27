import { useEffect, useRef, useState } from "react";
import { Check, Gauge, Maximize2, Minimize2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatMediaPlaybackTime } from "../../../utils/mediaTime";
import { PLAYBACK_RATES } from "../../../utils/videoPlayback";

function formatRate(rate: number, normalLabel: string) {
  return rate === 1 ? normalLabel : `${rate}`;
}

export function VideoPlaybackControls({
  currentTime,
  duration,
  playbackRate,
  volume,
  isMuted,
  isPlaying,
  isFullscreen,
  onPlayPause,
  onSeek,
  onRateChange,
  onVolumeChange,
  onMuteToggle,
  onFullscreenToggle,
}: {
  currentTime: number;
  duration: number;
  playbackRate: number;
  volume: number;
  isMuted: boolean;
  isPlaying: boolean;
  isFullscreen: boolean;
  onPlayPause: () => void;
  onSeek: (time: number) => void;
  onRateChange: (rate: number) => void;
  onVolumeChange: (volume: number) => void;
  onMuteToggle: () => void;
  onFullscreenToggle: () => void;
}) {
  const { t } = useTranslation("editor");
  const [isRateMenuOpen, setIsRateMenuOpen] = useState(false);
  const rateMenuRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const options = useRef<Array<HTMLButtonElement | null>>([]);
  const [focused, setFocused] = useState(0);

  function openRates() {
    setFocused(Math.max(0, PLAYBACK_RATES.findIndex(rate => Math.abs(playbackRate - rate) < 0.001)));
    setIsRateMenuOpen(true);
  }

  function closeRates() {
    setIsRateMenuOpen(false);
    trigger.current?.focus();
  }

  useEffect(() => {
    if (isRateMenuOpen) options.current[focused]?.focus();
  }, [focused, isRateMenuOpen]);

  useEffect(() => {
    if (!isRateMenuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const menu = rateMenuRef.current;
      if (!menu || !(event.target instanceof Node) || !menu.contains(event.target)) {
        setIsRateMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRates();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isRateMenuOpen]);

  return (
    <div
      className="mt-1 w-full min-w-0 shrink-0 rounded-lg border border-white/[0.07] bg-black/80 px-3 py-2 shadow-lg"
    >
        <input
          type="range"
          data-playback-seek
          aria-label={t("videoPreview.seek")}
          aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight J L Home End 0 1 2 3 4 5 6 7 8 9"
          title={t("videoPreview.seekShortcuts")}
          min={0}
          max={duration || 0}
          step={0.01}
          value={Math.min(currentTime, duration || currentTime)}
          disabled={!duration}
          onChange={(event) => onSeek(Number(event.currentTarget.value))}
          className="mb-2 block h-1.5 w-full cursor-pointer accent-indigo-400 disabled:cursor-not-allowed disabled:opacity-40"
        />
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
       <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          title={`${isPlaying ? t("videoPreview.pause") : t("videoPreview.play")} (Space / K)`}
          aria-label={isPlaying ? t("videoPreview.pause") : t("videoPreview.play")}
          aria-keyshortcuts="Space K"
          onClick={onPlayPause}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white/90 transition-colors hover:bg-white/10"
        >
          {isPlaying ? <Pause size={17} /> : <Play size={17} />}
        </button>
        <span className="shrink-0 text-xs font-semibold tabular-nums text-slate-200">
          {formatMediaPlaybackTime(currentTime)} / {formatMediaPlaybackTime(duration)}
        </span>
       </div>
       <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <div ref={rateMenuRef} className="relative z-30 shrink-0"
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setIsRateMenuOpen(false);
          }}>

          <button
            type="button"
            title={`${t("videoPreview.playbackRate")} (< / >)`}
            aria-label={t("videoPreview.playbackRate")}
            aria-keyshortcuts="Shift+, Shift+."
            ref={trigger}
            aria-haspopup="menu"
            onKeyDown={event => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              event.stopPropagation();
              openRates();
            }}
            aria-expanded={isRateMenuOpen}
            onClick={() => isRateMenuOpen ? closeRates() : openRates()}
            className="flex h-7 min-w-14 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2 text-xs font-semibold text-white/90 transition-colors hover:bg-white/10"
          >
            <Gauge size={14} />
            <span>{formatRate(playbackRate, t("videoPreview.normalSpeed"))}</span>
          </button>
          {isRateMenuOpen && (
            <div
              role="menu"
              onKeyDown={event => {
                const last = PLAYBACK_RATES.length - 1;
                const next: Record<string, number> = {
                  ArrowDown: focused === last ? 0 : focused + 1,
                  ArrowUp: focused === 0 ? last : focused - 1,
                  Home: 0, End: last,
                };
                if (event.key === "Escape" || event.key in next) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === "Escape") closeRates();
                  else setFocused(next[event.key]);
                }
              }}
              aria-label={t("videoPreview.playbackRate")}
              className="absolute bottom-full right-0 z-50 mb-2 max-h-64 w-28 overflow-y-auto rounded-lg border border-white/10 bg-zinc-950/95 py-1 text-sm text-slate-100 shadow-2xl backdrop-blur-md"
            >
              {PLAYBACK_RATES.map((rate, index) => {
                const isActive = Math.abs(playbackRate - rate) < 0.001;
                return (
                  <button
                    key={rate}
                    type="button"
                    role="menuitemradio"
                    ref={button => { options.current[index] = button; }}
                    tabIndex={focused === index ? 0 : -1}
                    onFocus={() => setFocused(index)}
                    aria-checked={isActive}
                    onClick={() => {
                      onRateChange(rate);
                      closeRates();
                    }}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left transition-colors ${
                      isActive ? "bg-indigo-500/20 text-indigo-200" : "text-slate-300 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <span>{formatRate(rate, t("videoPreview.normalSpeed"))}</span>
                    {isActive && <Check size={14} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <button
          type="button"
          title={`${isMuted ? t("videoPreview.unmute") : t("videoPreview.mute")} (M)`}
          aria-label={isMuted ? t("videoPreview.unmute") : t("videoPreview.mute")}
          aria-keyshortcuts="M"
          onClick={onMuteToggle}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white/90 transition-colors hover:bg-white/10"
        >
          {isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
        <input
          type="range"
          aria-label={t("videoPreview.volume")}
          title={t("videoPreview.volumeShortcuts")}
          min={0}
          max={1}
          step={0.05}
          value={isMuted ? 0 : volume}
          onChange={(event) => onVolumeChange(Number(event.currentTarget.value))}
          className="h-1.5 w-20 cursor-pointer accent-indigo-400"
        />
        <button
          type="button"
          title={`${isFullscreen ? t("videoPreview.exitFullscreen") : t("videoPreview.fullscreen")} (F / Esc)`}
          aria-label={isFullscreen ? t("videoPreview.exitFullscreen") : t("videoPreview.fullscreen")}
          aria-keyshortcuts="F Escape"
          onClick={onFullscreenToggle}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white/90 transition-colors hover:bg-white/10"
        >
          {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
        </button>
       </div>
      </div>
    </div>
  );
}
