import { create } from "zustand";
import { notificationAccess } from "./browser-notifications";
import type { NotificationAccess, PushState } from "./notifications";

interface NotificationStore {
  // Ob dieser Browser Benachrichtigungen zeigen darf.
  access: NotificationAccess;
  // Wie es um Web Push in diesem Browser steht.
  push: PushState;
  // Die Referenz der Antwort des Servers, an der die Anmeldung für Web Push scheiterte; leer, wenn es keine gibt.
  pushReference: string;
  // Versucht die Anmeldung für Web Push noch einmal; null, solange niemand sie betreibt.
  retryPush: (() => void) | null;
  setAccess: (access: NotificationAccess) => void;
  setPush: (push: PushState, reference?: string) => void;
  setRetryPush: (retry: (() => void) | null) => void;
}

// Was am Browser hängt und nicht am Account: die Erlaubnis und die Anmeldung beim Push-Dienst. Flüchtig, bei jedem Laden neu ermittelt.
export const useNotificationStore = create<NotificationStore>((set) => ({
  access: notificationAccess(),
  // Bis die Anmeldung für Web Push zum ersten Mal ermittelt ist.
  push: "pending",
  pushReference: "",
  retryPush: null,
  setAccess: (access) => set({ access }),
  setPush: (push, reference = "") => set({ push, pushReference: reference }),
  setRetryPush: (retry) => set({ retryPush: retry }),
}));
