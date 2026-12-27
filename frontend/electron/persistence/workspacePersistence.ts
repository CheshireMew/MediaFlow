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
  private readonly migrating = new Set<string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(repository: WorkspaceStorage) { this.repository = repository; }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation);
    this.queue = next.then((): void => {}, (): void => {});
    return next;
  }

  private discardSession(sessionId: string) {
    this.migrating.delete(sessionId);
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

  async read(rendererId: number, sessionId: string, legacy?: WorkspaceState): Promise<WorkspaceState> {
    if (!sessionId) throw new Error("Workspace persistence session id is required.");
    return this.enqueue(async () => {
      const previous = this.activeSessionByRenderer.get(rendererId);
      if (previous) this.discardSession(previous);
      this.activeSessionByRenderer.set(rendererId, sessionId);
      let state = await this.repository.read();
      const recovered = state.__workspaceRecovery;
      delete state.__workspaceRecovery;
      if (legacy && !Object.keys(state).length) {
        state = legacy;
        this.migrating.add(sessionId);
      }
      this.latestRevisionBySession.set(sessionId, -1);
      this.stateBySession.set(sessionId, state);
      return recovered ? { ...state, __workspaceRecovery: true } : state;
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
      await this.repository.append(isWorkspacePatch(write) && !this.migrating.has(sessionId)
        ? { ...write, sessionId, revision }
        : { format: WORKSPACE_REPLACE_FORMAT, state, sessionId, revision });
      this.migrating.delete(sessionId);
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
