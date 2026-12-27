import { existsSync, promises as fs } from "fs";
import { spawn, type ChildProcess } from "child_process";
import { parseOptionalPort, resolvePort } from "./ports";
import {
  buildDesktopBackendEnv,
  isDesktopDevMode,
  resolveBundledBackendExecutable,
  resolveDesktopRuntimeDataRoot,
  resolvePreferredDesktopBackendPort,
} from "../desktopRuntime";
import {
  BACKEND_OUTPUT_DIAGNOSTICS_ENV,
  shouldForwardBackendOutput,
} from "./backendOutputPolicy";
import type { DesktopBackendRuntimeInfo } from "../../src/contracts/desktopBridgeContract";
import { stopOwnedBackend } from "./processShutdown";

let backendProcess: ChildProcess | null = null;
let backendRuntimeInfoPromise: Promise<DesktopBackendRuntimeInfo> | null = null;
let managedBackendRuntimeInfo: DesktopBackendRuntimeInfo | null = null;
let backendStopPromise: Promise<void> | null = null;

const BACKEND_HOST = "127.0.0.1";

function endpointInfo(
  status: DesktopBackendRuntimeInfo["status"],
  port: number | null,
  error?: string,
): DesktopBackendRuntimeInfo {
  const resolvedPort = port ?? 8800;
  return {
    status,
    host: BACKEND_HOST,
    port,
    api_base_url: `http://${BACKEND_HOST}:${resolvedPort}/api/v1`,
    ws_base_url: `ws://${BACKEND_HOST}:${resolvedPort}/api/v1`,
    health_url: `http://${BACKEND_HOST}:${resolvedPort}/health`,
    health_status: status === "failed" ? "failed" : "starting",
    ...(error ? { error } : {}),
  };
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probeHealth(url: string, timeoutMs = 500) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = (await response.json()) as {
      status?: "starting" | "ready" | "failed";
      error?: string | null;
    };
    if (response.ok && payload.status === "ready") {
      return { status: "ready" as const };
    }
    if (payload.status === "failed") {
      return {
        status: "failed" as const,
        error: payload.error || "Backend initialization failed.",
      };
    }
    return { status: "starting" as const };
  } catch {
    return { status: "starting" as const };
  } finally {
    clearTimeout(timeout);
  }
}

async function monitorBackendHealth(info: DesktopBackendRuntimeInfo) {
  if (info.status === "failed") {
    info.health_status = "failed";
    return;
  }

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const health = await probeHealth(info.health_url);
    if (health.status === "ready") {
      info.health_status = "ready";
      return;
    }
    if (health.status === "failed") {
      info.health_status = "failed";
      info.error = health.error;
      return;
    }
    await wait(150);
  }

  info.health_status = "failed";
}

function startBackendHealthMonitor(info: DesktopBackendRuntimeInfo) {
  if (info.status === "failed" || info.health_status === "ready") {
    return;
  }

  void monitorBackendHealth(info).catch((error) => {
    console.error("[Backend] health monitor failed:", error);
    info.health_status = "failed";
  });
}

function resolveManagedBackendPort() {
  const requestedPort = parseOptionalPort(process.env.PORT, "backend port");
  return resolvePort({
    host: BACKEND_HOST,
    requestedPort,
    defaultPort: requestedPort === null
      ? parseOptionalPort(resolvePreferredDesktopBackendPort(), "backend port") : null,
    strictName: "Configured backend port",
  });
}

function connectBackendOutput(processHandle: ChildProcess) {
  const forwardOutput = shouldForwardBackendOutput(
    isDesktopDevMode(),
    process.env[BACKEND_OUTPUT_DIAGNOSTICS_ENV],
  );

  if (!forwardOutput) {
    // Piped child streams must remain in flowing mode or a verbose backend can
    // eventually block on a full OS pipe. Production intentionally discards
    // their contents instead of forwarding potentially sensitive media data.
    processHandle.stdout?.resume();
    processHandle.stderr?.resume();
    return;
  }

  processHandle.stdout?.on("data", (data) => {
    console.log(`[Backend] ${data.toString().trimEnd()}`);
  });
  processHandle.stderr?.on("data", (data) => {
    console.error(`[Backend ERR] ${data.toString().trimEnd()}`);
  });
}

