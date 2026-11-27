import { describe, expect, it, vi } from "vitest";
import { WorkspacePersistence } from "../../electron/persistence/workspacePersistence";
import type { WorkspaceState } from "../contracts/workspaceStateContract";

function storage() {
  return {
    read: vi.fn(async (): Promise<WorkspaceState> => ({ existing: "saved" })),
    append: vi.fn(async (): Promise<void> => {}),
    compact: vi.fn(async (): Promise<void> => {}),
  };
}

describe("workspace session and revision ownership", () => {
  it("rejects stale sessions and duplicate revisions without writing", async () => {
    const repository = storage();
    const owner = new WorkspacePersistence(repository);
    await owner.read(1, "old");
    expect(await owner.write(1, '{"first":true}', "old", 1)).toBe(true);
    expect(await owner.write(1, '{"wrong":true}', "old", 1)).toBe(false);
    await owner.read(1, "new");
    expect(await owner.write(1, '{"wrong":true}', "old", 2)).toBe(false);
    expect(await owner.write(1, '{"new":true}', "new", 1)).toBe(true);
    expect(repository.append).toHaveBeenCalledTimes(2);
  });

  it("serializes release behind a pending read so a destroyed renderer cannot regain its session", async () => {
    const repository = storage();
    let finishRead!: (state: WorkspaceState) => void;
    repository.read.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const owner = new WorkspacePersistence(repository);
    const read = owner.read(1, "session");
    const release = owner.release(1);
    const write = owner.write(1, '{"late":true}', "session", 1);
    await Promise.resolve();
    finishRead({ saved: true });
    await read;
    await release;
    expect(await write).toBe(false);
    expect(repository.append).not.toHaveBeenCalled();
  });

  it("keeps a failed save revision retryable and does not share sessions across owners", async () => {
    const repository = storage();
    repository.append.mockRejectedValueOnce(new Error("disk unavailable"));
    const owner = new WorkspacePersistence(repository);
    await owner.read(1, "session");
    await expect(owner.write(1, '{"draft":true}', "session", 1)).rejects.toThrow("disk unavailable");
    expect(await owner.write(1, '{"draft":true}', "session", 1)).toBe(true);
    const independent = new WorkspacePersistence(storage());
    expect(await independent.write(1, '{"wrong":true}', "session", 2)).toBe(false);
  });

  it("does not admit writes after a session read failed", async () => {
    const repository = storage();
    const owner = new WorkspacePersistence(repository);
    await owner.read(1, "old");
    repository.read.mockRejectedValueOnce(new Error("read failed"));
    await expect(owner.read(1, "new")).rejects.toThrow("read failed");
    expect(await owner.write(1, '{"wrong":true}', "old", 1)).toBe(false);
    expect(await owner.write(1, '{"wrong":true}', "new", 1)).toBe(false);
    expect(repository.append).not.toHaveBeenCalled();
  });
});
