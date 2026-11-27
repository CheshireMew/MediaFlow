import { useEffect } from "react";
import type { RefObject } from "react";
import {
  hasEditableKeyboardTarget,
  hasKeyboardOverlayTarget,
  isKeyboardEventComposing,
} from "../../utils/keyboardShortcuts";
import { PLAYBACK_RATES } from "../../utils/videoPlayback";

export function useVideoPlaybackShortcuts({
  mediaUrl,
  videoRef,
  panelRef,
  playPause,
  seek,
  setRate,
  setPlaybackVolume,
  toggleMute,
  toggleFullscreen,
}: {
  mediaUrl: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  playPause: () => void;
  seek: (time: number) => void;
  setRate: (rate: number) => void;
  setPlaybackVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleFullscreen: () => void;
}) {
  useEffect(() => {
    if (!mediaUrl) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const video = videoRef.current;
      const panel = panelRef.current;
      if (
        !video || !panel || video.error || event.defaultPrevented ||
        isKeyboardEventComposing(event) || event.ctrlKey || event.metaKey || event.altKey ||
        hasKeyboardOverlayTarget(event)
      ) return;

      const target = event.target instanceof Element ? event.target : null;
      const active = document.activeElement;
      // The seek slider uses the same seconds-based shortcuts as the video.
      // Other inputs, including the volume slider, keep their native keys.
      const seekSlider = panel.querySelector('[data-playback-seek]');
      if (
        hasEditableKeyboardTarget(event) &&
        target !== seekSlider && active !== seekSlider
      ) return;

      const key = event.shiftKey && event.code === "Period" ? ">"
        : event.shiftKey && event.code === "Comma" ? "<"
        : event.key.toLowerCase();
      const isSpace = event.code === "Space" || key === " ";
      if (
        isSpace && (target?.closest('button, [role="button"], a[href], summary') ||
          active?.closest('button, [role="button"], a[href], summary'))
      ) return;

      let action: (() => void) | undefined;
      let allowRepeat = true;
      const canSeek = Number.isFinite(video.duration) && video.duration > 0;
      switch (key) {
        case " ":
        case "k":
          action = playPause;
          allowRepeat = false;
          break;
        case "arrowleft":
        case "arrowright":
          if (canSeek) action = () => seek(video.currentTime +
            (key === "arrowleft" ? -1 : 1) * (event.shiftKey ? 30 : 5));
          break;
        case "j":
        case "l":
          if (canSeek) action = () => seek(video.currentTime + (key === "j" ? -10 : 10));
          break;
        case "home":
        case "end":
          if (canSeek) action = () => seek(key === "home" ? 0 : video.duration);
          break;
        case "arrowup":
        case "arrowdown":
          action = () => setPlaybackVolume((video.muted ? 0 : video.volume) +
            (key === "arrowup" ? 0.05 : -0.05));
          break;
        case "m":
          action = toggleMute;
          allowRepeat = false;
          break;
        case "f":
          action = toggleFullscreen;
          allowRepeat = false;
          break;
        case "escape":
          if (document.fullscreenElement === panel) action = toggleFullscreen;
          allowRepeat = false;
          break;
        case "<":
        case ">": {
          const rate = key === ">"
            ? PLAYBACK_RATES.find((rate) => rate > video.playbackRate)
            : [...PLAYBACK_RATES].reverse().find((rate) => rate < video.playbackRate);
          action = () => setRate(rate ?? video.playbackRate);
          break;
        }
        default:
          if (canSeek && !event.shiftKey && /^[0-9]$/.test(key)) {
            action = () => seek(video.duration * Number(key) / 10);
          }
      }

      if (!action) return;
      event.preventDefault();
      if (!event.repeat || allowRepeat) action();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mediaUrl, panelRef, playPause, seek, setPlaybackVolume, setRate,
    toggleFullscreen, toggleMute, videoRef]);
}
