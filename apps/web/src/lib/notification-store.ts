import { create } from "zustand";
import { notificationAccess } from "./browser-notifications";
import type { NotificationAccess, PushState } from "./notifications";

interface NotificationStore {
  // Whether this browser may show notifications.
  access: NotificationAccess;
  // The state of Web Push in this browser.
  push: PushState;
  // The reference of the server response on which the Web Push subscription failed; empty if there is none.
  pushReference: string;
  // Retries the Web Push subscription; null while nothing drives it.
  retryPush: (() => void) | null;
  setAccess: (access: NotificationAccess) => void;
  setPush: (push: PushState, reference?: string) => void;
  setRetryPush: (retry: (() => void) | null) => void;
}

// What belongs to the browser and not to the account: the permission and the subscription with the push service.
// Ephemeral, determined anew on every load.
export const useNotificationStore = create<NotificationStore>((set) => ({
  access: notificationAccess(),
  // Until the Web Push subscription has been determined for the first time.
  push: "pending",
  pushReference: "",
  retryPush: null,
  setAccess: (access) => set({ access }),
  setPush: (push, reference = "") => set({ push, pushReference: reference }),
  setRetryPush: (retry) => set({ retryPush: retry }),
}));
