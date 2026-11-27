import { flushUiStateSettingsForShutdown } from "./uiStateSettings";
import { flushWorkspaceStateForShutdown } from "./workspaceState";

export async function flushPersistenceForShutdown() {
  const results = await Promise.all([
    flushWorkspaceStateForShutdown(),
    flushUiStateSettingsForShutdown(),
  ]);
  return results.every(Boolean);
}
