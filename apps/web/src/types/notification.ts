import type { Schema } from "./schema";

export type NotificationLevel = Schema<"NotificationLevel">;
export type NotificationChannels = Schema<"NotificationChannels">;
// What a notification is about, without what it shows: an entry of the list the service worker reads.
export type NotificationRef = Schema<"NotificationRef">;
// Why a message concerns the person: a direct message, a mention, a reply in a followed thread, a keyword, any message,
// or a reminder.
export type NotificationKind = Schema<"NotificationKind">;
// The words the person wants to hear of in a Space (specification 3.14).
export type KeywordList = Schema<"KeywordList">;
