import { expect, test, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { readTextFileSnapshot, writeTextFileAtomic } from "../../electron/persistence/atomicTextFile";

test("A08: failed text publication preserves the complete original and can be retried", async () => {
  const parent = path.resolve("../.tmp/project-steward-repair-20261126");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "atomic-text-"));
  const target = path.join(directory, "subtitle.srt");
  await fs.writeFile(target, "last complete subtitle", "utf-8");
  const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("simulated publication failure"));
  try {
    await expect(writeTextFileAtomic(target, "replacement subtitle")).rejects.toThrow("publication failure");
    expect(await fs.readFile(target, "utf-8")).toBe("last complete subtitle");
    expect(await fs.readdir(directory)).toEqual(["subtitle.srt"]);
  } finally {
    rename.mockRestore();
  }
  await writeTextFileAtomic(target, "replacement subtitle");
  expect(await fs.readFile(target, "utf-8")).toBe("replacement subtitle");
});

test("MF26-07: an external disk edit is preserved when saving an older read", async () => {
  const parent = path.resolve("../.tmp/project-steward-repair-20261126");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "subtitle-version-"));
  const target = path.join(directory, "subtitle.srt");
  await fs.writeFile(target, "original");
  const version = (await readTextFileSnapshot(target))!.version;
  await fs.writeFile(target, "external edit");
  await expect(writeTextFileAtomic(target, "editor draft", version)).rejects.toThrow("changed");
  expect(await fs.readFile(target, "utf-8")).toBe("external edit");
});

test("cleans a staged file when an external edit occurs during publication", async () => {
  const parent = path.resolve("../.tmp/project-steward-repair-20261126");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "atomic-conflict-"));
  const target = path.join(directory, "subtitle.srt");
  await fs.writeFile(target, "original");
  const version = (await readTextFileSnapshot(target))!.version;
  const read = fs.readFile.bind(fs);
  let reads = 0;
  const reader = vi.spyOn(fs, "readFile").mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
    reads += 1;
    if (reads === 2) await fs.writeFile(target, "external edit");
    return read(...args);
  });
  try {
    await expect(writeTextFileAtomic(target, "draft", version)).rejects.toThrow("changed");
  } finally { reader.mockRestore(); }
  expect(await fs.readFile(target, "utf-8")).toBe("external edit");
  expect(await fs.readdir(directory)).toEqual(["subtitle.srt"]);
});

test("retries transient publication failure without keeping partial files", async () => {
  const parent = path.resolve("../.tmp/project-steward-repair-20261126");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "atomic-retry-"));
  const target = path.join(directory, "subtitle.srt");
  const rename = fs.rename.bind(fs);
  const writer = vi.spyOn(fs, "rename").mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }))
    .mockImplementation(rename);
  try { await writeTextFileAtomic(target, "complete"); }
  finally { writer.mockRestore(); }
  expect(await fs.readFile(target, "utf-8")).toBe("complete");
  expect(await fs.readdir(directory)).toEqual(["subtitle.srt"]);
});
