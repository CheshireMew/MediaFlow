import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { DESKTOP_FILE_SYSTEM_CHANNELS } from "../contracts/desktopFileSystemContract";

const context = vi.hoisted(() => ({
  statePath: "", handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => context.handlers.set(name, handler) } }));
vi.mock("../../electron/desktopRuntime", () => ({ resolveDesktopWorkspaceStatePath: () => context.statePath }));

const event = { sender: { id: 1, once: vi.fn() } };
function patch(key: string, value: unknown) {
  return JSON.stringify({ format: "mediaflow-workspace-patch-v1", operations: [{ op: "set", path: [key], value }] });
}
async function read(session: string) {
  return context.handlers.get(DESKTOP_FILE_SYSTEM_CHANNELS.readWorkspaceState)!(event, session) as Promise<string | null>;
}
async function write(content: string, revision: number) {
  return context.handlers.get(DESKTOP_FILE_SYSTEM_CHANNELS.writeWorkspaceState)!(event, content, "session-a", revision);
}

describe("workspace file persistence", () => {
  beforeEach(async () => {
    vi.resetModules();
    const parent = path.resolve("../.tmp/project-steward-repair-20261126");
    await fs.mkdir(parent, { recursive: true });
    context.statePath = path.join(await fs.mkdtemp(path.join(parent, "workspace-")), "workspace-state.json");
    context.handlers.clear();
    (await import("../../electron/ipc/workspace-state-handlers")).registerWorkspaceStateHandlers();
    await read("session-a");
  });

  it("rejects an aggregate over budget before journaling and reopens the last valid state", async () => {
    await write(patch("first", Array(80_000).fill(0)), 1);
    await write(patch("second", Array(80_000).fill(0)), 2);
    const journalBefore = await fs.readFile(`${context.statePath}.journal`, "utf-8");
    await expect(write(patch("third", Array(80_000).fill(0)), 3)).rejects.toThrow("too many values");
    expect(await fs.readFile(`${context.statePath}.journal`, "utf-8")).toBe(journalBefore);
    // A retry at the same revision proves rejection also preserved the cached state.
    await write(patch("third", "small accepted retry"), 3);
    const restored = JSON.parse((await read("session-b"))!);
    expect(restored.first.length).toBe(80_000);
    expect(restored.second.length).toBe(80_000);
    expect(restored.third).toBe("small accepted retry");
  });

  it("compacts a valid journal and recovers the exact snapshot from a new session", async () => {
    const value = "字".repeat(400_000);
    await write(patch("editor", { value }), 1);
    expect((await fs.stat(context.statePath)).size).toBeGreaterThan(1024 * 1024);
    expect(await fs.readFile(`${context.statePath}.journal`, "utf-8")).toBe("");
    const restored = JSON.parse((await read("session-b"))!);
    expect(restored.editor.value === value).toBe(true);
  });

  it("repairs a truncated tail atomically when saving after recovery", async () => {
    await write(patch("previous", "valid saved content"), 1);
    await fs.appendFile(`${context.statePath}.journal`, '{"format":');
    const recovered = JSON.parse((await read("session-a"))!);
    expect(recovered.previous).toBe("valid saved content");
    expect(await write(patch("latest", "new edit"), 2)).toBe(true);
    expect(JSON.parse((await read("session-b"))!)).toEqual({
      previous: "valid saved content", latest: "new edit",
    });
  });

  it("preserves the recoverable journal when the recovery save fails", async () => {
    await write(patch("previous", "keep"), 1);
    await fs.appendFile(`${context.statePath}.journal`, '{"format":');
    const before = await fs.readFile(`${context.statePath}.journal`, "utf-8");
    await read("session-a");
    const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk failure"));
    // Retain this test's failed temporary file unless cleanup is authorized.
    const unlink = vi.spyOn(fs, "unlink").mockResolvedValue(undefined);
    try {
      await expect(write(patch("latest", "retry"), 2)).rejects.toThrow("disk failure");
    } finally { rename.mockRestore(); unlink.mockRestore(); }
    expect(await fs.readFile(`${context.statePath}.journal`, "utf-8")).toBe(before);
    expect(JSON.parse((await read("session-b"))!)).toEqual({ previous: "keep" });
  });

  it("keeps an acknowledged journal save readable when snapshot maintenance fails", async () => {
    await write(patch("previous", "keep"), 1);
    const realRename = fs.rename.bind(fs);
    const rename = vi.spyOn(fs, "rename").mockImplementation(async (source, destination) => {
      if (destination === context.statePath) throw new Error("snapshot maintenance unavailable");
      return realRename(source, destination);
    });
    const unlink = vi.spyOn(fs, "unlink").mockResolvedValue(undefined);
    try {
      expect(await write(patch("latest", "字".repeat(400_000)), 2)).toBe(true);
      const recovered = JSON.parse((await read("session-a"))!);
      expect(recovered.previous).toBe("keep");
      expect(recovered.latest.length).toBe(400_000);
    } finally { rename.mockRestore(); unlink.mockRestore(); }
    expect(await write(patch("afterRetry", "saved"), 3)).toBe(true);
    const reopened = JSON.parse((await read("session-b"))!);
    expect(reopened.previous).toBe("keep");
    expect(reopened.latest.length).toBe(400_000);
    expect(reopened.afterRetry).toBe("saved");
  });

  it("commits a full replacement atomically when resetting the old journal fails", async () => {
    await write(patch("obsolete", "must disappear"), 1);
    const realRename = fs.rename.bind(fs);
    let resetAttempts = 0;
    const rename = vi.spyOn(fs, "rename").mockImplementation(async (source, destination) => {
      if (destination === `${context.statePath}.journal` && (await fs.stat(source)).size === 0) {
        resetAttempts += 1;
        throw new Error("journal reset unavailable");
      }
      return realRename(source, destination);
    });
    const unlink = vi.spyOn(fs, "unlink").mockResolvedValue(undefined);
    const replacement = { fresh: "字".repeat(400_000) };
    try {
      expect(await write(JSON.stringify(replacement), 2)).toBe(true);
      const reopened = JSON.parse((await read("session-b"))!);
      expect(Object.keys(reopened)).toEqual(["fresh"]);
      expect(reopened.fresh.length).toBe(400_000);
      expect(resetAttempts).toBeGreaterThan(0);
    } finally { rename.mockRestore(); unlink.mockRestore(); }
  });
});
