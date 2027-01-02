import type { Schema } from "./schema";

export type Message = Schema<"Message">;
export type ForwardedMessage = Schema<"ForwardedMessage">;
export type Call = Schema<"Call">;
export type RepliedMessage = Schema<"RepliedMessage">;
export type MessageLabel = Schema<"MessageLabel">;
export type MessageActions = Schema<"MessageActions">;
export type MessageButton = Schema<"MessageButton">;
// What a message of one's own said, now or before it was edited.
export type MessageVersion = Schema<"MessageVersion">;
export type LinkPreview = Schema<"LinkPreview">;
export type MessageList = Schema<"MessageList">;
export type MessagePin = Schema<"MessagePin">;
export type PinChange = Schema<"PinChange">;
export type PinList = Schema<"PinList">;
export type Reaction = Schema<"Reaction">;
export type ReactionChange = Schema<"ReactionChange">;
export type MessageAcknowledgement = Schema<"MessageAcknowledgement">;
export type AcknowledgementChange = Schema<"AcknowledgementChange">;
export type AcknowledgementState = Schema<"AcknowledgementState">;
export type MemberReaction = Schema<"MemberReaction">;
export type Thread = Schema<"Thread">;
export type ThreadList = Schema<"ThreadList">;
export type Command = Schema<"Command">;
export type CommandResult = Schema<"CommandResult">;
export type CommandReply = Schema<"CommandReply">;
export type SearchResult = Schema<"SearchResult">;
export type SearchSort = Schema<"SearchSort">;
export type SearchResultList = Schema<"SearchResultList">;
export type ScheduledMessage = Schema<"ScheduledMessage">;
export type ScheduledMessageList = Schema<"ScheduledMessageList">;
export type ScheduledFailure = Schema<"ScheduledMessageFailure">;
export type SavedDraft = Schema<"Draft">;
export type SavedDraftList = Schema<"DraftList">;
// What a self-deleting message says, for whoever opens it.
export type OpenedMessage = Schema<"OpenedMessage">;
// A message the person saved for themselves, and the same without the message.
export type SavedMessage = Schema<"SavedMessage">;
export type SavedMessageList = Schema<"SavedMessageList">;
export type SavedMessageMark = Schema<"SavedMessageMark">;
// What concerned the person in a Space, with the message it is about.
export type ActivityEntry = Schema<"ActivityEntry">;
export type ActivityList = Schema<"ActivityList">;
// The person's direct messages with what was said last in each.
export type DirectConversationList = Schema<"DirectConversationList">;
