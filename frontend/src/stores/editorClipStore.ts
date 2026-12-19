import { create } from "zustand";
import type { EditorWorkspaceMode } from "../components/editor/EditorHeader";
import type { MediaReference } from "../services/ui/mediaReference";
import {
  readWorkspaceStateValue,
  subscribeWorkspaceStateInitialized,
  writeWorkspaceStateValue,
} from "../services/persistence/workspaceState";
import {
  createEditorClipWorkspaceState,
  editorClipWorkspaceReducer,
  type EditorClipWorkspaceAction,
  type EditorClipWorkspaceState,
} from "../hooks/editor/editorClipWorkspace";

type ClipWorkspace = EditorClipWorkspaceState & { mode: EditorWorkspaceMode };
type ClipSnapshot = Pick<ClipWorkspace, "candidates" | "activeClipId" | "lastExportTaskId" | "mode">;
type ClipStore = {
  workspaces: Record<string, ClipWorkspace>;
  dispatch: (key: string, action: EditorClipWorkspaceAction) => void;
  setMode: (key: string, mode: EditorWorkspaceMode) => void;
};

const STORAGE_KEY = "editor-clip-workspaces";
export const EMPTY_CLIP_WORKSPACE: ClipWorkspace = {
  ...createEditorClipWorkspaceState(), mode: "subtitles",
};

export function getClipWorkspaceKey(video: MediaReference | null) {
  if (!video) return null;
  const path = video.path.replace(/\\/g, "/");
  // A local file can arrive through different tasks with different media IDs.
  // Its Windows path remains the same workspace across those entry points.
  return /^[a-z]:\//i.test(path) || path.startsWith("//") ? path.toLowerCase() : path;
}

function readWorkspaces(): Record<string, ClipWorkspace> {
  const saved = readWorkspaceStateValue<Record<string, ClipSnapshot>>(STORAGE_KEY);
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).flatMap(([key, entry]) => {
    if (!entry || !Array.isArray(entry.candidates)) return [];
    const candidates = entry.candidates.filter(candidate => candidate &&
      typeof candidate.id === "string" && Number.isFinite(candidate.start) &&
      Number.isFinite(candidate.end) && candidate.start >= 0 && candidate.end > candidate.start);
    return [[key, {
      ...createEditorClipWorkspaceState(),
      candidates,
      activeClipId: candidates.some(candidate => candidate.id === entry.activeClipId)
        ? entry.activeClipId : candidates[0]?.id ?? null,
      lastExportTaskId: typeof entry.lastExportTaskId === "string" ? entry.lastExportTaskId : null,
      mode: entry.mode === "clips" ? "clips" as const : "subtitles" as const,
    }]];
  }));
}

export const useEditorClipStore = create<ClipStore>((set) => ({
  workspaces: readWorkspaces(),
  dispatch: (key, action) => set(state => {
    const workspace = state.workspaces[key] ?? EMPTY_CLIP_WORKSPACE;
    return { workspaces: { ...state.workspaces, [key]: {
      ...workspace, ...editorClipWorkspaceReducer(workspace, action),
    } } };
  }),
  setMode: (key, mode) => set(state => ({ workspaces: {
    ...state.workspaces, [key]: { ...(state.workspaces[key] ?? EMPTY_CLIP_WORKSPACE), mode },
  } })),
}));

let hydrating = false;
useEditorClipStore.subscribe((state, previous) => {
  if (hydrating || state.workspaces === previous.workspaces) return;
  const entries = Object.entries(state.workspaces);
  const changed = entries.length !== Object.keys(previous.workspaces).length || entries.some(([key, current]) => {
    const old = previous.workspaces[key];
    return !old || current.candidates !== old.candidates || current.activeClipId !== old.activeClipId ||
      current.lastExportTaskId !== old.lastExportTaskId || current.mode !== old.mode;
  });
  if (!changed) return;
  writeWorkspaceStateValue(STORAGE_KEY, Object.fromEntries(entries.map(([key, workspace]) => [key, {
    candidates: workspace.candidates,
    activeClipId: workspace.activeClipId,
    lastExportTaskId: workspace.lastExportTaskId,
    mode: workspace.mode,
  } satisfies ClipSnapshot])));
});

subscribeWorkspaceStateInitialized(() => {
  hydrating = true;
  useEditorClipStore.setState({ workspaces: readWorkspaces() });
  hydrating = false;
});
