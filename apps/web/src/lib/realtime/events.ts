import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

// Die Events der WebSocket-Verbindung stehen in derselben API-Beschreibung wie die Routen.
export type RealtimeEvent =
  | Schemas["HelloEvent"]
  | Schemas["ResyncEvent"]
  | Schemas["MessageEvent"]
  | Schemas["ConversationChangedEvent"]
  | Schemas["ConversationsChangedEvent"]
  | Schemas["ReadStateEvent"]
  | Schemas["SpaceChangedEvent"]
  | Schemas["MembershipsChangedEvent"];

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isSeq(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

function isTime(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

const MEMBER_STATUSES: readonly Schemas["MemberStatus"][] = ["active", "deactivated", "removed"];

function parseMember(value: unknown): Schemas["MemberRef"] | null {
  if (!isRecord(value) || !isId(value.id) || typeof value.name !== "string") {
    return null;
  }
  const status = MEMBER_STATUSES.find((candidate) => candidate === value.status);
  return status === undefined ? null : { id: value.id, name: value.name, status };
}

function parseMessage(value: unknown): Schemas["Message"] | null {
  if (!isRecord(value)) {
    return null;
  }
  const author = parseMember(value.author);
  if (
    author === null ||
    !isId(value.id) ||
    !isId(value.conversationId) ||
    !isSeq(value.seq, 1) ||
    typeof value.clientId !== "string" ||
    typeof value.body !== "string" ||
    !isTime(value.editedAt) ||
    !isTime(value.deletedAt) ||
    typeof value.createdAt !== "string" ||
    typeof value.permalink !== "string"
  ) {
    return null;
  }
  return {
    id: value.id,
    conversationId: value.conversationId,
    seq: value.seq,
    clientId: value.clientId,
    author,
    body: value.body,
    editedAt: value.editedAt,
    deletedAt: value.deletedAt,
    createdAt: value.createdAt,
    permalink: value.permalink,
  };
}

function parseFields(record: Fields): RealtimeEvent | null {
  const { type, spaceId, conversationId } = record;
  switch (type) {
    case "hello":
      return typeof record.build === "string" ? { type, build: record.build } : null;
    case "resync":
    case "memberships.changed":
      return { type };
    case "message.created":
    case "message.updated": {
      const message = parseMessage(record.message);
      // Eine Nachricht gehört in die Konversation, für die das Event sie meldet.
      if (message === null || !isId(spaceId) || !isId(conversationId) || message.conversationId !== conversationId) {
        return null;
      }
      return { type, spaceId, conversationId, message };
    }
    case "conversation.changed":
      return isId(spaceId) && isId(conversationId) ? { type, spaceId, conversationId } : null;
    case "read.updated":
      return isId(spaceId) && isId(conversationId) && isSeq(record.lastReadSeq, 0)
        ? { type, spaceId, conversationId, lastReadSeq: record.lastReadSeq }
        : null;
    case "conversations.changed":
    case "space.changed":
    case "members.changed":
      return isId(spaceId) ? { type, spaceId } : null;
    default:
      return null;
  }
}

// Unbekannte Typen und Events, denen ein benötigtes Feld fehlt, ergeben null; zusätzliche Felder bleiben unbeachtet: Ein alter Tab übersteht so einen neueren Server.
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
  return isRecord(value) ? parseFields(value) : null;
}
