import type { Schema } from "./schema";

export type NotificationLevel = Schema<"NotificationLevel">;
export type NotificationChannels = Schema<"NotificationChannels">;
// What a notification shows; `Notification` itself is the browser's type.
export type MessageNotification = Schema<"Notification">;
