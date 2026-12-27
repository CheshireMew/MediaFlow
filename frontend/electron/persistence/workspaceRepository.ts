import { promises as fs } from "fs";
import type { WorkspaceState } from "../../src/contracts/workspaceStateContract";
import { writeTextFileAtomic } from "./atomicTextFile";
import { withTransientFileRetry } from "./transientFileRetry";
import {
  applyWorkspaceJournal,
  assertContentByteLimit,
  MAX_WORKSPACE_JOURNAL_BYTES,
  parseWorkspaceJournal,
  parseWorkspaceState,
  type WorkspaceJournalRecord,
} from "./workspaceCodec";

const JOURNAL_COMPACT_BYTES = 1024 * 1024;

export class WorkspaceRepository {
  private readonly resolvePath: () => string;

  constructor(resolvePath: () => string) { this.resolvePath = resolvePath; }

  private generation = 0;
  private get snapshotPath() {
    return this.generation ? `${this.resolvePath()}.recovered-${this.generation}` : this.resolvePath();
  }
  private get journalPath() { return `${this.snapshotPath}.journal`; }

  private async readText(target: string): Promise<string | null> {
    return withTransientFileRetry(async () => {
      try { return await fs.readFile(target, "utf-8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    });
  }

  async read(): Promise<WorkspaceState> {
    // Each recovery starts a new independent generation. Never overwrite a
    // damaged snapshot or journal, including on a subsequent application start.
    let snapshot = await this.readText(this.snapshotPath);
    for (;;) {
      const next = await this.readText(`${this.resolvePath()}.recovered-${this.generation + 1}`);
      if (next === null) break;
      this.generation++;
      snapshot = next;
    }
    const journal = await this.readText(this.journalPath);
    let state: WorkspaceState = {};
    let damaged = false;
    try { if (snapshot !== null) state = parseWorkspaceState(snapshot); }
    catch { damaged = true; }
    if (journal !== null) {
      try { state = applyWorkspaceJournal(state, journal); }
      catch {
        damaged = true;
        try { state = applyWorkspaceJournal(state, journal, true); }
        catch { /* Retain the validated base if even the prefix exceeds limits. */ }
      }
    }
    if (!damaged) return state;
    const content = JSON.stringify(state);
    parseWorkspaceState(content);
    await writeTextFileAtomic(`${this.resolvePath()}.recovered-${this.generation + 1}`, content);
    this.generation++;
    return { ...state, __workspaceRecovery: true };
  }

  async append(record: WorkspaceJournalRecord): Promise<void> {
    const current = await this.readText(this.journalPath) ?? "";
    const recovered = parseWorkspaceJournal(current).content;
    const prefix = recovered && !recovered.endsWith("\n") ? `${recovered}\n` : recovered;
    const content = `${prefix}${JSON.stringify(record)}\n`;
    assertContentByteLimit(content, MAX_WORKSPACE_JOURNAL_BYTES, "Workspace journal");
    await writeTextFileAtomic(this.journalPath, content);
  }

  async compact(state: WorkspaceState): Promise<void> {
    try {
      if ((await fs.stat(this.journalPath)).size < JOURNAL_COMPACT_BYTES) return;
    } catch { return; }
    const content = `${JSON.stringify(state)}\n`;
    parseWorkspaceState(content);
    await writeTextFileAtomic(this.snapshotPath, content);
    await writeTextFileAtomic(this.journalPath, "");
  }
}
