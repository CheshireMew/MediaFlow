import {
  settingsService,
  type ResolvedUserSettings,
} from "../domain/settingsService";
import {
  clearPersistenceFailure,
  reportPersistenceFailure,
} from "./persistenceHealth";
import type { JsonValue } from "../../types/generatedApi";

type UiState = Record<string, JsonValue>;

let initialized = false;
let cachedSettings: ResolvedUserSettings | null = null;
let cachedUiState: UiState = {};
let pendingWrite: Promise<void> | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;
const revisionsByKey = new Map<string, number>();
let mutationRevision = 0;
let automaticAttempts = 0;
const initializedListeners = new Set<() => void>();
const WRITE_DEBOUNCE_MS = 250;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value))
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function normalizeUiState(value: unknown): UiState {
  if (!isRecord(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => isJsonValue(item)),
  ) as UiState;
}

function normalizeSettings(settings: ResolvedUserSettings): ResolvedUserSettings {
  return {
    ...settings,
    ui_state: normalizeUiState(settings.ui_state),
  };
}

export function initializeUiStateSettings(settings: ResolvedUserSettings | null) {
  initialized = true;
  cachedSettings = settings ? normalizeSettings(settings) : null;
  const loaded = normalizeUiState(settings?.ui_state);
  for (const key of revisionsByKey.keys()) {
    if (key in cachedUiState) loaded[key] = cachedUiState[key];
    else delete loaded[key];
  }
  cachedUiState = loaded;
  for (const listener of initializedListeners) {
    listener();
  }
}

export function resetUiStateSettingsForTests() {
  if (writeTimer !== null) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  initialized = false;
  cachedSettings = null;
  cachedUiState = {};
  pendingWrite = null;
  dirty = false;
  revisionsByKey.clear();
  mutationRevision = 0;
  automaticAttempts = 0;
}

export function subscribeUiStateSettingsInitialized(listener: () => void) {
  initializedListeners.add(listener);
  if (initialized) {
    listener();
  }

  return () => {
    initializedListeners.delete(listener);
  };
}

export function readUiStateValue<T>(key: string): T | null {
  const value = cachedUiState[key];
  return value === undefined ? null : (value as T);
}

export function writeUiStateValue<T>(key: string, value: T | null) {
  if (value === null || value === undefined) {
    const nextUiState = { ...cachedUiState };
    delete nextUiState[key];
    cachedUiState = nextUiState;
  } else {
    if (!isJsonValue(value)) {
      throw new TypeError(`UI state value for ${key} is not JSON serializable`);
    }
    cachedUiState = {
      ...cachedUiState,
      [key]: value,
    };
  }

  revisionsByKey.set(key, ++mutationRevision);
  automaticAttempts = 0;
  dirty = true;
  if (initialized) scheduleWrite();
}

function scheduleWrite() {
  if (writeTimer !== null) {
    clearTimeout(writeTimer);
  }
  writeTimer = setTimeout(() => {
    void flushUiStateSettings();
  }, WRITE_DEBOUNCE_MS);
}

export async function flushUiStateSettings(options?: { keepalive?: boolean }) {
  if (writeTimer !== null) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!initialized || !cachedSettings || !dirty) {
    return pendingWrite ?? Promise.resolve();
  }
  while (pendingWrite) {
    await pendingWrite;
    if (!dirty) {
      return;
    }
  }

  const keyRevisions = new Map(revisionsByKey);
  const updates = Object.fromEntries([...keyRevisions.keys()]
    .filter((key) => key in cachedUiState).map((key) => [key, cachedUiState[key]]));
  const removals = [...keyRevisions.keys()].filter((key) => !(key in cachedUiState));

  pendingWrite = settingsService
    .patchUiState({ updates, remove: removals }, options)
    .then((updated) => {
      clearPersistenceFailure("preferences-write");
      for (const [key, revision] of keyRevisions) {
        if (revisionsByKey.get(key) === revision) revisionsByKey.delete(key);
      }
      dirty = revisionsByKey.size > 0;
      automaticAttempts = 0;
      if (updated) {
        const normalized = normalizeSettings(updated);
        cachedSettings = { ...normalized, ui_state: cachedUiState };
      }
    })
    .catch((error) => {
      dirty = revisionsByKey.size > 0;
      automaticAttempts += 1;
      console.warn("[UIState] Failed to persist UI state.", error);
      reportPersistenceFailure("preferences-write", error);
    })
    .finally(() => {
      pendingWrite = null;
      if (dirty && automaticAttempts < 3) {
        scheduleWrite();
      }
    });

  await pendingWrite;
}

export async function flushUiStateSettingsForShutdown() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await flushUiStateSettings();
    if (!pendingWrite && !dirty) return true;
  }
  return !pendingWrite && !dirty;
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    void flushUiStateSettings({ keepalive: true });
  });
  window.addEventListener("pagehide", () => {
    void flushUiStateSettings({ keepalive: true });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void flushUiStateSettings({ keepalive: true });
    }
  });
}
