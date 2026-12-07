import { reconnectDelay } from "./backoff.ts";
import { parseEvent, type RealtimeEvent } from "./events.ts";
import type { Signal } from "./signals.ts";
import type { ConnectionStatus } from "./store.ts";

// Close-Code von realtime für eine beendete Session (apps/server/internal/realtime); neu verbinden wäre zwecklos.
const CLOSE_SESSION_ENDED = 4401;

export interface RealtimeHandlers {
  onStatus: (status: ConnectionStatus) => void;
  onEvent: (event: RealtimeEvent) => void;
  // Der Server hat gegrüßt: Über `send` hört er ab jetzt, was der Tab ihm sagt. Mit dem Ende der Verbindung (`onStatus`) gilt `send` nicht mehr.
  onGreeted: (send: (signal: Signal) => void) => void;
  // Die Verbindung steht nach einem Abriss wieder: Was in der Zwischenzeit geschah, fehlt.
  onReconnected: () => void;
  // Abgelehnt vor dem ersten Frame; den Grund verrät der Browser nicht, der Aufrufer prüft die Session.
  onRejected: () => void;
  onSessionEnded: () => void;
}

// Die eine Verbindung des Tabs; nach einem Abriss baut sie sich mit wachsendem Abstand neu auf. Die Rückgabe beendet sie.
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
