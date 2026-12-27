import { create } from "zustand";
import { mediaPathKey, type MediaReference } from "../services/ui/mediaReference";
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
  type EditorWorkspaceMode,
} from "./editorClipState";

type ClipWorkspace = EditorClipWorkspaceState & { mode: EditorWorkspaceMode };
type ClipSnapshot = Pick<ClipWorkspace, "candidates" | "activeClipId" | "lastExportTaskId" | "mode">;
type ClipStore = {
  workspaces: Record<string, ClipWorkspace>;
  adoptLegacyWorkspace: (video: MediaReference) => void;
  dispatch: (key: string, action: EditorClipWorkspaceAction) => void;
  setMode: (key: string, mode: EditorWorkspaceMode) => void;
};

const STORAGE_KEY = "editor-clip-workspaces";
export const EMPTY_CLIP_WORKSPACE: ClipWorkspace = {
  ...createEditorClipWorkspaceState(), mode: "subtitles",
};

export function getClipWorkspaceKey(video: MediaReference | null) {
  if (!video) return null;
  const path = mediaPathKey(video.path);
  return video.file_version ? `${path}#${video.file_version}` : video.size ? `${path}#size=${video.size}` : path;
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
  adoptLegacyWorkspace: (video) => set(state => {
    const key = getClipWorkspaceKey(video)!;
    const path = mediaPathKey(video.path);
    if (key === path || state.workspaces[key]) return state;

    // Older workspaces used the path alone. Move the entry once, so replacing
    // the video later cannot bring the old timeline back under a new version.
    const sizeKey = video.size ? `${path}#size=${video.size}` : null;
    const previous = sizeKey && state.workspaces[sizeKey] ? sizeKey : path;
    if (!state.workspaces[previous]) return state;
    const workspaces = { ...state.workspaces, [key]: state.workspaces[previous] };
    delete workspaces[previous];
    return { workspaces };
  }),
  dispatch: (key, action) => set(state => {
    if (!state.workspaces[key] && action.type === "close-export") return state;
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