function resolveExternalBackendInfo(): DesktopBackendRuntimeInfo {
  const apiBase = process.env.VITE_API_URL?.trim();
  const wsBase = process.env.VITE_WS_URL?.trim();
  if (!apiBase || !wsBase) {
    throw new Error("VITE_API_URL and VITE_WS_URL are required for desktop dev runtime.");
  }
  const apiUrl = new URL(apiBase);
  const port = apiUrl.port ? Number(apiUrl.port) : null;
  return {
    status: "external",
    host: apiUrl.hostname,
    port,
    api_base_url: apiBase.replace(/\/$/, ""),
    ws_base_url: wsBase.replace(/\/$/, ""),
    health_url: `${apiUrl.origin}/health`,
    health_status: "starting",
  };
}

async function startManagedBackend(): Promise<DesktopBackendRuntimeInfo> {
  if (backendProcess) {
    if (!managedBackendRuntimeInfo) {
      throw new Error("Backend process is running without runtime endpoint metadata.");
    }
    return managedBackendRuntimeInfo;
  }

  const executable = resolveBundledBackendExecutable();
  if (!existsSync(executable)) {
    const error = `Bundled backend executable not found: ${executable}`;
    console.error("[Backend]", error);
    return endpointInfo("failed", null, error);
  }

  const port = await resolveManagedBackendPort();
  const runtimeRoot = resolveDesktopRuntimeDataRoot();
  await fs.mkdir(runtimeRoot, { recursive: true });
  backendProcess = spawn(executable, [], {
    cwd: runtimeRoot,
    detached: false,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      ...buildDesktopBackendEnv(String(port)),
      MEDIAFLOW_DESKTOP_CONTROL: "1",
    },
  });

  connectBackendOutput(backendProcess);
  const processHandle = backendProcess;
  processHandle.once("exit", (code) => {
    console.log(`[Backend] exited with code ${code}`);
    if (backendProcess === processHandle && managedBackendRuntimeInfo) {
      managedBackendRuntimeInfo.health_status = "failed";
      managedBackendRuntimeInfo.error = `Backend process exited with code ${code}.`;
    }
    if (backendProcess === processHandle) {
      backendProcess = null;
      backendRuntimeInfoPromise = null;
    }
  });
  processHandle.once("error", (error) => {
    console.error("[Backend] failed to start:", error);
    if (backendProcess === processHandle && managedBackendRuntimeInfo) {
      managedBackendRuntimeInfo.health_status = "failed";
      managedBackendRuntimeInfo.error = error.message;
    }
    if (backendProcess === processHandle) {
      backendProcess = null;
      backendRuntimeInfoPromise = null;
    }
  });
  managedBackendRuntimeInfo = endpointInfo("managed", port);
  return managedBackendRuntimeInfo;
}

export function startBundledBackend() {
  if (backendStopPromise) return Promise.reject(new Error("Backend is shutting down."));
  if (!backendRuntimeInfoPromise) {
    backendRuntimeInfoPromise = Promise.resolve()
      .then(() => (isDesktopDevMode() ? resolveExternalBackendInfo() : startManagedBackend()))
      .then((info) => {
        startBackendHealthMonitor(info);
        return info;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[Backend] failed to initialize runtime:", error);
        return endpointInfo("failed", null, message);
      });
  }
  return backendRuntimeInfoPromise;
}

export async function getDesktopBackendRuntimeInfo() {
  const runtimeInfo = await startBundledBackend();
  if (runtimeInfo.status === "failed") {
    // A later handshake can retry a transient process launch failure.
    backendRuntimeInfoPromise = null;
  } else if (runtimeInfo.status === "managed" && runtimeInfo.health_status === "failed") {
    await stopBundledBackend();
    return await startBundledBackend();
  }
  return runtimeInfo;
}

export async function stopBundledBackend() {
  if (backendStopPromise) return await backendStopPromise;
  const starting = backendRuntimeInfoPromise;
  const stop = (async () => {
    // Closing during startup still owns the process created by the pending start.
    await starting;
    const processHandle = backendProcess;
    if (!processHandle?.pid) {
      backendProcess = null;
      managedBackendRuntimeInfo = null;
      backendRuntimeInfoPromise = null;
      return;
    }
    try {
      await stopOwnedBackend(processHandle);
    } finally {
      if (backendProcess === processHandle && (processHandle.exitCode !== null || processHandle.signalCode !== null)) {
        backendProcess = null;
      }
      if (!backendProcess) {
        managedBackendRuntimeInfo = null;
        backendRuntimeInfoPromise = null;
      }
    }
  })();
  backendStopPromise = stop;
  try { await stop; }
  finally { if (backendStopPromise === stop) backendStopPromise = null; }
}
