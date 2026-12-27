import {
  WORKSPACE_PATCH_FORMAT,
  MAX_WORKSPACE_PATCH_BYTES,
  type WorkspacePatchEnvelope,
  type WorkspaceState,
} from "../../src/contracts/workspaceStateContract";

export const WORKSPACE_REPLACE_FORMAT = "mediaflow-workspace-replace-v1";
type WorkspaceJournalChange = WorkspacePatchEnvelope | {
  format: typeof WORKSPACE_REPLACE_FORMAT;
  state: WorkspaceState;
};
export type WorkspaceJournalRecord = WorkspaceJournalChange & {
  sessionId: string;
  revision: number;
};

const MAX_WORKSPACE_STATE_BYTES = 64 * 1024 * 1024;
import { DOCUMENT_KEYS } from "../../src/contracts/workspaceStateContract";
const MAX_DOCUMENT_VALUE_NODES = 2_000_000;
export const MAX_WORKSPACE_JOURNAL_BYTES = MAX_WORKSPACE_STATE_BYTES + MAX_WORKSPACE_PATCH_BYTES;
const MAX_WORKSPACE_OPERATIONS = 4_096;
const MAX_WORKSPACE_PATH_DEPTH = 32;
const MAX_WORKSPACE_VALUE_DEPTH = 64;
const MAX_WORKSPACE_VALUE_NODES = 200_000;
const MAX_WORKSPACE_STRING_LENGTH = 2 * 1024 * 1024;

