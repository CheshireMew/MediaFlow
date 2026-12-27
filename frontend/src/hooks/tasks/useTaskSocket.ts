import { useEffect, useState } from "react";

import { configureApiRuntime, getWsUrl } from "../../api/runtime";
import { getDesktopRuntimeInfo, isDesktopRuntime } from "../../services/desktop";
import { isTaskSocketMessage, type TaskSocketMessage } from "./useTaskStore";

type UseTaskSocketArgs = {
  onMessage: (message: TaskSocketMessage) => void;
  onDisconnected?: () => void;
  enabled?: boolean;
};

export function useTaskSocket({ onMessage, onDisconnected, enabled = true }: UseTaskSocketArgs) {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;

    function retry() {
      if (disposed) return;
      clearTimeout(timer);
      setConnected(false);
      onDisconnected?.();
      socket = null;
      const delay = Math.min(3000 * 2 ** failures++, 30_000);
      timer = setTimeout(() => void connect(), delay);
    }

    async function connect() {
      try {
        if (failures && isDesktopRuntime()) {
          // The desktop process owns startup and can assign a different port.
          const { backend } = await getDesktopRuntimeInfo(true);
          if (disposed) return;
          if (backend.status === "failed") throw new Error(backend.error);
          configureApiRuntime({ apiBaseUrl: backend.api_base_url, wsBaseUrl: backend.ws_base_url });
        }
        const ws = new WebSocket(getWsUrl());
        socket = ws;
        timer = setTimeout(() => {
          if (ws !== socket) return;
          ws.close();
          if (ws === socket) retry();
        }, 12_000);
        ws.onclose = () => { if (ws === socket) retry(); };
        ws.onerror = () => ws.close();
        ws.onmessage = (event) => {
          if (ws !== socket) return;
          try {
            const message: unknown = JSON.parse(event.data);
            if (!isTaskSocketMessage(message)) throw new Error("Invalid task socket message envelope");
            if (message.type === "snapshot") {
              clearTimeout(timer);
              failures = 0;
              setConnected(true);
            }
            onMessage(message);
          } catch (error) {
            console.error("Error parsing WS message:", error);
            ws.close();
          }
        };
      } catch (error) {
        if (!disposed) console.warn("Backend reconnect failed", error);
        retry();
      }
    }

    void connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      const ws = socket;
      socket = null;
      ws?.close();
    };
  }, [enabled, onDisconnected, onMessage]);
  return { connected: enabled && connected };
}
