import { getDesktopApi } from "../desktop";
import { createJsonSnapshotNormalizer } from './jsonSnapshot';
import {
  clearPersistenceFailure,
  reportPersistenceFailure,
} from "./persistenceHealth";
import {
  DOCUMENT_KEYS,
  encodeWorkspaceChange,
  type WorkspaceState,
} from "../../contracts/workspaceStateContract";
import { buildPatchEnvelope, isRecord } from "./workspaceDiff";
import { WriteQueue, type KeyRevisions } from "./writeQueue";

const WORKSPACE_STORAGE_KEY = "mediaflow:workspace-state:v1";

function createPersistenceSessionId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const persistenceSessionId = createPersistenceSessionId();

let cachedWorkspaceState: WorkspaceState = readStorage();
let lastPersistedWorkspaceState: WorkspaceState = {};
let initialized = false;
let initialization: Promise<void> | null = null;
let desktopPersistenceAvailable = false;
let writeRevision = 0;
const writes = new WriteQueue(() => initialized, persistWorkspace);
const initializedListeners = new Set<() => void>();
let normalizeJsonSnapshot = createJsonSnapshotNormalizer();

function createJsonWorkspaceSnapshot(state: WorkspaceState, keys: ReadonlySet<string>): WorkspaceState {
  const snapshot = { ...lastPersistedWorkspaceState };
  for (const key of keys) {
    const value = key in state ? normalizeJsonSnapshot(state[key]) : undefined;
    if (value === undefined) delete snapshot[key];
    else snapshot[key] = value;
  }
  return snapshot;
}

function readStorage(): WorkspaceState {
  if (typeof localStorage === "undefined") {
    return {};
  }

  try {
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch (error) {
    console.warn("[WorkspaceState] Failed to restore workspace state.", error);
    return {};
  }
}

export async function initializeWorkspaceState() {
  if (initialized) return;
  if (initialization) return await initialization;
  const operation = loadWorkspaceState();
  initialization = operation;
  try {
    await operation;
  } finally {
    if (initialization === operation) initialization = null;
  }
}

async function loadWorkspaceState() {
  const desktopApi = getDesktopApi();
  const desktopReader = desktopApi?.readWorkspaceState;
  desktopPersistenceAvailable = Boolean(desktopReader);
  if (desktopReader) {
    try {
      let recovered = false;
      const raw = await desktopReader(persistenceSessionId);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (!isRecord(parsed)) throw new Error("Workspace state must be a JSON object.");
        recovered = Boolean(parsed.__workspaceRecovery);
        delete parsed.__workspaceRecovery;
        const pendingState = cachedWorkspaceState;
        cachedWorkspaceState = { ...parsed };
        for (const key of writes.keys) {
          if (key in pendingState) cachedWorkspaceState[key] = pendingState[key];
          else delete cachedWorkspaceState[key];
        }
        lastPersistedWorkspaceState = parsed;
      } else {
        lastPersistedWorkspaceState = {};
      }
      if (recovered) reportPersistenceFailure("workspace-read", new Error("Recovered damaged workspace"));
      else clearPersistenceFailure("workspace-read");
    } catch (error) {
      console.warn("[WorkspaceState] Failed to load desktop workspace state.", error);
      reportPersistenceFailure("workspace-read", error);
      throw error;
    }
  }

  initialized = true;
  for (const listener of initializedListeners) {
    listener();
  }
  if (writes.dirty) {
    await flushWorkspaceState();
  }
}

export function subscribeWorkspaceStateInitialized(listener: () => void) {
  initializedListeners.add(listener);
  if (initialized) {
    listener();
  }
  return () => initializedListeners.delete(listener);
}

export function readWorkspaceStateValue<T>(key: string): T | null {
  const value = cachedWorkspaceState[key];
  return value === undefined ? null : (value as T);
}