function isRecord(value: unknown): value is WorkspaceState {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isWorkspacePatch(value: WorkspaceState | WorkspacePatchEnvelope): value is WorkspacePatchEnvelope {
  return value.format === WORKSPACE_PATCH_FORMAT && Array.isArray(value.operations);
}

export function assertContentByteLimit(content: string, limit: number, label: string) {
  const byteLength = Buffer.byteLength(content, "utf-8");
  if (byteLength > limit) {
    throw new Error(`${label} exceeds the ${limit}-byte persistence limit.`);
  }
}

function assertWorkspaceBudget(state: WorkspaceState) {
  const other = { ...state };
  for (const key of DOCUMENT_KEYS) {
    if (key in state) assertWorkspaceValueBudget(state[key], true);
    delete other[key];
  }
  assertWorkspaceValueBudget(other);
}

function assertWorkspaceValueBudget(value: unknown, document = false) {
  const maximumNodes = document ? MAX_DOCUMENT_VALUE_NODES : MAX_WORKSPACE_VALUE_NODES;
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    nodes += 1;
    if (nodes > maximumNodes) {
      throw new Error("Workspace state contains too many values.");
    }
    if (current.depth > MAX_WORKSPACE_VALUE_DEPTH) {
      throw new Error("Workspace state exceeds the supported nesting depth.");
    }
    if (typeof current.value === "string" && current.value.length > (document ? MAX_WORKSPACE_STATE_BYTES : MAX_WORKSPACE_STRING_LENGTH)) {
      throw new Error("Workspace state contains an oversized string value.");
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > MAX_WORKSPACE_VALUE_NODES) {
        throw new Error("Workspace state contains too many values.");
      }
      for (const child of current.value) {
        stack.push({ value: child, depth: current.depth + 1 });
      }
    } else if (isRecord(current.value)) {
      for (const [key, child] of Object.entries(current.value)) {
        if (!isSafePathPart(key)) {
          throw new Error("Workspace state contains an unsafe object key.");
        }
        stack.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
}

export function parseWorkspaceState(content: string): WorkspaceState {
  assertContentByteLimit(content, MAX_WORKSPACE_STATE_BYTES, "Workspace state");
  const parsed: unknown = JSON.parse(content);
  if (!isRecord(parsed)) {
    throw new Error("Workspace state must be a JSON object.");
  }
  assertWorkspaceBudget(parsed);
  return parsed;
}

function isSafePathPart(value: unknown): value is string | number {
  return (
    (typeof value === "number" && Number.isSafeInteger(value)
      && value >= 0 && value < MAX_WORKSPACE_VALUE_NODES)
    || (typeof value === "string"
      && value.length > 0
      && value !== "__proto__"
      && value !== "prototype"
      && value !== "constructor")
  );
}

export function parseWorkspaceWrite(content: string): WorkspaceState | WorkspacePatchEnvelope {
  assertContentByteLimit(content, MAX_WORKSPACE_STATE_BYTES, "Workspace write");
  const parsed: unknown = JSON.parse(content);
  if (!isRecord(parsed)) {
    throw new Error("Workspace state write must be a JSON object.");
  }
  if (parsed.format !== WORKSPACE_PATCH_FORMAT) {
    assertContentByteLimit(JSON.stringify(parsed) + "\n", MAX_WORKSPACE_STATE_BYTES, "Workspace state");
    assertWorkspaceBudget(parsed);
    return parsed;
  }
  assertContentByteLimit(content, MAX_WORKSPACE_PATCH_BYTES, "Workspace patch");
  if (!Array.isArray(parsed.operations)) {
    throw new Error("Workspace patch operations must be an array.");
  }
  if (parsed.operations.length > MAX_WORKSPACE_OPERATIONS) {
    throw new Error("Workspace patch contains too many operations.");
  }
  const operations = parsed.operations.map((candidate) => {
    if (
      !isRecord(candidate)
      || !Array.isArray(candidate.path)
      || candidate.path.length === 0
      || candidate.path.length > MAX_WORKSPACE_PATH_DEPTH
    ) {
      throw new Error("Workspace patch operation path is invalid.");
    }
    const operationPath = candidate.path;
    if (!operationPath.every(isSafePathPart)) {
      throw new Error("Workspace patch operation contains an unsafe path.");
    }
    if (candidate.op === "delete") {
      return { op: "delete" as const, path: operationPath };
    }
    if (candidate.op === "set" && "value" in candidate) {
      assertWorkspaceValueBudget(candidate.value, DOCUMENT_KEYS.has(String(operationPath[0])));
      return { op: "set" as const, path: operationPath, value: candidate.value };
    }
    throw new Error("Workspace patch operation is invalid.");
  });
  return { format: WORKSPACE_PATCH_FORMAT, operations };
}

export function applyWorkspaceJournal(state: WorkspaceState, content: string, recoverPrefix = false) {
  for (const change of parseWorkspaceJournal(content, recoverPrefix).changes) {
    state = change.format === WORKSPACE_REPLACE_FORMAT
      ? change.state : applyWorkspacePatch(state, change);
  }
  return state;
}

export function parseWorkspaceJournal(content: string, recoverPrefix = false) {
  assertContentByteLimit(
    content,
    MAX_WORKSPACE_JOURNAL_BYTES,
    "Workspace journal",
  );
  const lines = content.split(/\r?\n/);
  let finalRecordIndex = lines.length - 1;
  while (finalRecordIndex >= 0 && !lines[finalRecordIndex].trim()) {
    finalRecordIndex -= 1;
  }
  const latestRevisionByJournalSession = new Map<string, number>();
  const changes: WorkspaceJournalChange[] = [];
  for (let index = 0; index <= finalRecordIndex; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    try {
      let record: WorkspaceJournalRecord;
      try {
        record = JSON.parse(line) as WorkspaceJournalRecord;
      } catch (error) {
        if (index === finalRecordIndex) {
          // Saving must replace the damaged suffix in the same atomic write as
          // the new record, otherwise it becomes corruption in the middle.
          return { changes, content: `${lines.slice(0, index).join("\n")}\n` };
        }
        throw new Error(`Workspace journal is corrupt at record ${index + 1}.`, {
          cause: error,
        });
      }
      if (!isRecord(record) || typeof record.sessionId !== "string") {
        throw new Error(`Workspace journal record ${index + 1} is invalid.`);
      }
      let change: WorkspaceJournalChange;
      if (record.format === WORKSPACE_REPLACE_FORMAT) {
        change = { format: WORKSPACE_REPLACE_FORMAT, state: parseWorkspaceState(JSON.stringify(record.state)) };
      } else {
        // Journal metadata is outside the original renderer patch byte budget.
        const patch = parseWorkspaceWrite(JSON.stringify({ format: record.format, operations: record.operations }));
        if (!isWorkspacePatch(patch)) throw new Error(`Workspace journal record ${index + 1} is invalid.`);
        change = patch;
      }
      const latestRevision = latestRevisionByJournalSession.get(record.sessionId) ?? -1;
      if (!Number.isSafeInteger(record.revision) || record.revision <= latestRevision) {
        throw new Error(`Workspace journal record ${index + 1} has an invalid revision.`);
      }
      changes.push(change);
      latestRevisionByJournalSession.set(record.sessionId, record.revision);
    } catch (error) {
      if (!recoverPrefix) throw error;
      return { changes, content: lines.slice(0, index).join("\n") };
    }
  }
  return { changes, content };
}

export function applyWorkspacePatch(state: WorkspaceState, patch: WorkspacePatchEnvelope) {
  // Copy only modified branches. Rejected writes must not mutate the cached
  // last-known-good state or objects owned by a prior journal record.
  const nextState = { ...state };
  for (const operation of patch.operations) {
    let parent: WorkspaceState | unknown[] = nextState;
    for (let index = 0; index < operation.path.length - 1; index += 1) {
      const part = operation.path[index];
      const nextPart = operation.path[index + 1];
      const existing = parent[part as never] as unknown;
      if (isRecord(existing) || Array.isArray(existing)) {
        const copied = Array.isArray(existing) ? existing.slice() : { ...existing };
        parent[part as never] = copied as never;
        parent = copied;
        continue;
      }
      const created: WorkspaceState | unknown[] = typeof nextPart === "number" ? [] : {};
      parent[part as never] = created as never;
      parent = created;
    }
    const finalPart = operation.path.at(-1)!;
    if (operation.op === "delete") {
      if (Array.isArray(parent) && typeof finalPart === "number") delete parent[finalPart];
      else delete parent[finalPart as never];
    } else {
      parent[finalPart as never] = operation.value as never;
    }
  }
  assertWorkspaceBudget(nextState);
  assertContentByteLimit(`${JSON.stringify(nextState)}\n`, MAX_WORKSPACE_STATE_BYTES, "Workspace state");
  return nextState;
}
