/* @vitest-environment jsdom */
import { fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEditorShortcuts } from "../hooks/editor/useEditorShortcuts";

function mountShortcuts(mode: "clips" | "subtitles" = "subtitles") {
  const props = {
    mode,
    videoRef: { current: { currentTime: 12 } as HTMLVideoElement },
    selectedIds: ["1", "2"],
    activeSegmentId: "1",
    undo: vi.fn(),
    redo: vi.fn(),
    deleteSegments: vi.fn(),
    splitSegment: vi.fn(),
    onSave: vi.fn(),
    onSaveAs: vi.fn(),
    onOpenMedia: vi.fn(),
    onToggleFindReplace: vi.fn(),
  };
  renderHook(() => useEditorShortcuts(props));
  return props;
}

describe("useEditorShortcuts", () => {
  it("never edits hidden subtitles while clips own the selection", () => {
    const props = mountShortcuts("clips");
    for (const code of ["Delete", "KeyX", "KeyZ", "KeyY", "KeyS"]) {
      fireEvent.keyDown(window, { code, key: code.slice(-1), ctrlKey: ["KeyZ", "KeyY", "KeyS"].includes(code) });
    }
    for (const action of [props.undo, props.redo, props.splitSegment, props.deleteSegments, props.onSave]) {
      expect(action).not.toHaveBeenCalled();
    }
  });

  it("retains physical undo and redo shortcuts under a non-Latin keyboard layout", () => {
    const props = mountShortcuts();
    fireEvent.keyDown(window, { key: "я", code: "KeyZ", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Я", code: "KeyZ", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "н", code: "KeyY", ctrlKey: true });
    expect(props.undo).toHaveBeenCalledOnce();
    expect(props.redo).toHaveBeenCalledTimes(2);
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("preserves text editing, native undo, redo and cut while a textarea is focused", () => {
    const props = mountShortcuts();
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    textarea.focus();

    for (const init of [
      { key: "Delete", code: "Delete" },
      { key: "x", code: "KeyX" },
      { key: "z", code: "KeyZ", ctrlKey: true },
      { key: "y", code: "KeyY", ctrlKey: true },
      { key: "x", code: "KeyX", ctrlKey: true },
    ]) {
      expect(fireEvent.keyDown(window, init)).toBe(true);
    }
    expect(props.undo).not.toHaveBeenCalled();
    expect(props.redo).not.toHaveBeenCalled();
    expect(props.deleteSegments).not.toHaveBeenCalled();
    expect(props.splitSegment).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });
    expect(props.onSave).toHaveBeenCalledOnce();
    textarea.remove();
  });

  it("skips global shortcuts while IME composition is active", () => {
    const props = mountShortcuts();

    const event = new KeyboardEvent("keydown", {
      key: "Process",
      code: "KeyS",
      ctrlKey: true,
      bubbles: true,
    });
    Object.defineProperty(event, "isComposing", {
      value: true,
      configurable: true,
    });

    window.dispatchEvent(event);

    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("opens media, saves and saves as with distinct shortcuts, ignoring held keys", () => {
    const props = mountShortcuts();
    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    fireEvent.keyDown(window, { key: "o", ctrlKey: true, repeat: true });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    fireEvent.keyDown(window, { key: "S", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "S", ctrlKey: true, shiftKey: true, repeat: true });
    expect(props.onOpenMedia).toHaveBeenCalledOnce();
    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.onSaveAs).toHaveBeenCalledOnce();
  });

  it("keeps find, replace, undo, redo, deletion and splitting available outside inputs", () => {
    const props = mountShortcuts();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    fireEvent.keyDown(window, { key: "h", ctrlKey: true });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Z", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Delete", code: "Delete" });
    fireEvent.keyDown(window, { key: "x", code: "KeyX" });
    expect(props.onToggleFindReplace.mock.calls).toEqual([["find"], ["replace"]]);
    expect(props.undo).toHaveBeenCalledOnce();
    expect(props.redo).toHaveBeenCalledTimes(2);
    expect(props.deleteSegments).toHaveBeenCalledWith(["1", "2"]);
    expect(props.splitSegment).toHaveBeenCalledWith(12);
  });

  it("does not split a subtitle on Ctrl+X or Alt+X", () => {
    const props = mountShortcuts();
    fireEvent.keyDown(window, { key: "x", code: "KeyX", ctrlKey: true });
    fireEvent.keyDown(window, { key: "x", code: "KeyX", altKey: true });
    expect(props.splitSegment).not.toHaveBeenCalled();
  });

  it("keeps document shortcuts available in the nonmodal find/replace panel", () => {
    const props = mountShortcuts();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "false");
    const input = document.createElement("input");
    dialog.appendChild(input);
    document.body.appendChild(dialog);
    input.focus();
    fireEvent.keyDown(input, { key: "f", ctrlKey: true });
    fireEvent.keyDown(input, { key: "h", ctrlKey: true });
    fireEvent.keyDown(input, { key: "s", ctrlKey: true });
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(props.onToggleFindReplace.mock.calls).toEqual([["find"], ["replace"]]);
    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.undo).not.toHaveBeenCalled();
  });

  it("ignores modal dialogs and already handled keys", () => {
    const props = mountShortcuts();
    const event = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
    expect(props.onSave).not.toHaveBeenCalled();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    fireEvent.keyDown(window, { key: "Delete", code: "Delete" });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(props.onSave).not.toHaveBeenCalled();
    expect(props.deleteSegments).not.toHaveBeenCalled();
  });
});
