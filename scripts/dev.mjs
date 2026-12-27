import { resolveDevRuntime, checkDevBackend, loadDevFrontend } from "./dev-runtime.mjs";
import { access, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { stopOwnedBackend } from "../frontend/electron/backend/processShutdown.ts";
import { parseOptionalPort, resolvePort } from "../frontend/electron/backend/ports.ts";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontendRoot = path.join(projectRoot, "frontend");

const rendererHost = process.env.MEDIAFLOW_RENDERER_DEV_HOST?.trim() || "127.0.0.1";
const backendHost = process.env.MEDIAFLOW_BACKEND_DEV_HOST?.trim() || process.env.HOST?.trim() || "127.0.0.1";
const requestedRendererPort = parseOptionalPort(process.env.MEDIAFLOW_RENDERER_DEV_PORT, "MEDIAFLOW_RENDERER_DEV_PORT");
const requestedBackendPort = parseOptionalPort(
  process.env.MEDIAFLOW_BACKEND_DEV_PORT || process.env.PORT,
  process.env.MEDIAFLOW_BACKEND_DEV_PORT ? "MEDIAFLOW_BACKEND_DEV_PORT" : "PORT",
);
const defaultBackendPort = 8800;
const readyFile = path.join(frontendRoot, "dist-electron", ".dev-build-ready");

let stopping = false;
let viteServer = null;
let electronProcess = null;
let backendProcess = null;
let buildProcess = null;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFile(filePath, shouldAbort) {
  while (!shouldAbort()) {
    try {
      await access(filePath, constants.F_OK);
      return;
    } catch {
      await wait(50);
    }
  }
}

function backendHealthUrl(port) {
  return `http://${backendHost}:${port}/health`;
}

async function probeHealth(url, timeoutMs = 500) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForBackend(port) {
  const url = backendHealthUrl(port);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (backendProcess?.exitCode !== null) {
      throw new Error(`Backend exited before becoming ready with code ${backendProcess?.exitCode}.`);
    }
    if (await probeHealth(url)) {
      return;
    }
    await wait(150);
  }
  throw new Error(`Backend did not become ready within 60000ms: ${url}`);
}

async function stopProcesses(exitCode) {
  if (stopping) {
    return;
  }
  stopping = true;

  electronProcess?.kill();
  buildProcess?.kill();
  const results = await Promise.allSettled([
    backendProcess && stopOwnedBackend(backendProcess),
    viteServer?.close(),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("[dev] Shutdown failed:", result.reason);
      exitCode = 1;
    }
  }

  process.exit(exitCode);
}

process.on("SIGINT", () => {
  void stopProcesses(0);
});
process.on("SIGTERM", () => {
  void stopProcesses(0);
});

function stopOnProcessError(name, child) {
  child.once("error", (error) => {
    if (!stopping) {
      console.error(`[dev] ${name} failed to start:`, error);
      void stopProcesses(1);
    }
  });
}

