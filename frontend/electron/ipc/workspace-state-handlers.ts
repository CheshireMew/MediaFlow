import { ipcMain } from "electron";
import { DESKTOP_FILE_SYSTEM_CHANNELS } from "../../src/contracts/desktopFileSystemContract";
import { resolveDesktopWorkspaceStatePath } from "../desktopRuntime";
import { WorkspacePersistence } from "../persistence/workspacePersistence";
import { WorkspaceRepository } from "../persistence/workspaceRepository";

export { applyWorkspaceJournal, parseWorkspaceWrite } from "../persistence/workspaceCodec";

export function registerWorkspaceStateHandlers() {
  const persistence = new WorkspacePersistence(new WorkspaceRepository(resolveDesktopWorkspaceStatePath));
  const boundRenderers = new Set<number>();
  ipcMain.handle(DESKTOP_FILE_SYSTEM_CHANNELS.readWorkspaceState, async (event, sessionId: string) => {
    const rendererId = event.sender.id;
    if (!boundRenderers.has(rendererId)) {
      boundRenderers.add(rendererId);
      event.sender.once("destroyed", () => {
        boundRenderers.delete(rendererId);
        void persistence.release(rendererId);
      });
    }
    const state = await persistence.read(rendererId, sessionId);
    return Object.keys(state).length > 0 ? `${JSON.stringify(state)}\n` : null;
  });
  ipcMain.handle(DESKTOP_FILE_SYSTEM_CHANNELS.writeWorkspaceState,
    async (event, content: string, sessionId: string, revision: number) =>
      persistence.write(event.sender.id, content, sessionId, revision));
}
