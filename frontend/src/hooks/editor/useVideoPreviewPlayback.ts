import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import { PLAYBACK_RATES } from "../../utils/videoPlayback";
import { useVideoPlaybackShortcuts } from "./useVideoPlaybackShortcuts";

export function useVideoPreviewPlayback({
  mediaUrl,
  videoRef,
  panelRef,
  onLoadedMetadata,
}: {
  mediaUrl: string | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  panelRef: React.RefObject<HTMLDivElement | null>;
  onLoadedMetadata?: () => void;
}) {
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mediaSize, setMediaSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const syncPlaybackRate = () => setPlaybackRate(video.playbackRate);
    const syncPlaybackState = () => setIsPlaying(!video.paused);
    const syncVolumeState = () => {
      setVolume(video.volume);
      setIsMuted(video.muted);
    };
    syncPlaybackRate();
    syncPlaybackState();
    syncVolumeState();
    video.addEventListener("ratechange", syncPlaybackRate);
    video.addEventListener("play", syncPlaybackState);
    video.addEventListener("pause", syncPlaybackState);
    video.addEventListener("volumechange", syncVolumeState);
    return () => {
      video.removeEventListener("ratechange", syncPlaybackRate);
      video.removeEventListener("play", syncPlaybackState);
      video.removeEventListener("pause", syncPlaybackState);
      video.removeEventListener("volumechange", syncVolumeState);
    };
  }, [mediaUrl, videoRef]);

  useEffect(() => {
    const syncFullscreenState = () => {
      setIsFullscreen(document.fullscreenElement === panelRef.current);
    };
    document.addEventListener("fullscreenchange", syncFullscreenState);
    return () => document.removeEventListener("fullscreenchange", syncFullscreenState);
  }, [panelRef]);

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentTime(video.currentTime);
    setDuration(video.duration || 0);
  }, [videoRef]);

  const initializedVideo = useRef<HTMLVideoElement | null>(null);
  const syncMetadata = useCallback((video: HTMLVideoElement) => {
    if (video !== videoRef.current || initializedVideo.current === video) return;
    initializedVideo.current = video;
    setMediaSize({ width: video.videoWidth || 0, height: video.videoHeight || 0 });
    setDuration(video.duration || 0);
    setPlaybackRate(video.playbackRate);
    onLoadedMetadata?.();
  }, [onLoadedMetadata, videoRef]);

  // A cached preview may already have metadata by the time React attaches the ref.
  useLayoutEffect(() => {
    const video = videoRef.current;
    if (video && video.readyState >= 1) syncMetadata(video);
  }, [mediaUrl, syncMetadata, videoRef]);

  const handleLoadedMetadata = useCallback((event: React.SyntheticEvent<HTMLVideoElement>) => {
    syncMetadata(event.currentTarget);
  }, [syncMetadata]);

  const playPause = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }, [videoRef]);

  const seek = useCallback((nextTime: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(nextTime) || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const time = Math.max(0, Math.min(video.duration, nextTime));
    video.currentTime = time;
    setCurrentTime(time);
  }, [videoRef]);

  const setRate = useCallback((rate: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(rate)) return;
    const nextRate = Math.max(PLAYBACK_RATES[0], Math.min(PLAYBACK_RATES.at(-1)!, rate));
    video.playbackRate = nextRate;
    setPlaybackRate(nextRate);
  }, [videoRef]);

  const setPlaybackVolume = useCallback((nextVolume: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(nextVolume)) return;
    const clampedVolume = Math.max(0, Math.min(1, nextVolume));
    video.volume = clampedVolume;
    video.muted = clampedVolume === 0;
    setVolume(clampedVolume);
    setIsMuted(video.muted);
  }, [videoRef]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  }, [videoRef]);

  const toggleFullscreen = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (document.fullscreenElement === panel) {
      void document.exitFullscreen().catch(() => {
        setIsFullscreen(document.fullscreenElement === panel);
      });
      setIsFullscreen(false);
    } else {
      void panel.requestFullscreen().catch(() => {
        setIsFullscreen(document.fullscreenElement === panel);
      });
      setIsFullscreen(true);
    }
  }, [panelRef]);

  useVideoPlaybackShortcuts({
    mediaUrl, videoRef, panelRef, playPause, seek, setRate,
    setPlaybackVolume, toggleMute, toggleFullscreen,
  });

  return {
    currentTime,
    duration,
    playbackRate,
    volume,
    isMuted,
    isPlaying,
    isFullscreen,
    mediaSize,
    handleTimeUpdate,
    handleLoadedMetadata,
    playPause,
    seek,
    setRate,
    setPlaybackVolume,
    toggleMute,
    toggleFullscreen,
  };
}
