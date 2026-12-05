import type { Schema } from "./schema";

export type Conversation = Schema<"Conversation">;
export type ConversationList = Schema<"ConversationList">;
export type ConversationKind = Schema<"ConversationKind">;
export type ConversationMembership = Schema<"ConversationMembership">;
export type MemberRef = Schema<"MemberRef">;
export type ReadState = Schema<"ReadState">;
export type UnreadCounts = Schema<"UnreadCounts">;

export type ConversationMember = Schema<"ConversationMember">;

// Der Entwurf im Dialog „Channel anlegen“.
export interface ChannelCreateDraft {
  name: string;
  private: boolean;
  topic: string;
  description: string;
}

// Der Entwurf im Formular eines Channels: seine Angaben und Eigenschaften nebeneinander. `addExistingMembers` gehört zu keinem gespeicherten Feld; es begleitet nur den Schritt zum Standard-Channel.
export interface ChannelDraft extends Record<string, unknown> {
  name: string;
  topic: string;
  description: string;
  private: boolean;
  default: boolean;
  main: boolean;
  archived: boolean;
  addExistingMembers: boolean;
}
