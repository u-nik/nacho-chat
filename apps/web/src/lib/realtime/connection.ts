import { reconnectDelay } from "./backoff.ts";
import { parseEvent, type RealtimeEvent } from "./events.ts";
import type { Signal } from "./signals.ts";
import type { ConnectionStatus } from "./store.ts";

// realtime's close code for an ended session (apps/server/internal/realtime); reconnecting would be pointless.
const CLOSE_SESSION_ENDED = 4401;

export interface RealtimeHandlers {
  onStatus: (status: ConnectionStatus) => void;
  onEvent: (event: RealtimeEvent) => void;
  // The server has said hello: from now on it hears through `send` what the tab tells it. When the connection ends
  // (`onStatus`), `send` is no longer valid.
  onGreeted: (send: (signal: Signal) => void) => void;
  // The connection is back after a drop: what happened in the meantime is missing.
  onReconnected: () => void;
  // Rejected before the first frame; the browser does not reveal the reason, the caller checks the session.
  onRejected: () => void;
  onSessionEnded: () => void;
}

// The tab's single connection; after a drop it rebuilds itself at growing intervals. The return value ends it.
export function connectRealtime(url: string, handlers: RealtimeHandlers): () => void {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;
  let wasOpen = false;

  function open(): void {
    const current = new WebSocket(url);
    socket = current;
    let greeted = false;

    current.onmessage = (message) => {
      const event = parseEvent(message.data);
      if (!event) {
        return;
      }
      if (event.type === "hello" && !greeted) {
        greeted = true;
        attempt = 0;
        handlers.onStatus("open");
        handlers.onGreeted((signal) => {
          if (current.readyState === WebSocket.OPEN) {
            current.send(JSON.stringify(signal));
          }
        });
        if (wasOpen) {
          handlers.onReconnected();
        }
        wasOpen = true;
      }
      handlers.onEvent(event);
    };

    current.onclose = (close) => {
      if (socket === current) {
        socket = null;
      }
      if (stopped) {
        return;
      }
      handlers.onStatus("closed");
      if (close.code === CLOSE_SESSION_ENDED) {
        stopped = true;
        handlers.onSessionEnded();
        return;
      }
      if (!greeted) {
        handlers.onRejected();
      }
      timer = setTimeout(open, reconnectDelay(attempt, Math.random()));
      attempt += 1;
    };
  }

  open();

  return () => {
    stopped = true;
    clearTimeout(timer);
    socket?.close(1000);
  };
}