/** Publish an immutable snapshot, replacing the objects/arrays whose content changed. */
export function writeWorkspaceStateValue<T>(key: string, value: T | null) {
  if (value === null || value === undefined) {
    const next = { ...cachedWorkspaceState };
    delete next[key];
    cachedWorkspaceState = next;
  } else {
    cachedWorkspaceState = { ...cachedWorkspaceState, [key]: value };
  }
  writes.mark(key);
}

export function flushWorkspaceState() {
  return writes.flush();
}

async function persistWorkspace(revisions: KeyRevisions): Promise<"success" | "retry" | "capacity"> {
  const groups = new Map<string, Set<string>>();
  for (const key of revisions.keys()) {
    const partition = desktopPersistenceAvailable && DOCUMENT_KEYS.has(key) ? key : "";
    if (!groups.has(partition)) groups.set(partition, new Set());
    groups.get(partition)!.add(key);
  }
  // Capture each group independently. A rejected document must never block
  // another document's save or advance its acknowledged revision.
  const batches = [...groups].map(([partition, keys]) => ({
    partition, keys, versions: new Map([...keys].map(key => [key, revisions.get(key)!])),
    values: Object.fromEntries([...keys].filter(key => key in cachedWorkspaceState).map(key => [key, cachedWorkspaceState[key]])),
  }));
  let failure: unknown;
  let overBudget = false;
  for (const { partition, keys, versions, values } of batches) {
    try {
      const snapshot = createJsonWorkspaceSnapshot(values, keys);
      const revision = ++writeRevision;
      const patch = buildPatchEnvelope(lastPersistedWorkspaceState, snapshot, keys);
      if (patch.operations.length) {
        if (desktopPersistenceAvailable) {
          const writer = getDesktopApi()?.writeWorkspaceState;
          if (!writer) throw new Error("Desktop storage unavailable");
          const section = partition ? { [partition]: snapshot[partition] ?? null }
            : Object.fromEntries(Object.entries(snapshot).filter(([key]) => !DOCUMENT_KEYS.has(key)));
          // A null marker also shadows a pre-migration document on disk.
          if (partition && !(partition in snapshot)) {
            patch.operations = [{ op: "set", path: [partition], value: null }];
          }
          const serialized = encodeWorkspaceChange(patch, section);
          const written = partition
            ? await writer(serialized, persistenceSessionId, revision, partition)
            : await writer(serialized, persistenceSessionId, revision);
          if (!written) throw new Error("Desktop workspace state rejected a stale persistence session.");
          if (typeof localStorage !== "undefined") localStorage.removeItem(WORKSPACE_STORAGE_KEY);
        } else if (typeof localStorage !== "undefined") {
          localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(snapshot));
        }
      }
      lastPersistedWorkspaceState = snapshot;
      writes.acknowledge(versions);
    } catch (error) {
      failure = error;
      overBudget ||= /persistence limit|too many values|oversized string|QuotaExceeded/i.test(String(error))
        && writes.isCurrent(versions);
    }
  }
  if (failure) {
    reportPersistenceFailure(overBudget ? "workspace-capacity" : "workspace-write", failure);
    console.warn("[WorkspaceState] Failed to persist workspace state.", failure);
    return overBudget ? "capacity" : "retry";
  }
  clearPersistenceFailure("workspace-capacity");
  clearPersistenceFailure("workspace-write");
  return "success";
}

export async function ensureWorkspaceKeySaved(key: string) {
  if (!initialized) return;
  await flushWorkspaceState();
  if (writes.has(key)) throw new Error("Workspace document was not committed");
}

export function workspaceRevision() { return writes.revision; }

export function flushWorkspaceStateForShutdown() {
  return writes.shutdown(100);
}

export function resetWorkspaceStateForTests() {
  writes.reset();
  cachedWorkspaceState = {};
  normalizeJsonSnapshot = createJsonSnapshotNormalizer();
  lastPersistedWorkspaceState = {};
  initialized = false;
  initialization = null;
  desktopPersistenceAvailable = false;
  writeRevision = 0;
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(WORKSPACE_STORAGE_KEY);
  }
}

if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void flushWorkspaceState();
    }
  });
}
