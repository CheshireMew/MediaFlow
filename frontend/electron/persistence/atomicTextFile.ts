import { promises as fs } from "fs";
import path from "path";
import { createHash, randomUUID } from "crypto";
import { withTransientFileRetry } from "./transientFileRetry";
import type { TextFileSnapshot } from "../../src/contracts/desktopFileSystemContract";

const writers = new Map<string, Promise<void>>();

export class FileVersionConflictError extends Error {
  constructor() { super("The file changed on disk since it was read."); }
}

export async function readTextFileSnapshot(target: string): Promise<TextFileSnapshot | null> {
  try {
    const bytes = await fs.readFile(target);
    return { content: bytes.toString("utf-8"), version: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function writeTextFileAtomic(target: string, content: string, expectedVersion?: string | null) {
  const key = path.resolve(target).toLowerCase();
  const previous = writers.get(key) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(() => publishTextFile(target, content, expectedVersion));
  writers.set(key, write);
  try { await write; } finally { if (writers.get(key) === write) writers.delete(key); }
}

async function publishTextFile(target: string, content: string, expectedVersion?: string | null) {
  const checkVersion = async () => {
    if (expectedVersion !== undefined && (await readTextFileSnapshot(target))?.version !== (expectedVersion ?? undefined)) {
      throw new FileVersionConflictError();
    }
  };
  await withTransientFileRetry(async () => {
    await checkVersion();
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.partial`);
    const handle = await fs.open(temporary, "wx");
    let published = false;
    try {
      try {
        await handle.writeFile(content, "utf-8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await checkVersion();
      await fs.rename(temporary, target);
      published = true;
    } finally {
      if (!published) {
        await fs.unlink(temporary).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") console.warn("Temporary file cleanup failed", error);
        });
      }
    }
  });
}
