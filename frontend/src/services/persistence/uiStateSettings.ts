import { WriteQueue, type KeyRevisions } from "./writeQueue";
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
type WriteOptions = { keepalive?: boolean };
const writes = new WriteQueue<WriteOptions>(() => initialized && !!cachedSettings, persistUiState);
const initializedListeners = new Set<() => void>();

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
  for (const key of writes.keys) {
    if (key in cachedUiState) loaded[key] = cachedUiState[key];
    else delete loaded[key];
  }
  cachedUiState = loaded;
  writes.schedule();
  for (const listener of initializedListeners) {
    listener();
  }
}

export function resetUiStateSettingsForTests() {
  writes.reset();
  initialized = false;
  cachedSettings = null;
  cachedUiState = {};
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

  writes.mark(key);
}

export function flushUiStateSettings(options?: WriteOptions) {
  return writes.flush(options);
}

async function persistUiState(keyRevisions: KeyRevisions, options?: WriteOptions): Promise<"success" | "retry"> {
  const updates = Object.fromEntries([...keyRevisions.keys()]
    .filter((key) => key in cachedUiState).map((key) => [key, cachedUiState[key]]));
  const removals = [...keyRevisions.keys()].filter((key) => !(key in cachedUiState));

  try {
    const updated = await settingsService.patchUiState({ updates, remove: removals }, options);
    clearPersistenceFailure("preferences-write");
    writes.acknowledge(keyRevisions);
    if (updated) cachedSettings = { ...normalizeSettings(updated), ui_state: cachedUiState };
    return "success";
  } catch (error) {
    console.warn("[UIState] Failed to persist UI state.", error);
    reportPersistenceFailure("preferences-write", error);
    return "retry";
  }
}

export function preferenceRevision() { return writes.revision; }

export function flushUiStateSettingsForShutdown() {
  return writes.shutdown();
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