async function main() {
  const { python, runtime } = resolveDevRuntime(projectRoot);
  process.env.MEDIAFLOW_RUNTIME_DIR = runtime;
  await checkDevBackend(projectRoot, python);
  const { createServer, electron } = await loadDevFrontend(frontendRoot);
  // The watcher and readiness marker are shared even with different ports.
  const guard = net.createServer(socket => socket.destroy());
  const endpoint = process.platform === "win32"
    ? "\\\\.\\pipe\\mediaflow-dev-" + encodeURIComponent(projectRoot.toLowerCase())
    : "\0mediaflow-dev-" + projectRoot;
  await new Promise((resolve, reject) => {
    guard.once("error", error => reject(error.code === "EADDRINUSE"
      ? new Error("MediaFlow development server is already running.") : error));
    guard.listen(endpoint, resolve);
  });
  await rm(readyFile, { force: true });

  const backendPort = await resolvePort({
    host: backendHost,
    requestedPort: requestedBackendPort,
    defaultPort: defaultBackendPort,
    strictName: requestedBackendPort === null ? "Backend port" : "Configured backend port",
  });
  if (requestedBackendPort === null && backendPort !== defaultBackendPort) {
    console.log(`[dev] ${backendHost}:${defaultPort} is unavailable; using ${backendHost}:${backendPort} for backend.`);
  }
  const rendererPort = await resolvePort({
    host: rendererHost,
    requestedPort: requestedRendererPort,
    defaultPort: null,
    strictName: "Configured renderer port",
  });

  const backendApiBase = `http://${backendHost}:${backendPort}/api/v1`;
  const backendWsBase = `ws://${backendHost}:${backendPort}/api/v1`;
  const rendererOrigin = `http://${rendererHost}:${rendererPort}`;
  process.env.VITE_API_URL = backendApiBase;
  process.env.VITE_WS_URL = backendWsBase;

  buildProcess = spawn(process.execPath, ["./scripts/electron-main-watch.mjs", "--watch"], {
    cwd: frontendRoot,
    stdio: "inherit",
    env: process.env,
  });
  stopOnProcessError("electron main watch", buildProcess);

  let buildExited = false;
  let buildExitCode = 0;
  buildProcess.once("exit", (code) => {
    buildExited = true;
    buildExitCode = code ?? 0;
    if (!stopping) {
      void stopProcesses(buildExitCode || 1);
    }
  });

  const electronMainReady = waitForFile(readyFile, () => buildExited).then(() => {
    if (buildExited) {
      throw new Error(`Electron dev build exited before becoming ready with code ${buildExitCode}.`);
    }
  });
  backendProcess = spawn(python, ["run.py"], {
    cwd: projectRoot,
    stdio: ["pipe", "inherit", "inherit"],
    env: {
      ...process.env,
      MEDIAFLOW_DESKTOP_CONTROL: "1",
      HOST: backendHost,
      PORT: String(backendPort),
      MEDIAFLOW_RENDERER_DEV_ORIGIN: rendererOrigin,
      PYTHONIOENCODING: "utf-8",
    },
  });
  stopOnProcessError("backend", backendProcess);
  backendProcess.once("exit", (code) => {
    if (!stopping) {
      void stopProcesses(code ?? 1);
    }
  });

  const backendReady = waitForBackend(backendPort)
    .then(() => {
      console.log(`[dev] backend ready at ${backendHealthUrl(backendPort)}`);
    })
    .catch((error) => {
      console.error(error);
      void stopProcesses(1);
    });

  await startViteServer(rendererPort, createServer);
  await Promise.all([electronMainReady, backendReady]);
  if (stopping) return;
  electronProcess = spawn(electron, ["."], {
    cwd: frontendRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      IS_DEV: "true",
      MEDIAFLOW_RENDERER_DEV_URL: rendererOrigin,
      MEDIAFLOW_RENDERER_DEV_ORIGIN: rendererOrigin,
    },
  });
  stopOnProcessError("electron", electronProcess);

  electronProcess.once("exit", (code) => {
    void stopProcesses(code ?? 0);
  });
}

async function startViteServer(rendererPort, createServer) {
  viteServer = await createServer({
    root: frontendRoot,
    configFile: path.join(frontendRoot, "vite.config.ts"),
    server: {
      host: rendererHost,
      port: rendererPort,
      strictPort: true,
    },
  });
  await viteServer.listen();
  viteServer.printUrls();
  return resolveViteOrigin(viteServer);
}

function resolveViteOrigin(server) {
  const localUrl = server.resolvedUrls?.local?.[0];
  if (localUrl) {
    return new URL(localUrl).origin;
  }

  const address = server.httpServer?.address();
  if (!address || typeof address === "string") {
    throw new Error("Vite server did not expose a usable listen address.");
  }
  return `http://${rendererHost}:${address.port}`;
}

try {
  await main();
} catch (error) {
  console.error(error);
  await stopProcesses(1);
}
