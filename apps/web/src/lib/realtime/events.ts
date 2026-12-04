import type { components } from "@/lib/api/schema";

// Die Events der WebSocket-Verbindung stehen in derselben API-Beschreibung wie die Routen.
export type RealtimeEvent = components["schemas"]["HelloEvent"];

// Unbekannte Typen ergeben null, zusätzliche Felder bleiben unbeachtet: Ein alter Tab übersteht so einen neueren Server.
export function parseEvent(data: unknown): RealtimeEvent | null {
  if (typeof data !== "string") {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.type === "hello" && typeof record.build === "string") {
    return { type: "hello", build: record.build };
  }
  return null;
}
