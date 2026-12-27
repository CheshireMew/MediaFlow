/* @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getApiBase } from "../api/runtime";
import { useTaskSocket } from "../hooks/tasks/useTaskSocket";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("../services/desktop", () => ({
  isDesktopRuntime: () => true, getDesktopRuntimeInfo: refresh,
}));

class Socket {
  static all: Socket[] = [];
  readonly url: string;
  constructor(url: string) { this.url = url; Socket.all.push(this); }
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  close() { this.onclose?.(); }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("discovers the replacement desktop process, changes both ports and fences late events", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  refresh.mockResolvedValue({ backend: {
    status: "managed", api_base_url: "http://localhost:5555/api/v1", ws_base_url: "ws://localhost:5555",
  } });
  const onMessage = vi.fn();
  const { result, unmount } = renderHook(() => useTaskSocket({ onMessage }));
  const first = Socket.all[0];
  act(() => first.close());
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(refresh).toHaveBeenCalledWith(true);
  expect(getApiBase()).toBe("http://localhost:5555/api/v1");
  const second = Socket.all[1];
  expect(second.url).toBe("ws://localhost:5555/ws/tasks");
  const data = JSON.stringify({ type: "snapshot", stream_id: "new", sequence: 1, tasks: [] });
  act(() => { first.onmessage?.({ data }); second.onmessage?.({ data }); });
  expect(onMessage).toHaveBeenCalledOnce();
  expect(result.current.connected).toBe(true);
  unmount();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(Socket.all).toHaveLength(2);
});
