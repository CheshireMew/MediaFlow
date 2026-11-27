import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const roots = vi.hoisted(() => ({ legacy: "" }));
vi.mock("electron", () => ({ app: { getPath: () => roots.legacy } }));
import { migrateDesktopRuntimeData } from "../../electron/desktopRuntime";

let runtime: string;
const legacyTerms = [{ id: "legacy-id", source: "source", target: "target", note: null, category: "general" }];
const originalRuntime = process.env.MEDIAFLOW_RUNTIME_DIR;
const originalFree = process.env.MEDIAFLOW_RUNTIME_MIN_FREE_BYTES;

describe("desktop glossary migration", () => {
  beforeEach(async () => {
    const parent = path.resolve("../output/audit-repair-20261101");
    await fs.promises.mkdir(parent, { recursive: true });
    const root = await fs.promises.mkdtemp(path.join(parent, "migration-"));
    runtime = path.join(root, "current");
    roots.legacy = path.join(root, "legacy");
    process.env.MEDIAFLOW_RUNTIME_DIR = runtime;
    process.env.MEDIAFLOW_RUNTIME_MIN_FREE_BYTES = "0";
    await fs.promises.mkdir(path.join(roots.legacy, "runtime", "data"), { recursive: true });
    await fs.promises.mkdir(path.join(runtime, "user_data"), { recursive: true });
    await fs.promises.writeFile(path.join(roots.legacy, "runtime", "data", "glossary.json"), JSON.stringify(legacyTerms));
    await fs.promises.writeFile(path.join(runtime, "user_data", ".runtime-migration-v2-complete.json"), "{}");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (originalRuntime === undefined) delete process.env.MEDIAFLOW_RUNTIME_DIR;
    else process.env.MEDIAFLOW_RUNTIME_DIR = originalRuntime;
    if (originalFree === undefined) delete process.env.MEDIAFLOW_RUNTIME_MIN_FREE_BYTES;
    else process.env.MEDIAFLOW_RUNTIME_MIN_FREE_BYTES = originalFree;
  });

  it("recovers a legacy glossary even after the v2 migration and does not replay it", async () => {
    await migrateDesktopRuntimeData();
    const target = path.join(runtime, "user_data", "glossary.json");
    expect(JSON.parse(await fs.promises.readFile(target, "utf-8"))).toEqual(legacyTerms);
    await fs.promises.writeFile(target, "[]");
    await migrateDesktopRuntimeData();
    expect(await fs.promises.readFile(target, "utf-8")).toBe("[]");
    expect(fs.existsSync(path.join(roots.legacy, "runtime", "data", "glossary.json"))).toBe(true);
  });

  it("preserves current data when both old and new locations contain a glossary", async () => {
    const target = path.join(runtime, "user_data", "glossary.json");
    await fs.promises.writeFile(target, "[]");
    await migrateDesktopRuntimeData();
    expect(await fs.promises.readFile(target, "utf-8")).toBe("[]");
  });

  it("leaves the original recoverable and retries after a failed publication", async () => {
    const publication = vi.spyOn(fs.promises, "link").mockRejectedValueOnce(new Error("controlled publication failure"));
    await expect(migrateDesktopRuntimeData()).rejects.toThrow("controlled publication failure");
    expect(fs.existsSync(path.join(runtime, "user_data", "glossary.json"))).toBe(false);
    expect(fs.existsSync(path.join(runtime, "user_data", ".runtime-migration-v3-complete.json"))).toBe(false);
    publication.mockRestore();
    await migrateDesktopRuntimeData();
    expect(JSON.parse(await fs.promises.readFile(path.join(runtime, "user_data", "glossary.json"), "utf-8"))).toEqual(legacyTerms);
  });
});
