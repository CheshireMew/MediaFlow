export const WORKSPACE_PATCH_FORMAT = "mediaflow-workspace-patch-v1" as const;

export const DOCUMENT_KEYS = new Set([
  "editor-storage", "editor-clip-workspaces", "transcriber_snapshot", "translator-storage", "translator-drafts",
]);

export type WorkspaceState = Record<string, unknown>;

export type WorkspacePatchOperation =
  | { op: "set"; path: Array<string | number>; value: unknown }
  | { op: "delete"; path: Array<string | number> };

export type WorkspacePatchEnvelope = {
  format: typeof WORKSPACE_PATCH_FORMAT;
  operations: WorkspacePatchOperation[];
};

export const MAX_WORKSPACE_PATCH_BYTES = 4 * 1024 * 1024;
export function encodeWorkspaceChange(patch: WorkspacePatchEnvelope, snapshot: WorkspaceState) {
  const delta = JSON.stringify(patch);
  // Large imports commit together, never as independently durable chunks.
  return delta.length > MAX_WORKSPACE_PATCH_BYTES || (delta.length > MAX_WORKSPACE_PATCH_BYTES / 3
    && new TextEncoder().encode(delta).length > MAX_WORKSPACE_PATCH_BYTES)
    ? JSON.stringify(snapshot) : delta;
}
