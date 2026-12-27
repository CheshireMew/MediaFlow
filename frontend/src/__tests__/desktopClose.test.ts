import type { BrowserWindow } from "electron";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { registerWindowHandlers, requestGracefulWindowClose } from "../../electron/ipc/window-handlers";

type Handler = (event: unknown, ...args: unknown[]) => void;
const { handlers, choose } = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  choose: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getLocale: () => "zh-CN" },
  dialog: { showMessageBox: choose },
  ipcMain: {
    handle: vi.fn(),
    on: (name: string, handler: Handler) => handlers.set(name, handler),
  },
  BrowserWindow: { fromWebContents: () => null },
}));

beforeAll(() => registerWindowHandlers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  choose.mockReset();
});

function startClose(id: number) {
  const sender = { id, send: vi.fn() };
  const close = vi.fn();
  const window = { webContents: sender, isDestroyed: () => false, close } as unknown as BrowserWindow;
  handlers.get("window:renderer-ready")!({ sender });
  const result = requestGracefulWindowClose(window);
  expect(sender.send).toHaveBeenCalledWith("window:prepare-close", expect.any(String));
  const requestId = sender.send.mock.calls[0][1];
  const reply = (saved: boolean) => handlers.get("window:close-ready")!({ sender }, requestId, saved);
  return { window, sender, close, result, reply };
}

it("keeps editing by default when saving fails and closes normally on a successful retry", async () => {
  choose.mockResolvedValueOnce({ response: 0 });
  const first = startClose(1);
  first.reply(false);
  expect(await first.result).toBe(false);
  expect(first.close).not.toHaveBeenCalled();
  expect(choose).toHaveBeenCalledWith(first.window, expect.objectContaining({
    buttons: ["返回编辑", "放弃修改并退出"], cancelId: 0, defaultId: 0,
  }));
  const retry = requestGracefulWindowClose(first.window);
  handlers.get("window:close-ready")!({ sender: first.sender }, first.sender.send.mock.calls[1][1], true);
  expect(await retry).toBe(true);
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(choose).toHaveBeenCalledTimes(1);
});

it("waits for an explicit discard beyond the save timeout and coalesces repeated close requests", async () => {
  vi.useFakeTimers();
  let discard!: () => void;
  choose.mockImplementationOnce(() => new Promise((resolve) => {
    discard = () => resolve({ response: 1 });
  }));
  const attempt = startClose(2);
  attempt.reply(false);
  await vi.advanceTimersByTimeAsync(20_000);
  const repeated = requestGracefulWindowClose(attempt.window);
  expect(attempt.sender.send).toHaveBeenCalledTimes(1);
  expect(attempt.close).not.toHaveBeenCalled();
  discard();
  expect(await Promise.all([attempt.result, repeated])).toEqual([true, true]);
  expect(choose).toHaveBeenCalledTimes(1);
  expect(attempt.close).toHaveBeenCalledTimes(1);
});

it("keeps an unresponsive window open and ignores a late save reply", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const attempt = startClose(3);
  await vi.advanceTimersByTimeAsync(15_001);
  expect(await attempt.result).toBe(false);
  attempt.reply(true);
  expect(choose).not.toHaveBeenCalled();
  expect(attempt.close).not.toHaveBeenCalled();
});
