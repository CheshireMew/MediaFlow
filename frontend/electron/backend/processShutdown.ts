import { spawn, type ChildProcess } from "child_process";

async function within<T>(promise: Promise<T>, timeoutMs: number, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function stopOwnedBackend(child: ChildProcess, timeoutMs = 90_000) {
  if (!child.pid) throw new Error("Backend did not acquire a process identity.");
  let finished = child.exitCode !== null || child.signalCode !== null;
  let exitCode = child.exitCode;
  const exited = new Promise<void>((resolve) => {
    if (finished) return resolve();
    child.once("exit", (code) => { finished = true; exitCode = code; resolve(); });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!finished) {
      // stdin is a private, parent-owned pipe. EOF also shuts down the backend
      // if the desktop crashes; no local HTTP shutdown endpoint is exposed.
      child.stdin?.on("error", () => {});
      child.stdin?.end(`${JSON.stringify({ version: 1, command: "shutdown" })}\n`);
      await Promise.race([exited, new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      })]);
    }
    if (!finished) {
      if (process.platform === "win32") {
        await within(new Promise<void>((resolve, reject) => {
          const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true, stdio: "ignore",
          });
          killer.once("error", reject);
          killer.once("exit", (code) => code === 0 || finished ? resolve() : reject(new Error(`Backend tree termination failed (${code}).`)));
        }), 10_000, "Backend tree termination did not finish within 10 seconds.");
      } else {
        child.kill("SIGKILL");
      }
      await within(exited, 10_000, "Backend did not exit after forced termination.");
      throw new Error("Backend shutdown timed out; its process tree was forcibly stopped.");
    }
    if (exitCode !== 0) throw new Error(`Backend shutdown failed (exit code ${exitCode}).`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
