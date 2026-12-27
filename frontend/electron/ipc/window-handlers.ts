/**
 * Window & Shell IPC Handlers
 *
 * Handles: shell:showInExplorer, window:minimize, window:maximize, window:close
 */
import { randomUUID } from "crypto";
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";

import { getElectronMessages } from "../localization";
import { desktopFileAccess } from "./file-access";

const rendererReadyCallbacks = new Map<number, () => void>();
const rendererReadyContents = new Set<number>();
const closeAllowed = new WeakSet<BrowserWindow>();
type FlushResult = "saved" | "failed" | "cancelled";
const pendingCloseRequests = new Map<
  string,
  {
    webContentsId: number;
    resolve: (ready: FlushResult) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const closePromiseByWebContents = new Map<number, Promise<boolean>>();
const CLOSE_PREPARATION_TIMEOUT_MS = 15_000;

export function bindRendererReadyCallback(
  window: BrowserWindow,
  callback: () => void,
) {
  const webContentsId = window.webContents.id;
  rendererReadyCallbacks.set(webContentsId, callback);

  window.once("closed", () => {
    rendererReadyCallbacks.delete(webContentsId);
    rendererReadyContents.delete(webContentsId);
    closePromiseByWebContents.delete(webContentsId);
    for (const [requestId, request] of pendingCloseRequests) {
      if (request.webContentsId === webContentsId) {
        clearTimeout(request.timer);
        request.resolve("cancelled");
        pendingCloseRequests.delete(requestId);
      }
    }
  });
}

async function prepareAndClose(window: BrowserWindow, webContentsId: number) {
  if (rendererReadyContents.has(webContentsId)) {
    const result = await new Promise<FlushResult>((resolve) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        pendingCloseRequests.delete(requestId);
        console.error("[Desktop] Timed out while waiting for workspace persistence before close.");
        resolve("cancelled");
      }, CLOSE_PREPARATION_TIMEOUT_MS);
      pendingCloseRequests.set(requestId, { webContentsId, resolve, timer });
      try {
        window.webContents.send("window:prepare-close", requestId);
      } catch {
        clearTimeout(timer);
        pendingCloseRequests.delete(requestId);
        resolve("cancelled");
      }
    });
    if (result === "cancelled" || window.isDestroyed()) return false;
    if (result === "failed") {
      const messages = getElectronMessages(app.getLocale());
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        message: messages.discardUnsaved,
        buttons: [messages.keepEditing, messages.discardAndQuit],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1 || window.isDestroyed()) return false;
    }
  }
  closeAllowed.add(window);
  window.close();
  return true;
}

export async function requestGracefulWindowClose(window: BrowserWindow) {
  if (window.isDestroyed()) return true;
  const webContentsId = window.webContents.id;
  const existing = closePromiseByWebContents.get(webContentsId);
  if (existing) return existing;
  const request = prepareAndClose(window, webContentsId).catch(() => {
    console.error("[Desktop] Could not complete the close request.");
    return false;
  });
  closePromiseByWebContents.set(webContentsId, request);
  try {
    return await request;
  } finally {
    if (closePromiseByWebContents.get(webContentsId) === request) {
      closePromiseByWebContents.delete(webContentsId);
    }
  }
}

export function bindGracefulWindowClose(window: BrowserWindow) {
  window.on("close", (event) => {
    if (closeAllowed.has(window)) {
      closeAllowed.delete(window);
      return;
    }
    event.preventDefault();
    void requestGracefulWindowClose(window);
  });
}

export function registerWindowHandlers() {
  // Show file in system file explorer
  ipcMain.handle(
    "shell:showInExplorer",
    async (_event: IpcMainInvokeEvent, filePath: string) => {
      if (filePath) {
        desktopFileAccess.assertRendererReadAccess(filePath, "Show in explorer");
        shell.showItemInFolder(filePath);
      }
    },
  );

  // Window minimize
  ipcMain.on("window:minimize", () => {
    const win = BrowserWindow.getFocusedWindow();
    win?.minimize();
  });

  // Window maximize / restore toggle
  ipcMain.on("window:maximize", () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win?.isMaximized()) {
      win.unmaximize();
    } else {
      win?.maximize();
    }
  });

  // Window close
  ipcMain.on("window:close", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) void requestGracefulWindowClose(win);
  });

  ipcMain.on(
    "window:close-ready",
    (event, requestId: string, ready: boolean) => {
      const request = pendingCloseRequests.get(requestId);
      if (!request || request.webContentsId !== event.sender.id) return;
      clearTimeout(request.timer);
      pendingCloseRequests.delete(requestId);
      request.resolve(ready === true ? "saved" : ready === false ? "failed" : "cancelled");
    },
  );

  ipcMain.on("window:renderer-ready", (event) => {
    rendererReadyContents.add(event.sender.id);
    const rendererReadyCallback = rendererReadyCallbacks.get(event.sender.id);
    if (rendererReadyCallback) {
      rendererReadyCallback();
      return;
    }

    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
  });
}
