import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { encodeWorkspaceChange } from "../contracts/workspaceStateContract";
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

  it("separates editor rows and other workspaces even if another document exceeds capacity", async () => {
    const handler = context.handlers.get(DESKTOP_FILE_SYSTEM_CHANNELS.writeWorkspaceState)!;
    const rows = Array.from({ length: 40000 }, (_, id) => ({ id, start: id, end: id + 1, text: "line" }));
    await handler(event, patch("editor-storage", { rows }), "session-a", 1, "editor-storage");
    await write(patch("route", "editor"), 2);
    await expect(handler(event, patch("other", Array(200001).fill(0)), "session-a", 3, "translator-storage")).rejects.toThrow();
    const restored = JSON.parse((await read("reopen"))!);
    expect(restored["editor-storage"].rows.length).toBe(40000);
    expect(restored.route).toBe("editor");
  });

  it("commits a large bilingual document and transcription together and restores both", async () => {
    const segments = Array.from({ length: 21000 }, (_, id) => ({ id, start: id, end: id + 1, text: "文字".repeat(26) }));
    const state = { "translator-storage": { sourceSegments: segments, targetSegments: segments },
      transcriber_snapshot: JSON.stringify({ schema_version: 2, payload: { result: { segments } } }) };
    const content = encodeWorkspaceChange({ format: "mediaflow-workspace-patch-v1",
      operations: Object.entries(state).map(([key, value]) => ({ op: "set", path: [key], value })) }, state);
    expect(content.length).toBeGreaterThan(4 * 1024 * 1024);
    expect(await write(content, 1)).toBe(true);
    const restored = JSON.parse((await read("session-b"))!);
    expect(restored["translator-storage"].targetSegments.at(-1)).toEqual(segments.at(-1));
    expect(JSON.parse(restored.transcriber_snapshot).payload.result.segments.length).toBe(21000);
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

  it("isolates corrupt records and continues saving the intact prefix independently", async () => {
    await write(patch("route", "editor"), 1);
    const file = context.statePath + ".journal";
    await fs.appendFile(file, "corrupt\n{}\n");
    const original = await fs.readFile(file, "utf8");
    expect(JSON.parse((await read("session-a"))!)).toMatchObject({ route: "editor", __workspaceRecovery: true });
    await write(patch("route", "translator"), 2);
    expect(JSON.parse((await read("next"))!)).toEqual({ route: "translator" });
    expect(await fs.readFile(file, "utf8")).toBe(original);
    const { WorkspaceRepository } = await import("../../electron/persistence/workspaceRepository");
    expect(await new WorkspaceRepository(() => context.statePath).read()).toEqual({ route: "translator" });
  });

  it("compacts edits into the recovered document and reopens them after restart", async () => {
    const file = context.statePath + ".editor-storage";
    const damaged = "{damaged";
    await fs.writeFile(file, damaged);
    expect(JSON.parse((await read("session-a"))!).__workspaceRecovery).toBe(true);
    const writeDocument = context.handlers.get(DESKTOP_FILE_SYSTEM_CHANNELS.writeWorkspaceState)!;
    const value = "字幕".repeat(180_000);
    expect(await writeDocument(event, patch("editor-storage", { value }), "session-a", 1, "editor-storage")).toBe(true);
    const { WorkspaceRepository } = await import("../../electron/persistence/workspaceRepository");
    expect(await new WorkspaceRepository(() => file).read()).toEqual({ "editor-storage": { value } });
    expect(await fs.readFile(file, "utf8")).toBe(damaged);
    expect(await fs.readFile(file + ".recovered-1.journal", "utf8")).toBe("");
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
