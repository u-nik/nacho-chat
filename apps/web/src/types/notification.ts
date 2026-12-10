import type { Schema } from "./schema";

export type NotificationLevel = Schema<"NotificationLevel">;
export type NotificationChannels = Schema<"NotificationChannels">;
// What a notification is about, without what it shows: an entry of the list the service worker reads.
export type NotificationRef = Schema<"NotificationRef">;
// Why a message concerns the person: a direct message, a mention, a reply in a followed thread, or any message.
export type NotificationKind = Schema<"NotificationKind">;
