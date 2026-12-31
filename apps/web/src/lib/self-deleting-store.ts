import { create } from "zustand";
import { READABLE_TIMES, type ReadableSeconds } from "../constants/self-deleting.ts";
import {
  type AccountKey,
  accountStorageKey,
  readAccountValue,
  removeAccountValue,
  writeAccountValue,
} from "./storage.ts";

// Which composers send a message that deletes itself (specification 3.7). The choice belongs to the text: it is kept on
// the device next to the draft of the same place, so that whoever finds the text they began there again, after another
// conversation, a reload or in another tab, does not send it in the open. A composer without a text takes part only in
// the tab where the person chose: what they write in any other begins as an ordinary message.
interface SelfDeletingStore {
  // Per composer, under its key in Web Storage: for how long its text is readable once somebody opens it, null for an
  // ordinary one. Without an entry, this tab has not looked yet.
  times: Record<string, ReadableSeconds | null>;
  // The composers in which the choice counts in this tab without a text as well.
  begun: Record<string, true>;
}

export const useSelfDeletingStore = create<SelfDeletingStore>(() => ({ times: {}, begun: {} }));

// The message that took the choice of a composer along with its text, until the server has it.
const handedOver = new Map<string, string>();

const KEY_PREFIX = "self-deleting:";

function storageKey(place: string): AccountKey {
  return `${KEY_PREFIX}${place}`;
}

export function choiceKey(accountId: string, place: string): string {
  return accountStorageKey(accountId, storageKey(place));
}

// Nobody has checked what is stored on the device: only one of the offered times counts.
export function parseChoice(stored: string | null): ReadableSeconds | null {
  return READABLE_TIMES.find((time) => String(time) === stored) ?? null;
}

function without<T>(entries: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _left, ...rest } = entries;
  return rest;
}

function note(key: string, seconds: ReadableSeconds | null): void {
  useSelfDeletingStore.setState(({ times, begun }) => ({
    times: { ...times, [key]: seconds },
    begun: seconds === null ? without(begun, key) : begun,
  }));
}

function begin(key: string, begins: boolean): void {
  useSelfDeletingStore.setState(({ begun }) => ({
    begun: begins ? { ...begun, [key]: true } : without(begun, key),
  }));
}

function hold(accountId: string, place: string, seconds: ReadableSeconds | null): void {
  if (seconds === null) {
    removeAccountValue(accountId, storageKey(place));
  } else {
    writeAccountValue(accountId, storageKey(place), String(seconds));
  }
  note(choiceKey(accountId, place), seconds);
}

function held({ times }: SelfDeletingStore, accountId: string, place: string): ReadableSeconds | null {
  const known = times[choiceKey(accountId, place)];
  return known === undefined ? parseChoice(readAccountValue(accountId, storageKey(place))) : known;
}

// For how long the message of a composer (`placeKey`) is readable, null for an ordinary one. `empty`: it has no text.
export function choiceOf(
  state: SelfDeletingStore,
  accountId: string,
  place: string,
  empty: boolean,
): ReadableSeconds | null {
  return empty && !state.begun[choiceKey(accountId, place)] ? null : held(state, accountId, place);
}

export function choose(accountId: string, place: string, seconds: ReadableSeconds | null): void {
  const key = choiceKey(accountId, place);
  handedOver.delete(key);
  hold(accountId, place, seconds);
  begin(key, seconds !== null);
}

// The person changes the text, to `next`; `empty`: there was none. What shows as an ordinary message is one, whatever
// the device still holds for the text before it. What deletes itself goes on doing so when they clear the field.
export function textWritten(accountId: string, place: string, empty: boolean, next: string): void {
  const state = useSelfDeletingStore.getState();
  if (choiceOf(state, accountId, place, empty) !== null) {
    begin(choiceKey(accountId, place), true);
  } else if (next !== "" && held(state, accountId, place) !== null) {
    hold(accountId, place, null);
  }
}

// A message took the text along, and the composer begins an ordinary one. The device keeps the choice until the server
// has the message: if it never arrives, a reload brings the text back as a draft.
export function handOver(accountId: string, place: string, clientId: string, seconds: ReadableSeconds): void {
  const key = choiceKey(accountId, place);
  hold(accountId, place, seconds);
  begin(key, false);
  handedOver.set(key, clientId);
}

// A failed message is tried again, with nothing new begun in its place: its text may come back once more.
export function handOverAgain(accountId: string, place: string, clientId: string, seconds: ReadableSeconds): void {
  if (!useSelfDeletingStore.getState().begun[choiceKey(accountId, place)]) {
    handOver(accountId, place, clientId, seconds);
  }
}

// The message has arrived or was given up. The choice goes with it, unless a later message or a new text needs it.
// `empty`: the composer has no text, not one from another tab either.
export function settleChoice(accountId: string, place: string, clientId: string, empty: boolean): void {
  const key = choiceKey(accountId, place);
  if (handedOver.get(key) !== clientId) {
    return;
  }
  handedOver.delete(key);
  if (empty) {
    hold(accountId, place, null);
  }
}

// Follows what the other tabs of this browser choose and send, as long as the app is open. The return value ends it.
export function watchChoices(accountId: string): () => void {
  const prefix = choiceKey(accountId, "");
  const heard = ({ key, newValue }: StorageEvent) => {
    if (key?.startsWith(prefix)) {
      note(key, parseChoice(newValue));
    }
  };
  window.addEventListener("storage", heard);
  return () => window.removeEventListener("storage", heard);
}
