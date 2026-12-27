/* @vitest-environment jsdom */
import React from "react";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoPreview } from "../components/editor/VideoPreview";
import { useEditorShortcuts } from "../hooks/editor/useEditorShortcuts";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => ({
      "videoPreview.seek": "播放进度",
      "videoPreview.volume": "音量",
      "videoPreview.fullscreen": "全屏",
      "videoPreview.playbackRate": "播放速度",
      "videoPreview.playFrame": "播放视频画面",
      "videoPreview.subtitlePosition": "字幕位置",
      "videoPreview.normalSpeed": "正常",
    } as Record<string, string>)[key] ?? key,
  }),
}));

function mountPreview() {
  const videoRef = React.createRef<HTMLVideoElement>();
  const result = render(
    <VideoPreview
      mediaUrl="file:///D:/video.mp4"
      videoRef={videoRef}
      regions={[
        { id: "1", start: 0, end: 55, text: "First subtitle" },
        { id: "2", start: 55, end: 120, text: "Second subtitle" },
      ]}
    />,
  );
  const video = videoRef.current!;
  Object.defineProperty(video, "duration", { configurable: true, value: 120 });
  const setPaused = (paused: boolean) => {
    Object.defineProperty(video, "paused", { configurable: true, value: paused });
    fireEvent(video, new Event(paused ? "pause" : "play"));
  };
  const play = vi.spyOn(video, "play").mockImplementation(async () => setPaused(false));
  const pause = vi.spyOn(video, "pause").mockImplementation(() => setPaused(true));
  video.currentTime = 50;
  fireEvent.loadedMetadata(video);
  fireEvent.timeUpdate(video);
  return { ...result, videoRef, video, play, pause };
}

