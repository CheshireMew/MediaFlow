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

  private get journalPath() { return `${this.resolvePath()}.journal`; }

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
    const snapshot = await this.readText(this.resolvePath());
    const journal = await this.readText(this.journalPath);
    const state = snapshot === null ? {} : parseWorkspaceState(snapshot);
    return journal === null ? state : applyWorkspaceJournal(state, journal);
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
    await writeTextFileAtomic(this.resolvePath(), content);
    await writeTextFileAtomic(this.journalPath, "");
  }
}
