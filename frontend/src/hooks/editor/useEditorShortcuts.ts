import { useEffect } from "react";
import {
  hasEditableKeyboardTarget,
  hasKeyboardOverlayTarget,
  isKeyboardEventComposing,
} from "../../utils/keyboardShortcuts";

interface EditorShortcutsProps {
  mode?: "clips" | "subtitles";
  videoRef: React.RefObject<HTMLVideoElement | null>;
  selectedIds: string[];
  activeSegmentId: string | null;
  undo: () => void;
  redo: () => void;
  deleteSegments: (ids: string[]) => void;
  splitSegment: (currentTime: number) => void;
  onSave?: () => void; // Ctrl+S
  onSaveAs?: () => void; // Ctrl+Shift+S
  onOpenMedia?: () => void; // Ctrl+O
  onToggleFindReplace?: (mode: "find" | "replace") => void; // Ctrl+F, Ctrl+H
}

export function useEditorShortcuts({
  mode = "subtitles",
  videoRef,
  selectedIds,
  activeSegmentId,
  undo,
  redo,
  deleteSegments,
  splitSegment,
  onSave,
  onSaveAs,
  onOpenMedia,
  onToggleFindReplace,
}: EditorShortcutsProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || isKeyboardEventComposing(e) ||
        hasKeyboardOverlayTarget(e, { allowNonModalDialogs: e.ctrlKey || e.metaKey })) {
        return;
      }

      const isEditableTarget = hasEditableKeyboardTarget(e);
      const key = e.key.toLowerCase();

      if (mode === "clips") {
        if ((e.ctrlKey || e.metaKey) && key === "o" && !e.shiftKey && onOpenMedia) {
          e.preventDefault();
          if (!e.repeat) onOpenMedia();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        // Ctrl+S: Save
        if (key === "s") {
          const save = e.shiftKey ? onSaveAs : onSave;
          if (!save) return;
          e.preventDefault();
          if (!e.repeat) save();
          return;
        }
        if (key === "o" && !e.shiftKey && onOpenMedia) {
          e.preventDefault();
          if (!e.repeat) onOpenMedia();
          return;
        }
        // Ctrl+F: Toggle Find & Replace in Find Mode
        if (key === "f" && !e.shiftKey && onToggleFindReplace) {
          e.preventDefault();
          if (!e.repeat) onToggleFindReplace("find");
          return;
        }
        // Ctrl+H: Toggle Find & Replace in Replace Mode
        if (key === "h" && !e.shiftKey && onToggleFindReplace) {
          e.preventDefault();
          if (!e.repeat) onToggleFindReplace("replace");
          return;
        }
        if (isEditableTarget) return;
        if (key === "z" || e.code === "KeyZ") {
          e.preventDefault();
          if (e.shiftKey) {
            redo();
          } else {
            undo();
          }
          return;
        }
        if ((key === "y" || e.code === "KeyY") && !e.shiftKey) {
          // Ctrl+Y Redo
          e.preventDefault();
          redo();
          return;
        }
        return;
      }

      if (isEditableTarget || e.shiftKey) return;

      switch (e.code) {
        case "Delete":
          if (selectedIds.length > 0 || activeSegmentId) {
            e.preventDefault();
            deleteSegments(selectedIds.length > 0 ? selectedIds : [activeSegmentId!]);
          }
          break;
        case "KeyX": // Split shortcut
          if (!e.repeat && activeSegmentId && videoRef.current) {
            e.preventDefault();
            splitSegment(videoRef.current.currentTime);
          }
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    mode,
    selectedIds,
    activeSegmentId,
    undo,
    redo,
    deleteSegments,
    splitSegment,
    videoRef,
    onSave,
    onSaveAs,
    onOpenMedia,
    onToggleFindReplace,
  ]);
}