describe("VideoPreview playback rate menu", () => {
  let requestFullscreen: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    requestFullscreen = vi.fn(() => Promise.resolve());
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
      configurable: true,
      value: requestFullscreen,
    });
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => null,
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("restores the seek range when metadata is already available at mount", () => {
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
    vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(10);
    render(<VideoPreview mediaUrl="file:///D:/video.mp4" videoRef={React.createRef<HTMLVideoElement>()} regions={[]} />);
    expect(screen.getByRole("slider", { name: "播放进度" })).toHaveAttribute("max", "10");
  });

  it("sets editor video playback to 2.5x and 3x", () => {
    const videoRef = React.createRef<HTMLVideoElement>();

    const { container } = render(
      <VideoPreview
        mediaUrl="file:///D:/video.mp4"
        videoRef={videoRef}
        regions={[]}
      />,
    );

    expect(container.querySelector("video")?.controls).toBe(false);
    expect(screen.getByRole("slider", { name: "播放进度" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "音量" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "全屏" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "videoPreview.subtitleBackgroundOpacity" })).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "播放速度" }));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "播放速度" })).getByRole(
        "menuitemradio",
        { name: "2.5" },
      ),
    );

    expect(videoRef.current?.playbackRate).toBe(2.5);

    fireEvent.click(screen.getByRole("button", { name: "播放速度" }));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "播放速度" })).getByRole(
        "menuitemradio",
        { name: "3" },
      ),
    );
    expect(videoRef.current?.playbackRate).toBe(3);
  });

  it("keeps the playback speed menu open on mouse leave and closes it from outside intent", () => {
    const videoRef = React.createRef<HTMLVideoElement>();

    render(
      <VideoPreview
        mediaUrl="file:///D:/video.mp4"
        videoRef={videoRef}
        regions={[]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "播放速度" }));
    const menu = screen.getByRole("menu", { name: "播放速度" });

    fireEvent.mouseLeave(menu.parentElement as HTMLElement);
    expect(screen.getByRole("menu", { name: "播放速度" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "播放速度" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "播放速度" }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu", { name: "播放速度" })).toBeNull();
  });

  it("moves rate focus, wraps, and restores the trigger on selection and escape", () => {
    const videoRef = React.createRef<HTMLVideoElement>();
    render(<VideoPreview mediaUrl="file:///D:/video.mp4" videoRef={videoRef} regions={[]} />);
    const button = screen.getByRole("button", { name: "播放速度" });
    fireEvent.keyDown(button, { key: "ArrowDown" });
    const options = screen.getAllByRole("menuitemradio");
    expect(options[3]).toHaveFocus();
    fireEvent.keyDown(options[3], { key: "Home" });
    expect(options[0]).toHaveFocus();
    fireEvent.keyDown(options[0], { key: "ArrowUp" });
    expect(options.at(-1)).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(options[0]).toHaveFocus();
    fireEvent.keyDown(options[0], { key: "End" });
    expect(options.at(-1)).toHaveFocus();
    expect(options.filter(item => item.tabIndex === 0)).toHaveLength(1);
    fireEvent.click(document.activeElement!);
    expect(button).toHaveFocus();
    expect(videoRef.current?.playbackRate).toBe(3);
    fireEvent.click(button);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("moves the subtitle preview with the keyboard", () => {
    const videoRef = React.createRef<HTMLVideoElement>();
    render(
      <VideoPreview
        mediaUrl="file:///D:/video.mp4"
        videoRef={videoRef}
        regions={[{ id: "1", start: 0, end: 10, text: "键盘字幕" }]}
      />,
    );

    const control = screen.getByRole("button", { name: "字幕位置" });
    const layer = screen.getByTestId("editor-preview-subtitle-layer");
    expect(layer).toHaveStyle({ left: "50%", top: "76%" });

    fireEvent.keyDown(control, { key: "ArrowRight" });
    fireEvent.keyDown(control, { key: "ArrowUp", shiftKey: true });
    expect(layer).toHaveStyle({ left: "51%", top: "71%" });
  });

  it("toggles playback from the video frame and fullscreens the subtitle panel", () => {
    const videoRef = React.createRef<HTMLVideoElement>();

    const { container } = render(
      <VideoPreview
        mediaUrl="file:///D:/video.mp4"
        videoRef={videoRef}
        regions={[{ id: "1", start: 0, end: 10, text: "全屏字幕" }]}
      />,
    );

    const video = container.querySelector("video");
    expect(video).not.toBeNull();

    const play = vi.fn(() => Promise.resolve());
    Object.defineProperty(video, "paused", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(video, "play", {
      configurable: true,
      value: play,
    });
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      value: 1,
    });

    fireEvent.timeUpdate(video as HTMLVideoElement);
    expect(screen.getByText("全屏字幕")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "播放视频画面" }));
    expect(play).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "全屏" }));
    const panel = screen.getByTestId("editor-video-preview-panel");
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(requestFullscreen.mock.contexts[0]).toBe(panel);
    expect(panel).toContainElement(screen.getByText("全屏字幕"));
    expect(screen.getByTestId("editor-preview-subtitle")).toHaveClass("text-3xl");
  });

  it("keeps the draggable subtitle layer at a stable width while positioned", () => {
    const videoRef = React.createRef<HTMLVideoElement>();

    const { container } = render(
      <VideoPreview
        mediaUrl="file:///D:/video.mp4"
        videoRef={videoRef}
        regions={[{ id: "1", start: 0, end: 10, text: "在类型提示中我们知道类型是 mcp context" }]}
      />,
    );

    const video = container.querySelector("video");
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      value: 1,
    });
    fireEvent.timeUpdate(video as HTMLVideoElement);

    expect(screen.getByTestId("editor-preview-subtitle-layer")).toHaveClass("w-[86%]");
    expect(screen.getByTestId("editor-preview-subtitle-layer")).toHaveClass("pointer-events-none");
    expect(screen.getByTestId("editor-preview-subtitle")).toHaveClass("pointer-events-auto");
  });

  it("seeks with arrow keys, Shift and J/L, updating progress and subtitles immediately", () => {
    const { video } = mountPreview();
    expect(fireEvent.keyDown(window, { key: "ArrowRight" })).toBe(false);
    expect(video.currentTime).toBe(55);
    expect(screen.getByRole("slider", { name: "播放进度" })).toHaveValue("55");
    expect(screen.getByText("Second subtitle")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(video.currentTime).toBe(50);
    fireEvent.keyDown(window, { key: "ArrowLeft", shiftKey: true });
    expect(video.currentTime).toBe(20);
    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(video.currentTime).toBe(50);
    fireEvent.keyDown(window, { key: "j" });
    expect(video.currentTime).toBe(40);
    fireEvent.keyDown(window, { key: "l" });
    expect(video.currentTime).toBe(50);
    fireEvent.keyDown(window, { key: "ArrowRight", repeat: true });
    expect(video.currentTime).toBe(55);
  });

  it("clamps seeks to the media duration and supports Home, End and percentage jumps", () => {
    const { video } = mountPreview();
    video.currentTime = 2;
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(video.currentTime).toBe(0);
    video.currentTime = 118;
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(video.currentTime).toBe(120);
    fireEvent.keyDown(window, { key: "Home" });
    expect(video.currentTime).toBe(0);
    fireEvent.keyDown(window, { key: "End" });
    expect(video.currentTime).toBe(120);
    fireEvent.keyDown(window, { key: "4" });
    expect(video.currentTime).toBe(48);
    fireEvent.keyDown(window, { key: "0" });
    expect(video.currentTime).toBe(0);
    Object.defineProperty(video, "duration", { configurable: true, value: NaN });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "End" });
    expect(video.currentTime).toBe(0);
  });

  it("uses five-second seeks when the progress slider is focused", () => {
    const { video } = mountPreview();
    const slider = screen.getByRole("slider", { name: "播放进度" });
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(video.currentTime).toBe(55);
    fireEvent.keyDown(slider, { key: "ArrowLeft", shiftKey: true });
    expect(video.currentTime).toBe(25);
  });

  it("toggles playback once with Space or K even with editor shortcuts mounted", () => {
    const { videoRef, play, pause } = mountPreview();
    renderHook(() => useEditorShortcuts({
      videoRef, selectedIds: [], activeSegmentId: null, undo: vi.fn(), redo: vi.fn(),
      deleteSegments: vi.fn(), splitSegment: vi.fn(),
    }));
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    fireEvent.keyDown(window, { key: " ", code: "Space", repeat: true });
    expect(play).toHaveBeenCalledOnce();
    fireEvent.keyDown(window, { key: "k" });
    fireEvent.keyDown(window, { key: "k", repeat: true });
    expect(pause).toHaveBeenCalledOnce();
    const frame = screen.getByRole("button", { name: "播放视频画面" });
    frame.focus();
    fireEvent.keyDown(frame, { key: " ", code: "Space" });
    expect(play).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledOnce();
  });

  it("preserves button activation and subtitle movement instead of seeking or playing", () => {
    const { video, play } = mountPreview();
    const muteButton = screen.getByRole("button", { name: "videoPreview.mute" });
    muteButton.focus();
    fireEvent.keyDown(muteButton, { key: " ", code: "Space" });
    expect(play).not.toHaveBeenCalled();
    const subtitle = screen.getByRole("button", { name: "字幕位置" });
    subtitle.focus();
    fireEvent.keyDown(subtitle, { key: "ArrowRight" });
    expect(video.currentTime).toBe(50);
    expect(screen.getByTestId("editor-preview-subtitle-layer")).toHaveStyle({ left: "51%" });
  });

  it("adjusts volume, clamps its bounds and toggles mute without key-repeat flicker", () => {
    const { video } = mountPreview();
    act(() => { video.volume = 0.6; });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(video.volume).toBeCloseTo(0.65);
    expect(Number((screen.getByRole("slider", { name: "音量" }) as HTMLInputElement).value)).toBeCloseTo(0.65);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(video.volume).toBeCloseTo(0.6);
    fireEvent.keyDown(window, { key: "m" });
    fireEvent.keyDown(window, { key: "m", repeat: true });
    expect(video.muted).toBe(true);
    fireEvent.keyDown(window, { key: "m" });
    expect(video.muted).toBe(false);
    act(() => { video.volume = 0.99; });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(video.volume).toBe(1);
    act(() => { video.volume = 0.01; });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(video.volume).toBe(0);
    expect(video.muted).toBe(true);
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(video.volume).toBe(0.05);
    expect(video.muted).toBe(false);
  });

  it("changes playback speed with < and > within the supported menu rates", () => {
    const { video } = mountPreview();
    fireEvent.keyDown(window, { key: ".", code: "Period", shiftKey: true });
    expect(video.playbackRate).toBe(1.25);
    fireEvent.keyDown(window, { key: ",", code: "Comma", shiftKey: true });
    expect(video.playbackRate).toBe(1);
    fireEvent.keyDown(window, { key: ">", shiftKey: true });
    expect(video.playbackRate).toBe(1.25);
    fireEvent.keyDown(window, { key: "<", shiftKey: true });
    fireEvent.keyDown(window, { key: "<", shiftKey: true });
    expect(video.playbackRate).toBe(0.75);
    for (let i = 0; i < 15; i++) fireEvent.keyDown(window, { key: "<", shiftKey: true });
    expect(video.playbackRate).toBe(0.25);
    for (let i = 0; i < 15; i++) fireEvent.keyDown(window, { key: ">", shiftKey: true });
    expect(video.playbackRate).toBe(3);
    expect(screen.getByRole("button", { name: "播放速度" })).toHaveTextContent("3");
  });

  it("fullscreens with F and gives Escape to the rate menu before exiting fullscreen", () => {
    mountPreview();
    const panel = screen.getByTestId("editor-video-preview-panel");
    fireEvent.keyDown(window, { key: "f" });
    fireEvent.keyDown(window, { key: "f", repeat: true });
    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(requestFullscreen.mock.contexts[0]).toBe(panel);
    vi.spyOn(document, "fullscreenElement", "get").mockReturnValue(panel);
    fireEvent.click(screen.getByRole("button", { name: "播放速度" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(document.exitFullscreen).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.exitFullscreen).toHaveBeenCalledOnce();
  });

  it("ignores editable fields, dialogs, modifier combinations, IME and handled events", () => {
    const { video, play } = mountPreview();
    for (const tag of ["textarea", "input", "select", "div"]) {
      const field = document.createElement(tag);
      field.tabIndex = 0;
      if (tag === "div") field.setAttribute("contenteditable", "true");
      document.body.appendChild(field);
      field.focus();
      fireEvent.keyDown(window, { key: "ArrowRight" });
      fireEvent.keyDown(field, { key: "k" });
      expect(video.currentTime).toBe(50);
      expect(play).not.toHaveBeenCalled();
      field.remove();
    }
    for (const modifier of ["ctrlKey", "metaKey", "altKey", "isComposing"]) {
      fireEvent.keyDown(window, { key: "ArrowRight", [modifier]: true });
    }
    const event = new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
    expect(video.currentTime).toBe(50);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(video.currentTime).toBe(50);
    dialog.remove();
    fireEvent.click(screen.getByRole("button", { name: "播放速度" }));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(video.currentTime).toBe(50);
  });

  it("stops handling playback shortcuts when the preview unmounts", () => {
    const { unmount, video } = mountPreview();
    unmount();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(video.currentTime).toBe(50);
  });
});
