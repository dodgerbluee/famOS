import { invalidateAllQueries } from '../lib/query';
import { createContext, useContext, useEffect, useRef, useCallback, useState, type ReactNode } from 'react';

export interface WSMessage {
  type: string;
  payload: unknown;
}

type MessageHandler = (msg: WSMessage) => void;

interface WebSocketContextValue {
  subscribe: (handler: MessageHandler) => () => void;
  send: (type: string, payload: unknown) => void;
}

// The server says it is alive every 30 seconds.
const SILENCE_LIMIT = 75_000;

const WebSocketContext = createContext<WebSocketContextValue | null>(null);
const ConnectedContext = createContext(true);

export function useConnected() {
  return useContext(ConnectedContext);
}

export function WebSocketProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const wsRef = useRef<WebSocket | null>(null);
  const handlersRef = useRef(new Set<MessageHandler>());
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const unmountedRef = useRef(false);
  const [connected, setConnected] = useState(true);

  const subscribe = useCallback((handler: MessageHandler) => {
    handlersRef.current.add(handler);
    return () => {
      handlersRef.current.delete(handler);
    };
  }, []);

  const send = useCallback((type: string, payload: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type, payload }));
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    if (!enabled) {
      return () => {
        unmountedRef.current = true;
      };
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = import.meta.env.VITE_WS_URL || `${protocol}//${window.location.host}/ws`;

    let attempts = 0;
    let missedUpdates = false;
    let lastHeard = Date.now();

    function connect() {
      clearTimeout(reconnectTimer.current);
      if (unmountedRef.current) return;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        attempts = 0;
        lastHeard = Date.now();
        setConnected(true);
        // Nothing is replayed after a gap, so ask for everything on screen again.
        if (missedUpdates) invalidateAllQueries();
        missedUpdates = false;
      };

      ws.onmessage = (event) => {
        try {
          lastHeard = Date.now();
          const msg = JSON.parse(event.data) as WSMessage;
          if (msg.type === 'alive') return;
          handlersRef.current.forEach((handler) => handler(msg));
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        missedUpdates = true;
        setConnected(false);
        // Spread out, so every screen does not hit a restarted server at once.
        const wait = Math.min(30_000, 2_000 * 2 ** attempts++);
        reconnectTimer.current = setTimeout(connect, wait * (0.75 + Math.random() / 2));
      };
    }

    // A server that hangs, or a network that went away, never closes the socket.
    const watch = setInterval(() => {
      const ws = wsRef.current;
      if (ws?.readyState !== WebSocket.OPEN || Date.now() - lastHeard < SILENCE_LIMIT) return;
      wsRef.current = null;
      ws.close();
      missedUpdates = true;
      setConnected(false);
      connect();
    }, 15_000);

    const reconnectNow = () => {
      if (wsRef.current?.readyState === WebSocket.CLOSED) connect();
      // A short gap can leave the connection open while requests failed.
      else invalidateAllQueries();
    };
    connect();
    window.addEventListener('online', reconnectNow);

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('online', reconnectNow);
      clearInterval(watch);
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      const socket = wsRef.current;
      wsRef.current = null;
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [enabled]);

  return (
    <WebSocketContext.Provider value={{ subscribe, send }}>
      <ConnectedContext.Provider value={connected || !enabled}>{children}</ConnectedContext.Provider>
    </WebSocketContext.Provider>
  );
}

export function useWebSocket(onMessage: MessageHandler) {
  const ctx = useContext(WebSocketContext);
  const handlerRef = useRef(onMessage);
  useEffect(() => { handlerRef.current = onMessage; });

  useEffect(() => {
    if (!ctx) return;
    return ctx.subscribe((msg) => handlerRef.current(msg));
  }, [ctx]);

  return { send: ctx?.send ?? (() => {}) };
}
