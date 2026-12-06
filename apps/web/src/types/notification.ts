import type { Schema } from "./schema";

export type NotificationLevel = Schema<"NotificationLevel">;
export type NotificationChannels = Schema<"NotificationChannels">;
// Was eine Benachrichtigung zeigt; `Notification` selbst ist der Typ des Browsers.
export type MessageNotification = Schema<"Notification">;
