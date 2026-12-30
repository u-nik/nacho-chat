import { DRAFT_GUARD_MS, DRAFT_RETRY_MS, DRAFT_SAVE_DELAY_MS } from "../constants/chat.ts";
import { LIMITS } from "../constants/limits.ts";
import type { SavedDraft } from "../types";
import {
  type DeviceDraft,
  type Draft,
  type DraftPlace,
  draftOf,
  EMPTY_DRAFT,
  placeKey,
  placeOf,
  sameDraft,
  savedContent,
} from "./message-drafts.ts";
import { lengthOf, trimSpace } from "./text.ts";

// The drafts of an account on this device and on the server (specification 3.7). Every change is on the device at once
// and goes to the server a moment later; a change of another device arrives with the Space's list. The last change
// wins, and nothing is written over a composer in which somebody is typing right now.

export interface DraftSpot extends DraftPlace {
  spaceId: string;
}

// When a change was made, and which state on the server it goes on from.
export interface DraftOrigin {
  ageMs: number;
  replaces?: string;
}

export type DraftContent = Pick<SavedDraft, "text" | "mentions" | "fileCount">;

// What a request failed on: the member has as many drafts as allowed, or the server takes this one for good or not now
// (no connection, the server is down, too many requests).
export type DraftFailure = "limit" | "refused" | "later";

export interface DraftSyncDeps {
  now: () => number;
  // Runs `run` after `ms`; the return value calls it off.
  after: (ms: number, run: () => void) => () => void;
  // What the device holds, and how a change gets there.
  stored: () => Map<string, DeviceDraft>;
  store: (key: string, draft: DeviceDraft | null) => void;
  // The Space's drafts on the server, as the cache knows them; undefined: not loaded.
  saved: (spaceId: string) => readonly SavedDraft[] | undefined;
  loading: (spaceId: string) => boolean;
  // Loads the list where it is missing, or loads it anew.
  load: (spaceId: string) => void;
  reload: (spaceId: string) => void;
  // Loads it anew and waits for it.
  refresh: (spaceId: string) => Promise<void>;
  write: (spot: DraftSpot, saved: SavedDraft | null) => void;
  // Runs a request after the messages of its conversation that are on their way, one after another.
  enqueue: (conversationId: string, run: () => Promise<void>) => void;
  put: (spot: DraftSpot, content: DraftContent, origin: DraftOrigin) => Promise<SavedDraft>;
  // null: the draft is gone; otherwise that of another device, which changed it later.
  remove: (spot: DraftSpot, origin: DraftOrigin) => Promise<SavedDraft | null>;
  failure: (error: unknown) => DraftFailure;
  // The person's conversation as the Space's list knows it: "unknown" without the list, "gone" where the list does not
  // have it.
  conversation: (spaceId: string, conversationId: string) => "open" | "archived" | "gone" | "unknown";
  // How many files are attached to the composer on this device.
  attached: (key: string) => number;
}

// A composer that is in place. It says whether it has focus, and whether it holds what is on its way.
export interface OpenComposer {
  focus: (focused: boolean) => void;
  lock: (locked: boolean) => void;
  close: () => void;
}

// A draft as the overview shows it.
export interface ShownDraft extends DraftSpot {
  key: string;
  draft: Draft;
  // Files that wait with it on another device.
  filesElsewhere: number;
  changedAt: number;
  // Why it stays on this device for now; null: it is on the server or on its way there.
  onlyHere: "limit" | "refused" | null;
}

// What a device would take with it: texts that only it has, and deletions that only it knows of.
export interface UnsavedDrafts {
  texts: number;
  deletions: number;
}

