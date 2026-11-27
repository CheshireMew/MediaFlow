import type { WorkspaceState } from "../../src/contracts/workspaceStateContract";
import {
  applyWorkspacePatch,
  isWorkspacePatch,
  parseWorkspaceWrite,
  WORKSPACE_REPLACE_FORMAT,
} from "./workspaceCodec";
import type { WorkspaceRepository } from "./workspaceRepository";

type WorkspaceStorage = Pick<WorkspaceRepository, "read" | "append" | "compact">;

/** Owns the write queue, acknowledged revisions and renderer sessions. */
export class WorkspacePersistence {
  private readonly repository: WorkspaceStorage;
  private readonly activeSessionByRenderer = new Map<number, string>();
  private readonly latestRevisionBySession = new Map<string, number>();
  private readonly stateBySession = new Map<string, WorkspaceState>();
  private queue: Promise<void> = Promise.resolve();

  constructor(repository: WorkspaceStorage) { this.repository = repository; }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation);
    this.queue = next.then((): void => {}, (): void => {});
    return next;
  }

  private discardSession(sessionId: string) {
    this.latestRevisionBySession.delete(sessionId);
    this.stateBySession.delete(sessionId);
  }

  release(rendererId: number) {
    return this.enqueue(async () => {
      const session = this.activeSessionByRenderer.get(rendererId);
      this.activeSessionByRenderer.delete(rendererId);
      if (session) this.discardSession(session);
    });
  }

  async read(rendererId: number, sessionId: string): Promise<WorkspaceState> {
    if (!sessionId) throw new Error("Workspace persistence session id is required.");
    return this.enqueue(async () => {
      const previous = this.activeSessionByRenderer.get(rendererId);
      if (previous) this.discardSession(previous);
      this.activeSessionByRenderer.set(rendererId, sessionId);
      const state = await this.repository.read();
      this.latestRevisionBySession.set(sessionId, -1);
      this.stateBySession.set(sessionId, state);
      return state;
    });
  }

  async write(rendererId: number, content: string, sessionId: string, revision: number): Promise<boolean> {
    return this.enqueue(async () => {
      if (this.activeSessionByRenderer.get(rendererId) !== sessionId) return false;
      if (!this.stateBySession.has(sessionId)) return false;
      if (!Number.isSafeInteger(revision) || revision < 0) {
        throw new Error("Workspace state revision must be a non-negative safe integer.");
      }
      if (revision <= (this.latestRevisionBySession.get(sessionId) ?? -1)) return false;
      const write = parseWorkspaceWrite(content);
      const previous = this.stateBySession.get(sessionId)!;
      const state = isWorkspacePatch(write) ? applyWorkspacePatch(previous, write) : write;
      await this.repository.compact(previous);
      await this.repository.append(isWorkspacePatch(write)
        ? { ...write, sessionId, revision }
        : { format: WORKSPACE_REPLACE_FORMAT, state, sessionId, revision });
      this.stateBySession.set(sessionId, state);
      this.latestRevisionBySession.set(sessionId, revision);
      try { await this.repository.compact(state); }
      catch (error) {
        // Journal publication commits the save; failed maintenance retries later.
        console.warn("Workspace saved; snapshot maintenance will retry.", error);
      }
      return true;
    });
  }
}
