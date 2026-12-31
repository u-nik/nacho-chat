import { create } from "zustand";
import { READABLE_TIMES, type ReadableSeconds } from "../constants/self-deleting.ts";
import {
  type AccountKey,
  accountStorageKey,
  readAccountValue,
  removeAccountValue,
  writeAccountValue,
} from "./storage.ts";

interface SelfDeletingStore {
  // Per composer, under its key in Web Storage: for how long its next message is readable, null for an ordinary one. A
  // composer without an entry has not been looked at yet.
  places: Record<string, ReadableSeconds | null>;
}

// Which composers send a message that deletes itself. It is kept on the device like the draft of the same place: whoever
// finds the text they began there again, after another conversation or a reload, must not send it in the open.
export const useSelfDeletingStore = create<SelfDeletingStore>(() => ({ places: {} }));

function storageKey(place: string): AccountKey {
  return `self-deleting:${place}`;
}

export function choiceKey(accountId: string, place: string): string {
  return accountStorageKey(accountId, storageKey(place));
}

// Nobody has checked what is stored on the device: only one of the offered times counts.
export function parseChoice(stored: string | null): ReadableSeconds | null {
  return READABLE_TIMES.find((time) => String(time) === stored) ?? null;
}

export function storedChoice(accountId: string, place: string): ReadableSeconds | null {
  return parseChoice(readAccountValue(accountId, storageKey(place)));
}

function note(key: string, seconds: ReadableSeconds | null): void {
  useSelfDeletingStore.setState(({ places }) => ({ places: { ...places, [key]: seconds } }));
}

// `place`: the composer (`placeKey`).
export function choose(accountId: string, place: string, seconds: ReadableSeconds | null): void {
  if (seconds === null) {
    removeAccountValue(accountId, storageKey(place));
  } else {
    writeAccountValue(accountId, storageKey(place), String(seconds));
  }
  note(choiceKey(accountId, place), seconds);
}

// The composer handed its text over to a message and begins an ordinary one. The device keeps the choice until the server
// has the message (`forgetChoice`): if it never arrives, a reload brings the text back as a draft.
export function beginOrdinary(accountId: string, place: string): void {
  note(choiceKey(accountId, place), null);
}

// The message that took the choice along has arrived or was given up. Whatever was chosen since stays.
export function forgetChoice(accountId: string, place: string): void {
  if (useSelfDeletingStore.getState().places[choiceKey(accountId, place)] == null) {
    removeAccountValue(accountId, storageKey(place));
  }
}

// Another tab has the same draft, and has chosen or sent there.
export function followChoice(key: string): () => void {
  const follow = (event: StorageEvent) => {
    if (event.key === key) {
      note(key, parseChoice(event.newValue));
    }
  };
  window.addEventListener("storage", follow);
  return () => window.removeEventListener("storage", follow);
}
