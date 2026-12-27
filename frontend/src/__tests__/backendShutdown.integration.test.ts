import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { stopOwnedBackend } from "../../electron/backend/processShutdown";
import { parseOptionalPort, resolvePort } from "../../electron/backend/ports";

const host = "127.0.0.1";

describe("backend port selection", () => {
  it("respects an explicit port and falls back only for a busy default", async () => {
    expect(parseOptionalPort("  ", "PORT")).toBeNull();
    expect(parseOptionalPort(" 8800 ", "PORT")).toBe(8800);
    expect(() => parseOptionalPort("65536", "PORT")).toThrow("Invalid PORT");
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, host, resolve);
    });
    try {
      const port = (server.address() as net.AddressInfo).port;
      const options = { host, defaultPort: port, strictName: "Configured backend port" };
      await expect(resolvePort({ ...options, requestedPort: port })).rejects.toThrow("already in use");
      await expect(resolvePort({ ...options, requestedPort: null })).resolves.not.toBe(port);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe("Windows backend shutdown", () => {
  it("reports a failed backend shutdown instead of acknowledging success", async () => {
    const child = spawn(process.execPath, ["-e", "process.stdin.resume(); process.stdin.on('end',()=>process.exit(7));"], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    await expect(stopOwnedBackend(child, 2000)).rejects.toThrow("exit code 7");
    expect(child.exitCode).toBe(7);
  });

  it("reports forced termination and stops the owned process tree", async () => {
    const child = spawn(process.execPath, ["-e", "const child=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{windowsHide:true,stdio:'ignore'}); console.log(child.pid); setTimeout(()=>{},30000);"], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    const descendantPid = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.stdout.once("data", (data) => resolve(Number(String(data).trim())));
    });
    expect(Number.isSafeInteger(descendantPid)).toBe(true);
    try {
      await expect(stopOwnedBackend(child, 100)).rejects.toThrow("forcibly stopped");
      let alive = true;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try { process.kill(descendantPid, 0); }
        catch { alive = false; break; }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(alive).toBe(false);
    } finally {
      try { process.kill(descendantPid); } catch { /* already exited */ }
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }, 10_000);

  it("closes a fresh production entry through its control pipe and releases the endpoint", async () => {
    const root = path.resolve("..");
    const parent = path.join(root, ".temp", "backend-shutdown");
    await fs.mkdir(parent, { recursive: true });
    const runtime = await fs.mkdtemp(path.join(parent, "backend-"));
    const port = await resolvePort({ host, requestedPort: null, defaultPort: null, strictName: "Backend port" });
    // CI supplies the verified backend artifact; local development uses run.py.
    const python = path.join(root, ".venv", "Scripts", "python.exe");
    const hasPython = await fs.access(python).then(() => true, () => false);
    const executable = hasPython ? python : path.join(root, "dist-desktop-backend", "mediaflow-backend", "mediaflow-backend.exe");
    await fs.access(executable);
    const child = spawn(executable, hasPython ? ["-B", path.join(root, "run.py")] : [], {
      cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, MEDIAFLOW_RUNTIME_DIR: runtime, MEDIAFLOW_DESKTOP_CONTROL: "1", HOST: "127.0.0.1", PORT: String(port), DEBUG: "false" },
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { output += String(chunk); });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      let ready = false;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && child.exitCode === null) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/health`);
          ready = response.ok && (await response.json()).status === "ready";
          if (ready) break;
        } catch { /* startup is still binding */ }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(ready, output.slice(-2000)).toBe(true);
      await stopOwnedBackend(child, 15_000);
      expect(child.exitCode).toBe(0);
      await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
      const log = await fs.readFile(path.join(runtime, "user_data", "logs", "mediaflow.log"), "utf-8");
      expect(log).toContain("Shutting down");
      expect(output).not.toContain("Application shutdown failed");
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
    }
  }, 25_000);
});
