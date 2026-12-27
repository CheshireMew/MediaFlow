import path from "node:path";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { access } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function resolveDevRuntime(root, env = process.env) {
  const python = path.join(root, ".venv", ...(process.platform === "win32"
    ? ["Scripts", "python.exe"] : ["bin", "python"]));
  const runtime = path.resolve(root, env.MEDIAFLOW_RUNTIME_DIR?.trim() || ".");
  return { python, runtime };
}

export async function checkDevBackend(projectRoot, python) {
  try {
    const { stdout } = await execFileAsync(python, [
      "-c",
      "import sys, uvicorn, fastapi, sqlmodel; print(sys.version.split()[0]); sys.exit(0 if sys.version_info >= (3, 11) else 1)",
    ], { cwd: projectRoot, timeout: 10_000, windowsHide: true });
    console.log(`[dev] backend Python ${stdout.trim()}: ${python}`);
  } catch (error) {
    throw new Error(`MediaFlow requires Python 3.11+ and its backend dependencies in ${python}. Run setup.bat. ${error.stdout?.trim() || error.message}`);
  }
}

export async function loadDevFrontend(frontendRoot) {
  const require = createRequire(path.join(frontendRoot, "package.json"));
  try {
    const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
    const electron = require("electron");
    await access(electron);
    return { createServer, electron };
  } catch (error) {
    throw new Error(`Could not load Vite or Electron from ${frontendRoot}. Run setup.bat. ${error.message}`);
  }
}
