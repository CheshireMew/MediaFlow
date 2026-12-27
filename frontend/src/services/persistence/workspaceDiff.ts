import {
  WORKSPACE_PATCH_FORMAT,
  type WorkspacePatchEnvelope,
  type WorkspacePatchOperation,
  type WorkspaceState,
} from "../../contracts/workspaceStateContract";

export function isRecord(value: unknown): value is WorkspaceState {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function appendWorkspaceDiff(
  previous: unknown,
  next: unknown,
  path: Array<string | number>,
  operations: WorkspacePatchOperation[],
) {
  if (Object.is(previous, next)) return;
  if (Array.isArray(previous) && Array.isArray(next)) {
    if (previous.length !== next.length) {
      operations.push({ op: "set", path, value: next });
      return;
    }
    for (let index = 0; index < next.length; index += 1) {
      appendWorkspaceDiff(previous[index], next[index], [...path, index], operations);
    }
    return;
  }
  if (isRecord(previous) && isRecord(next)) {
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
    for (const key of keys) {
      if (!(key in next)) {
        operations.push({ op: "delete", path: [...path, key] });
      } else {
        appendWorkspaceDiff(previous[key], next[key], [...path, key], operations);
      }
    }
    return;
  }
  operations.push({ op: "set", path, value: next });
}

export function buildPatchEnvelope(
  previous: WorkspaceState,
  target: WorkspaceState,
  keys: ReadonlySet<string>,
): WorkspacePatchEnvelope {
  const operations: WorkspacePatchOperation[] = [];
  for (const key of keys) {
    const operationStart = operations.length;
    if (!(key in target)) {
      operations.push({ op: "delete", path: [key] });
      continue;
    }
    appendWorkspaceDiff(
      previous[key],
      target[key],
      [key],
      operations,
    );
    if (operations.length - operationStart > 512) {
      operations.splice(operationStart);
      operations.push({ op: "set", path: [key], value: target[key] });
    }
  }
  return { format: WORKSPACE_PATCH_FORMAT, operations };
}
