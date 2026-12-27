import { commitDocumentDrafts } from "./documentDrafts";
import { flushUiStateSettingsForShutdown, preferenceRevision } from "./uiStateSettings";
import { flushWorkspaceStateForShutdown, workspaceRevision } from "./workspaceState";

export async function flushPersistenceForShutdown() {
  for (let pass = 0; pass < 4; pass++) {
    commitDocumentDrafts();
    const workspace = workspaceRevision();
    const settings = preferenceRevision();
    const saved = await Promise.all([
      flushWorkspaceStateForShutdown(), flushUiStateSettingsForShutdown(),
    ]);
    if (!saved.every(Boolean)) return false;
    commitDocumentDrafts();
    if (workspace === workspaceRevision() && settings === preferenceRevision()) return true;
  }
  return false;
}