export interface DraftSync {
  subscribe: (listener: () => void) => () => void;
  // What the composer shows; the same object as long as nothing changed.
  draft: (spot: DraftSpot) => Draft;
  filesElsewhere: (spot: DraftSpot) => number;
  shown: (spaceId: string) => readonly ShownDraft[];
  // The places with a draft whose composer is not open, as one text: it changes only when one comes or goes.
  places: (spaceId: string) => string;
  open: (spot: DraftSpot) => OpenComposer;
  // The person changed the text (`typed`), or only what the composer knows about it.
  change: (spot: DraftSpot, draft: Draft, typed?: boolean) => void;
  // So many files are attached to the composer here now. That alone is no change of the text: another device's stays.
  filesChanged: (spot: DraftSpot, attached: number) => void;
  // The person deleted the draft.
  erase: (spot: DraftSpot) => void;
  // The composer handed its text over to a message: it is empty, and the server deletes the draft with the message
  // (`sent`), or the message failed.
  take: (spot: DraftSpot) => void;
  sent: (spot: DraftSpot) => void;
  failed: (spot: DraftSpot) => void;
  // A failed message is tried again. true: it takes its draft along; false: something new has been begun there.
  retake: (spot: DraftSpot) => boolean;
  // A failed message was given up: what the server still holds of it goes.
  discard: (spot: DraftSpot) => void;
  // The server says that a draft is different now; `version` null: gone.
  heard: (spot: DraftSpot, version: string | null) => void;
  // What the cache holds of a Space has changed: its drafts, or its conversations.
  savedChanged: (spaceId: string) => void;
  conversationsChanged: (spaceId: string) => void;
  // The Spaces the person belongs to: a draft in any other goes from the device. In those of `closed` nobody works right
  // now: they are deleted or suspended.
  spacesChanged: (spaceIds: readonly string[], closed?: readonly string[]) => void;
  // Another tab changed what the device holds.
  storedElsewhere: (key: string, draft: DeviceDraft | null) => void;
  // Whether drafts of an older version wait for their Space, and which conversations a Space has, to find it.
  unplaced: () => boolean;
  place: (spaceId: string, conversationIds: ReadonlySet<string>) => void;
  // No Space has the conversation of what is still without one: the person left it, or it is gone.
  dropUnplaced: () => void;
  // Sends at once what waits: the page may be about to go, or the connection is back.
  flush: () => void;
  // The same, and says what the server still does not know afterwards.
  settle: (limitMs: number) => Promise<UnsavedDrafts>;
  // The session is over: nothing is written or sent any more.
  stop: () => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;
// The server takes no older change; a device whose clock is that wrong says so.
const AGE_MAX_MS = 365 * DAY_MS;

function isBlank(text: string): boolean {
  return trimSpace(text) === "";
}

export function createDraftSync(deps: DraftSyncDeps): DraftSync {
  const drafts = deps.stored();
  const listeners = new Set<() => void>();
  const composers = new Set<{ key: string; focused: boolean; locked: boolean }>();
  const typedAt = new Map<string, number>();
  // Until when a change waits to be sent, and until when a composer is not overwritten.
  const delays = new Map<string, () => void>();
  const watches = new Map<string, () => void>();
  let retry: (() => void) | null = null;
  // Changes in line behind the messages of their conversation. What is taken along by a message leaves the line.
  const queued = new Map<string, object>();
  const running = new Set<string>();
  // What could not be sent just now waits for the next attempt.
  const resting = new Set<string>();
  // Places whose text is on its way as a message.
  const taken = new Map<string, number>();
  // Versions on the server that a message of this device has taken along: they no longer count as a draft, even where
  // the server still has them (the message failed). What another device wrote since is none of them.
  const spent = new Set<string>();
  // What a message has taken along before this device knew that the server has it: the answer to the save may be lost.
  const said = new Map<string, Draft>();
  // Places whose text another tab has saved in a version that the list here does not have yet.
  const ahead = new Set<string>();
  // Events about a place while something of it was on its way: they are looked at afterwards.
  const heardMeanwhile = new Map<string, string | null>();
  // What was sent and got no answer: the server may have it although the list here does not.
  const unanswered = new Map<string, ReadonlySet<Draft>>();
  // What the server refused, as it was then: it is sent again only once it is different.
  const refused = new Map<string, DeviceDraft>();
  let closedSpaces: readonly string[] = [];
  const converted = new WeakMap<SavedDraft, Draft>();
  let revision = 0;
  let stopped = false;

  const shownLists = new Map<string, { revision: number; list: readonly ShownDraft[] }>();
  const placeLists = new Map<string, { revision: number; places: string }>();

  function tell(): void {
    revision += 1;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  function set(key: string, draft: DeviceDraft | null): void {
    if (draft === null) {
      drafts.delete(key);
      refused.delete(key);
      ahead.delete(key);
    } else {
      drafts.set(key, draft);
    }
    if (!stopped) {
      deps.store(key, draft);
    }
  }

  function callOff(timers: Map<string, () => void>, key: string): void {
    timers.get(key)?.();
    timers.delete(key);
  }

  function savedAt(spaceId: string, key: string): SavedDraft | undefined {
    return deps.saved(spaceId)?.find((saved) => placeKey(saved) === key);
  }

  function visibleAt(spaceId: string, key: string): SavedDraft | undefined {
    const saved = savedAt(spaceId, key);
    if (saved === undefined || taken.has(key) || spent.has(saved.version)) {
      return undefined;
    }
    const text = said.get(key);
    return text !== undefined && sameDraft(text, draftFrom(saved)) ? undefined : saved;
  }

  function draftFrom(saved: SavedDraft): Draft {
    const known = converted.get(saved);
    if (known !== undefined) {
      return known;
    }
    const draft = draftOf(saved);
    converted.set(saved, draft);
    return draft;
  }

  function guarded(key: string): boolean {
    const typing = deps.now() - (typedAt.get(key) ?? Number.NEGATIVE_INFINITY) < DRAFT_GUARD_MS;
    return [...composers].some((composer) => composer.key === key && (composer.locked || (composer.focused && typing)));
  }

  // Why a change cannot go to the server for now; null: nothing is in its way.
  function obstacle(key: string, draft: DeviceDraft): "limit" | "refused" | null {
    if (draft.spaceId === null) {
      return null;
    }
    if (refused.get(key) === draft) {
      return "refused";
    }
    if (isBlank(draft.text)) {
      return null;
    }
    const { conversationId } = placeOf(key);
    if (
      lengthOf(draft.text) > LIMITS.messageLength ||
      deps.conversation(draft.spaceId, conversationId) === "archived"
    ) {
      return "refused";
    }
    const saved = deps.saved(draft.spaceId);
    const known = saved?.some((entry) => placeKey(entry) === key) ?? false;
    return !known && saved !== undefined && saved.length >= LIMITS.draftsPerMember ? "limit" : null;
  }

  // Whether the server is to learn something: a change of the text, or how many files wait with the text it has. The
  // files of a text that has changed there, or is gone, are none of its business any more.
  function differs(key: string, draft: DeviceDraft): boolean {
    if (!draft.saved || draft.spaceId === null) {
      return !draft.saved;
    }
    const saved = savedAt(draft.spaceId, key);
    return saved !== undefined && saved.version === draft.version && saved.fileCount !== draft.files;
  }

  // Whether the server may have a draft of the place although the list here does not.
  function unlisted(key: string): boolean {
    return unanswered.has(key) || ahead.has(key);
  }

  // A deletion that names no version comes from a save without an answer, maybe one of another tab.
  function deletesUnseen(draft: DeviceDraft): boolean {
    return draft.text === "" && draft.version === null;
  }

  // Whether the server has a draft of the place, or may have one: a deletion has to go there.
  function maybeSaved(spaceId: string, key: string): boolean {
    const own = drafts.get(key);
    if (running.has(key) || unlisted(key) || (own !== undefined && deletesUnseen(own))) {
      return true;
    }
    return deps.saved(spaceId) === undefined ? (own?.version ?? null) !== null : savedAt(spaceId, key) !== undefined;
  }

  function sendable(key: string): DeviceDraft | null {
    const draft = drafts.get(key);
    if (stopped || draft === undefined || !differs(key, draft) || draft.spaceId === null) {
      return null;
    }
    return deps.saved(draft.spaceId) !== undefined && obstacle(key, draft) === null ? draft : null;
  }

  // Tries again after a while what could not be sent, or whose list could not be loaded.
  function retryLater(): void {
    retry ??= deps.after(DRAFT_RETRY_MS, () => {
      retry = null;
      flush();
    });
  }

  function queue(key: string): void {
    callOff(delays, key);
    const waiting = drafts.get(key);
    if (!stopped && waiting !== undefined && !waiting.saved && waiting.spaceId !== null) {
      if (deps.saved(waiting.spaceId) === undefined) {
        // It goes out once the list is there (reconcile).
        retryLater();
        deps.load(waiting.spaceId);
        return;
      }
    }
    if (sendable(key) === null || queued.has(key)) {
      return;
    }
    const turn = {};
    queued.set(key, turn);
    deps.enqueue(placeOf(key).conversationId, async () => {
      // A message has taken the draft along since: what is there now waits for its own turn behind it.
      if (queued.get(key) === turn) {
        queued.delete(key);
        await send(key);
      }
    });
  }

  function queueLater(key: string): void {
    callOff(delays, key);
    delays.set(
      key,
      deps.after(DRAFT_SAVE_DELAY_MS, () => {
        resting.delete(key);
        queue(key);
      }),
    );
  }

  async function send(key: string): Promise<void> {
    const draft = sendable(key);
    if (draft === null || draft.spaceId === null) {
      return;
    }
    const spot: DraftSpot = { ...placeOf(key), spaceId: draft.spaceId };
    const blank = isBlank(draft.text);
    const lost = unanswered.get(key);
    let saving = false;
    running.add(key);
    try {
      // The list here may be from before a connection was lost. Where only the number of files is new, a text that has
      // been sent or replaced elsewhere since does not come back for that. Where a save got no answer, the list says
      // what became of it.
      if (draft.saved || lost !== undefined || deletesUnseen(draft)) {
        await deps.refresh(spot.spaceId);
      }
      const listed = savedAt(spot.spaceId, key);
      const own = listed !== undefined && [...(lost ?? [])].some((text) => sameDraft(text, draftFrom(listed)));
      const replaces = own ? listed.version : draft.version;
      const origin: DraftOrigin = {
        ageMs: Math.min(Math.max(deps.now() - draft.changedAt, 0), AGE_MAX_MS),
        ...(replaces === null ? {} : { replaces }),
      };
      if (sendable(key) !== draft) {
        // What is there now has its own turn (reconcile).
      } else if (!blank) {
        saving = true;
        const saved = await deps.put(spot, { ...savedContent(draft), fileCount: draft.files }, origin);
        arrived(spot, key, draft, saved, saved.text === draft.text && saved.fileCount === draft.files);
      } else if (listed === undefined && !ahead.has(key)) {
        arrived(spot, key, draft, null, true);
      } else if (listed !== undefined && lost !== undefined && replaces === null) {
        // The text deleted here never got there: what another device has written is not meant.
        arrived(spot, key, draft, listed, false);
      } else {
        const saved = await deps.remove(spot, origin);
        arrived(spot, key, draft, saved, saved === null);
      }
    } catch (error) {
      const failure = deps.failure(error);
      if (failure === "refused") {
        if (drafts.get(key) === draft) {
          refused.set(key, draft);
        }
      } else if (!stopped) {
        resting.add(key);
        retryLater();
        if (failure === "later" && saving) {
          unanswered.set(key, new Set(lost).add(draft));
        }
        if (failure === "limit") {
          // Other devices have begun some that this one does not know of yet.
          deps.reload(spot.spaceId);
        }
      }
    } finally {
      running.delete(key);
    }
    settled(spot, key);
    tell();
  }

  // `saved` is what the server has now: what was sent (`taken`), or the later change of another device.
  function arrived(spot: DraftSpot, key: string, sent: DeviceDraft, saved: SavedDraft | null, accepted: boolean): void {
    if (stopped) {
      return;
    }
    unanswered.delete(key);
    deps.write(spot, saved);
    if (accepted && saved !== null) {
      if (taken.has(key)) {
        // The message took the text along while it was being saved.
        spent.add(saved.version);
      } else {
        // The same text again after a message that failed: it is a draft again, in the version it had.
        spent.delete(saved.version);
      }
    }
    const now = drafts.get(key);
    if (now === undefined) {
      return;
    }
    const unchanged = sameDraft(now, sent);
    if (!accepted) {
      // The other change replaces this one (reconcile), unless the person has gone on writing.
      if (unchanged) {
        set(key, { ...now, saved: true });
      }
    } else if (unchanged && now.text === "") {
      set(key, null);
    } else {
      set(key, { ...now, version: saved?.version ?? null, saved: unchanged });
    }
  }

  // Nothing of the place is on its way any more: what arrived about it in the meantime counts now.
  function settled(spot: DraftSpot, key: string): void {
    if (running.has(key) || taken.has(key)) {
      return;
    }
    const version = heardMeanwhile.get(key);
    heardMeanwhile.delete(key);
    if (version !== undefined && version !== (savedAt(spot.spaceId, key)?.version ?? null)) {
      deps.reload(spot.spaceId);
    }
    reconcile(key);
  }

  // Brings what the device holds in line with the list of the server.
  function reconcile(key: string): void {
    const draft = drafts.get(key);
    if (stopped || draft === undefined || draft.spaceId === null || running.has(key) || taken.has(key)) {
      return;
    }
    if (deps.saved(draft.spaceId) === undefined) {
      return;
    }
    if (!draft.saved) {
      if (!delays.has(key) && !resting.has(key)) {
        queue(key);
      }
      return;
    }
    const saved = visibleAt(draft.spaceId, key);
    if (saved !== undefined && saved.version === draft.version) {
      if (differs(key, draft) && !delays.has(key) && !resting.has(key)) {
        queueLater(key);
      }
      return;
    }
    if (ahead.has(key)) {
      return;
    }
    if (guarded(key)) {
      callOff(watches, key);
      const left = DRAFT_GUARD_MS - (deps.now() - (typedAt.get(key) ?? 0));
      if (left > 0) {
        watches.set(
          key,
          deps.after(left, () => {
            watches.delete(key);
            reconcile(key);
            tell();
          }),
        );
      }
      return;
    }
    set(key, saved === undefined ? null : adopted(draft.spaceId, saved, draft.ownFiles));
  }

  function adopted(spaceId: string, saved: SavedDraft, ownFiles: boolean): DeviceDraft {
    return {
      ...draftFrom(saved),
      spaceId,
      version: saved.version,
      changedAt: Date.parse(saved.changedAt),
      saved: true,
      files: saved.fileCount,
      ownFiles: ownFiles && saved.fileCount > 0,
    };
  }

  // A draft that an older version left on the device: it goes to the server once, unless that has a draft there by now.
  function place(spaceId: string, conversationIds?: ReadonlySet<string>): void {
    if (stopped || deps.saved(spaceId) === undefined) {
      return;
    }
    for (const [key, draft] of [...drafts]) {
      if (draft.spaceId !== null) {
        continue;
      }
      const { conversationId } = placeOf(key);
      const conversation = deps.conversation(spaceId, conversationId);
      if (conversation === "open" || conversation === "archived" || conversationIds?.has(conversationId)) {
        const saved = visibleAt(spaceId, key);
        set(key, saved === undefined ? { ...draft, spaceId, changedAt: deps.now() } : adopted(spaceId, saved, false));
      }
    }
  }

  function reconcileAll(spaceId: string): void {
    for (const [key, draft] of [...drafts]) {
      if (draft.spaceId === spaceId) {
        reconcile(key);
      }
    }
  }

  function change(spot: DraftSpot, next: Draft, attached: number): void {
    const key = placeKey(spot);
    const before = drafts.get(key);
    const saved = savedAt(spot.spaceId, key);
    const visible = visibleAt(spot.spaceId, key);
    const filesBefore = before?.files ?? visible?.fileCount ?? 0;
    // Files of this device that are gone (removed, or lost with a reload) no longer wait; those of another device do.
    const files = isBlank(next.text) ? 0 : attached > 0 ? attached : before?.ownFiles ? 0 : filesBefore;
    if (sameDraft(draft(spot), next)) {
      if (before !== undefined) {
        set(key, { ...before, mentions: next.mentions });
      } else if (visible !== undefined) {
        set(key, { ...adopted(spot.spaceId, visible, false), mentions: next.mentions });
      }
      countFiles(spot, attached);
    } else if (next.text === "" && !maybeSaved(spot.spaceId, key)) {
      callOff(delays, key);
      set(key, null);
    } else {
      said.delete(key);
      set(key, {
        ...next,
        spaceId: spot.spaceId,
        version: before === undefined ? (saved?.version ?? null) : before.version,
        changedAt: deps.now(),
        saved: false,
        files,
        ownFiles: attached > 0,
      });
      queueLater(key);
    }
    tell();
  }

  // The text keeps the time and the version it has: files that come, or are lost with a reload, make no older text the
  // last change, and bring back none that has been sent or deleted elsewhere.
  function countFiles(spot: DraftSpot, attached: number): void {
    const key = placeKey(spot);
    reconcile(key);
    const visible = visibleAt(spot.spaceId, key);
    const own = drafts.get(key) ?? (visible === undefined ? undefined : adopted(spot.spaceId, visible, false));
    if (own === undefined || isBlank(own.text)) {
      return;
    }
    const ownFiles = attached > 0;
    const files = ownFiles ? attached : own.ownFiles ? 0 : own.files;
    if (files !== own.files || ownFiles !== own.ownFiles) {
      set(key, { ...own, files, ownFiles });
      queueLater(key);
    }
  }

  function draft(spot: DraftSpot): Draft {
    const key = placeKey(spot);
    const own = drafts.get(key);
    if (own !== undefined) {
      return own;
    }
    const saved = visibleAt(spot.spaceId, key);
    return saved === undefined ? EMPTY_DRAFT : draftFrom(saved);
  }

  // Whoever left a conversation, or whose channel was deleted, has no draft there any more. An open composer keeps its
  // text until it closes.
  function dropIfGone(key: string): void {
    const { spaceId } = drafts.get(key) ?? { spaceId: null };
    const open = [...composers].some((composer) => composer.key === key);
    if (spaceId !== null && !open && deps.conversation(spaceId, placeOf(key).conversationId) === "gone") {
      callOff(delays, key);
      set(key, null);
    }
  }

  function erase(spot: DraftSpot): void {
    const key = placeKey(spot);
    callOff(delays, key);
    typedAt.delete(key);
    const saved = savedAt(spot.spaceId, key);
    const version = saved?.version ?? drafts.get(key)?.version ?? null;
    if (!maybeSaved(spot.spaceId, key)) {
      queued.delete(key);
      set(key, null);
    } else {
      set(key, {
        ...EMPTY_DRAFT,
        spaceId: spot.spaceId,
        version,
        changedAt: deps.now(),
        saved: false,
        files: 0,
        ownFiles: false,
      });
      queue(key);
    }
    tell();
  }

  function take(spot: DraftSpot): void {
    const key = placeKey(spot);
    callOff(delays, key);
    callOff(watches, key);
    queued.delete(key);
    const own = drafts.get(key);
    const version = own === undefined ? savedAt(spot.spaceId, key)?.version : own.version;
    if (version !== undefined && version !== null) {
      spent.add(version);
    }
    if (own !== undefined && !own.saved) {
      said.set(key, own);
    }
    taken.set(key, (taken.get(key) ?? 0) + 1);
    set(key, null);
    tell();
  }

  // The message that took the draft along has arrived, and the server has deleted the draft with it, or it failed.
  function handedOver(spot: DraftSpot, gone: boolean): void {
    const key = placeKey(spot);
    const others = (taken.get(key) ?? 1) - 1;
    if (others > 0) {
      taken.set(key, others);
    } else {
      taken.delete(key);
    }
    if (gone) {
      said.delete(key);
      unanswered.delete(key);
      if (savedAt(spot.spaceId, key) !== undefined) {
        deps.write(spot, null);
      }
    }
    settled(spot, key);
    tell();
  }

  function flush(): void {
    resting.clear();
    for (const [key, entry] of [...drafts]) {
      if (differs(key, entry)) {
        queue(key);
      }
    }
  }

  // Whether something is still on its way to the server, or could be.
  function busy(): boolean {
    return [...drafts].some(
      ([key, entry]) =>
        differs(key, entry) && entry.spaceId !== null && !resting.has(key) && obstacle(key, entry) === null,
    );
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    draft,
    filesElsewhere: (spot) => {
      const key = placeKey(spot);
      const own = drafts.get(key);
      if (own !== undefined) {
        return own.ownFiles ? 0 : own.files;
      }
      return visibleAt(spot.spaceId, key)?.fileCount ?? 0;
    },
    shown: (spaceId) => {
      const known = shownLists.get(spaceId);
      if (known?.revision === revision) {
        return known.list;
      }
      const list = shownIn(spaceId);
      shownLists.set(spaceId, { revision, list });
      return list;
    },
    places: (spaceId) => {
      const known = placeLists.get(spaceId);
      if (known?.revision === revision) {
        return known.places;
      }
      const open = new Set([...composers].map((composer) => composer.key));
      const places = shownIn(spaceId)
        .map((entry) => entry.key)
        .filter((key) => !open.has(key))
        .sort()
        .join(",");
      placeLists.set(spaceId, { revision, places });
      return places;
    },
    open: (spot) => {
      const key = placeKey(spot);
      const composer = { key, focused: false, locked: false };
      composers.add(composer);
      tell();
      const released = () => {
        reconcile(key);
        tell();
      };
      return {
        focus: (focused) => {
          composer.focused = focused;
          if (!focused) {
            queue(key);
            released();
          }
        },
        lock: (locked) => {
          composer.locked = locked;
          if (!locked) {
            released();
          }
        },
        close: () => {
          composers.delete(composer);
          dropIfGone(key);
          queue(key);
          released();
        },
      };
    },
    change: (spot, next, typed = true) => {
      const key = placeKey(spot);
      if (typed) {
        typedAt.set(key, deps.now());
      }
      change(spot, next, deps.attached(key));
    },
    filesChanged: (spot, attached) => {
      countFiles(spot, attached);
      tell();
    },
    erase,
    take,
    sent: (spot) => handedOver(spot, true),
    failed: (spot) => handedOver(spot, false),
    retake: (spot) => {
      const key = placeKey(spot);
      if (drafts.has(key) || visibleAt(spot.spaceId, key) !== undefined) {
        return false;
      }
      take(spot);
      return true;
    },
    discard: (spot) => {
      const key = placeKey(spot);
      if (!drafts.has(key) && maybeSaved(spot.spaceId, key) && visibleAt(spot.spaceId, key) === undefined) {
        erase(spot);
      }
    },
    heard: (spot, version) => {
      const key = placeKey(spot);
      if (running.has(key) || taken.has(key)) {
        heardMeanwhile.set(key, version);
        return;
      }
      if (version !== null && spent.has(version)) {
        return;
      }
      const known = savedAt(spot.spaceId, key)?.version ?? null;
      if (known !== version || deps.loading(spot.spaceId)) {
        deps.reload(spot.spaceId);
      }
    },
    savedChanged: (spaceId) => {
      if (!deps.loading(spaceId)) {
        for (const key of [...ahead]) {
          if (drafts.get(key)?.spaceId === spaceId) {
            ahead.delete(key);
          }
        }
      }
      place(spaceId);
      reconcileAll(spaceId);
      tell();
    },
    conversationsChanged: (spaceId) => {
      for (const [key, entry] of [...drafts]) {
        if (entry.spaceId !== spaceId) {
          continue;
        }
        dropIfGone(key);
        if (deps.conversation(spaceId, placeOf(key).conversationId) === "archived") {
          // Refused for that: it goes out once the channel takes messages again.
          refused.delete(key);
        }
      }
      place(spaceId);
      reconcileAll(spaceId);
      tell();
    },
    spacesChanged: (spaceIds, closed = []) => {
      const reopened = closedSpaces.filter((spaceId) => !closed.includes(spaceId));
      closedSpaces = closed;
      for (const [key, entry] of [...drafts]) {
        if (entry.spaceId !== null && !spaceIds.includes(entry.spaceId)) {
          callOff(delays, key);
          set(key, null);
        } else if (entry.spaceId !== null && reopened.includes(entry.spaceId)) {
          // Refused because nobody got in: it goes out now that the Space is open again.
          refused.delete(key);
        }
      }
      reopened.forEach(reconcileAll);
      tell();
    },
    storedElsewhere: (key, entry) => {
      if (stopped || guarded(key)) {
        return;
      }
      callOff(delays, key);
      ahead.delete(key);
      if (entry === null) {
        drafts.delete(key);
      } else {
        drafts.set(key, entry);
        if (entry.saved && entry.spaceId !== null && savedAt(entry.spaceId, key)?.version !== entry.version) {
          // Its list knows more than the one here: that one must not put the older text back.
          ahead.add(key);
          deps.reload(entry.spaceId);
        }
        if (!entry.saved) {
          // The other tab saves what is typed there; this one only what is still there long after, when that tab is gone.
          delays.set(
            key,
            deps.after(DRAFT_RETRY_MS, () => queue(key)),
          );
        }
      }
      tell();
    },
    unplaced: () => [...drafts.values()].some((entry) => entry.spaceId === null),
    place: (spaceId, conversationIds) => {
      place(spaceId, conversationIds);
      reconcileAll(spaceId);
      tell();
    },
    dropUnplaced: () => {
      for (const [key, entry] of [...drafts]) {
        if (entry.spaceId === null) {
          set(key, null);
        }
      }
      tell();
    },
    flush,
    settle: (limitMs) =>
      new Promise((resolve) => {
        const finish = () => {
          listeners.delete(check);
          giveUp();
          const waiting = [...drafts].filter(([, entry]) => !entry.saved);
          resolve({
            texts: waiting.filter(([, entry]) => !isBlank(entry.text)).length,
            deletions: waiting.filter(
              ([key, entry]) => entry.spaceId !== null && isBlank(entry.text) && maybeSaved(entry.spaceId, key),
            ).length,
          });
        };
        const check = () => {
          if (!busy()) {
            finish();
          }
        };
        const giveUp = deps.after(limitMs, finish);
        listeners.add(check);
        flush();
        check();
      }),
    stop: () => {
      stopped = true;
      for (const timers of [delays, watches]) {
        for (const key of [...timers.keys()]) {
          callOff(timers, key);
        }
      }
      retry?.();
      retry = null;
      queued.clear();
    },
  };

  function shownIn(spaceId: string): ShownDraft[] {
    const list: ShownDraft[] = [];
    for (const saved of deps.saved(spaceId) ?? []) {
      const key = placeKey(saved);
      const own = drafts.get(key);
      if ((own === undefined || own.saved) && visibleAt(spaceId, key) !== undefined) {
        list.push({
          ...placeOf(key),
          spaceId,
          key,
          draft: draftFrom(saved),
          filesElsewhere: own?.ownFiles ? 0 : saved.fileCount,
          changedAt: Date.parse(saved.changedAt),
          onlyHere: null,
        });
      }
    }
    for (const [key, own] of drafts) {
      if (own.spaceId === spaceId && !own.saved && !isBlank(own.text)) {
        list.push({
          ...placeOf(key),
          spaceId,
          key,
          draft: own,
          filesElsewhere: own.ownFiles ? 0 : own.files,
          changedAt: own.changedAt,
          onlyHere: obstacle(key, own),
        });
      }
    }
    return list.sort((left, right) => right.changedAt - left.changedAt || (left.key < right.key ? -1 : 1));
  }
}
