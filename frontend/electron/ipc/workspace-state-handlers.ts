import { DOCUMENT_KEYS } from "../../src/contracts/workspaceStateContract";
import { ipcMain } from "electron";
import { DESKTOP_FILE_SYSTEM_CHANNELS } from "../../src/contracts/desktopFileSystemContract";
import { resolveDesktopWorkspaceStatePath } from "../desktopRuntime";
import { WorkspacePersistence } from "../persistence/workspacePersistence";
import { WorkspaceRepository } from "../persistence/workspaceRepository";

export { applyWorkspaceJournal, parseWorkspaceWrite } from "../persistence/workspaceCodec";

export function registerWorkspaceStateHandlers() {
  const persistence = new WorkspacePersistence(new WorkspaceRepository(resolveDesktopWorkspaceStatePath));
  const documents = new Map([...DOCUMENT_KEYS].map(key => [key, new WorkspacePersistence(
    new WorkspaceRepository(() => `${resolveDesktopWorkspaceStatePath()}.${key}`),
  )]));
  const boundRenderers = new Set<number>();
  ipcMain.handle(DESKTOP_FILE_SYSTEM_CHANNELS.readWorkspaceState, async (event, sessionId: string) => {
    const rendererId = event.sender.id;
    if (!boundRenderers.has(rendererId)) {
      boundRenderers.add(rendererId);
      event.sender.once("destroyed", () => {
        boundRenderers.delete(rendererId);
        void persistence.release(rendererId);
        for (const document of documents.values()) void document.release(rendererId);
      });
    }
    const state = { ...await persistence.read(rendererId, sessionId) };
    await Promise.all([...documents].map(async ([key, document]) => {
      const legacy = key in state ? { [key]: state[key] } : undefined;
      const loaded = await document.read(rendererId, sessionId, legacy);
      if (key in loaded) state[key] = loaded[key];
      if (loaded.__workspaceRecovery) state.__workspaceRecovery = true;
    }));
    return Object.keys(state).length > 0 ? `${JSON.stringify(state)}\n` : null;
  });
  ipcMain.handle(DESKTOP_FILE_SYSTEM_CHANNELS.writeWorkspaceState,
    async (event, content: string, sessionId: string, revision: number, partition?: string) => {
      const storage = partition ? documents.get(partition) : persistence;
      if (!storage) throw new Error("Unknown workspace document");
      return storage.write(event.sender.id, content, sessionId, revision);
    });
}
