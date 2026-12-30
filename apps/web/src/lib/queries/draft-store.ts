import { hashKey, MutationObserver, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { ApiError, clientError, hasErrorCode, isRetryable } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { useAttachmentStore } from "@/lib/attachment-store";
import {
  createDraftSync,
  type DraftFailure,
  type DraftOrigin,
  type DraftSpot,
  type DraftSync,
  type UnsavedDrafts,
} from "@/lib/draft-sync";
import { changedPlace, deviceDraft, deviceDrafts, placeKey, writeDeviceDraft } from "@/lib/message-drafts";
import { isInUse } from "@/lib/spaces";
import { conversationKeys, conversationQueries, fetchConversations } from "./conversations";
import { draftKeys, draftQueries, reloadDrafts, writeSavedDraft } from "./drafts";
import { spaceQueries } from "./spaces";

const DRAFT_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/draft" satisfies keyof paths;
const THREAD_DRAFT_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/draft" satisfies keyof paths;

// Whether the page is being left; it may come back as it was (`pageshow`).
let leaving = false;

// The page is going, or in the background, where the browser may drop it at any time: the request outlives it.
function outlives(): { keepalive: boolean } {
  return { keepalive: leaving || document.visibilityState === "hidden" };
}

function failureOf(error: unknown): DraftFailure {
  if (hasErrorCode(error, "limit_reached")) {
    return "limit";
  }
  // Without a session there is nothing to save until the next sign-in; until then the draft waits like without a
  // connection.
  const status = error instanceof ApiError ? error.status : 0;
  return isRetryable(error) || status < 400 || status === 401 || status >= 500 ? "later" : "refused";
}

// The messages of a conversation, the commands in it and the saving of its drafts run one after another
// (use-send-message): a message deletes the draft it came from, and saving that draft after it would bring it back.
export function sendScope(conversationId: string): { id: string } {
  return { id: `send:${conversationId}` };
}

function connect(queryClient: QueryClient, accountId: string): DraftSync {
  const list = (spaceId: string) => draftQueries.list(spaceId);
  return createDraftSync({
    now: Date.now,
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    stored: () => deviceDrafts(accountId),
    store: (key, draft) => writeDeviceDraft(accountId, key, draft),
    saved: (spaceId) => queryClient.getQueryData(list(spaceId).queryKey)?.items,
    loading: (spaceId) => queryClient.isFetching({ queryKey: list(spaceId).queryKey, exact: true }) > 0,
    load: (spaceId) => {
      const space = queryClient.getQueryData(spaceQueries.list().queryKey)?.items.find((entry) => entry.id === spaceId);
      if (space !== undefined && isInUse(space)) {
        void queryClient.prefetchQuery(list(spaceId));
      }
    },
    reload: (spaceId) => reloadDrafts(queryClient, spaceId),
    refresh: async (spaceId) => {
      await queryClient.fetchQuery({ ...list(spaceId), staleTime: 0, retry: false });
    },
    write: (spot, saved) => writeSavedDraft(queryClient, spot.spaceId, placeKey(spot), saved),
    enqueue: (conversationId, run) => {
      const observer = new MutationObserver(queryClient, {
        mutationFn: run,
        scope: sendScope(conversationId),
        retry: false,
        gcTime: 0,
      });
      void observer.mutate().finally(() => observer.reset());
    },
    put: async (spot, content, origin) => {
      const { spaceId, conversationId, threadRootId } = spot;
      const body = { ...content, ...origin };
      const { data } =
        threadRootId === null
          ? await api.PUT(DRAFT_PATH, { params: { path: { spaceId, conversationId } }, body, ...outlives() })
          : await api.PUT(THREAD_DRAFT_PATH, {
              params: { path: { spaceId, conversationId, messageId: threadRootId } },
              body,
              ...outlives(),
            });
      if (data === undefined) {
        throw clientError("unknown", "Response without body");
      }
      return data;
    },
    remove: (spot, origin) => removeDraft(spot, origin),
    failure: failureOf,
    conversation: (spaceId, conversationId) => {
      const conversations = queryClient.getQueryData(conversationQueries.list(spaceId).queryKey)?.items;
      if (conversations === undefined) {
        return "unknown";
      }
      const conversation = conversations.find((entry) => entry.id === conversationId);
      if (conversation === undefined) {
        return "gone";
      }
      return conversation.archivedAt === null ? "open" : "archived";
    },
    attached: (key) => useAttachmentStore.getState().places[key]?.items.length ?? 0,
  });
}

async function removeDraft(spot: DraftSpot, origin: DraftOrigin) {
  const { spaceId, conversationId, threadRootId } = spot;
  try {
    const { data } =
      threadRootId === null
        ? await api.DELETE(DRAFT_PATH, { params: { path: { spaceId, conversationId }, query: origin }, ...outlives() })
        : await api.DELETE(THREAD_DRAFT_PATH, {
            params: { path: { spaceId, conversationId, messageId: threadRootId }, query: origin },
            ...outlives(),
          });
    return data ?? null;
  } catch (error) {
    if (hasErrorCode(error, "not_found")) {
      // Somebody was faster: another device, or the conversation is gone with it.
      return null;
    }
    throw error;
  }
}

let current: { queryClient: QueryClient; accountId: string; sync: DraftSync } | null = null;

// The drafts of the signed-in account in this tab; there is one of them for all composers and views.
export function draftSyncOf(queryClient: QueryClient, accountId: string): DraftSync {
  if (current?.queryClient !== queryClient || current.accountId !== accountId) {
    current?.sync.stop();
    current = { queryClient, accountId, sync: connect(queryClient, accountId) };
  }
  return current.sync;
}

// One of the person's drafts is different now, or gone (`version` null): on another device, or as this tab saved it.
export function draftsChanged(queryClient: QueryClient, spot: DraftSpot, version: string | null): void {
  if (current?.queryClient === queryClient) {
    const { spaceId, conversationId, threadRootId } = spot;
    current.sync.heard({ spaceId, conversationId, threadRootId }, version);
  }
}

// What of the drafts only this device knows, after sending what can be sent; at most `limitMs` pass over it.
export async function settleDrafts(limitMs: number): Promise<UnsavedDrafts> {
  return (await current?.sync.settle(limitMs)) ?? { texts: 0, deletions: 0 };
}

// The session is over: nothing is written to the device any more, and nothing goes to the server.
export function forgetDrafts(): void {
  current?.sync.stop();
  current = null;
}

// The Space of a list of conversations, from its key.
function spaceOfList(queryKey: readonly unknown[]): string | null {
  const [method, path] = conversationKeys.lists();
  if (queryKey[0] !== method || queryKey[1] !== path) {
    return null;
  }
  const init = queryKey[2] as { params?: { path?: { spaceId?: unknown } } } | undefined;
  const spaceId = init?.params?.path?.spaceId;
  return typeof spaceId === "string" ? spaceId : null;
}

// Drafts of an older version do not say which Space they are in: the conversations of every Space are looked through
// until all have one, once. They are asked for directly where nobody shows them: a new connection drops such lists from
// the cache, also while they load.
async function placeOldDrafts(queryClient: QueryClient, sync: DraftSync, stopped: () => boolean): Promise<void> {
  const spaces = await queryClient.ensureQueryData(spaceQueries.list());
  for (const space of spaces.items) {
    if (stopped() || !sync.unplaced()) {
      return;
    }
    if (isInUse(space)) {
      const known = queryClient.getQueryData(conversationQueries.list(space.id).queryKey);
      const [conversations] = await Promise.all([
        known === undefined ? fetchConversations(space.id) : known,
        queryClient.ensureQueryData(draftQueries.list(space.id)),
      ]);
      sync.place(space.id, new Set(conversations.items.map((conversation) => conversation.id)));
    }
  }
  // One in a Space that is deleted or suspended waits: the Space may come back.
  if (!stopped() && spaces.items.every((space) => isInUse(space))) {
    sync.dropUnplaced();
  }
}

// Keeps the drafts in step as long as the app is open: with the cache, with the other tabs of this browser, and with the
// page, which may go at any time. The return value ends it.
export function watchDrafts(queryClient: QueryClient, accountId: string): () => void {
  const sync = draftSyncOf(queryClient, accountId);
  const spaces = hashKey(spaceQueries.list().queryKey);
  let stopped = false;
  const stopWatching = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") {
      return;
    }
    const { queryHash } = event.query;
    const queryKey: readonly unknown[] = event.query.queryKey;
    const [name] = draftKeys.lists();
    if (queryKey[0] === name && typeof queryKey[1] === "string") {
      sync.savedChanged(queryKey[1]);
      return;
    }
    if (queryHash === spaces) {
      const listed = queryClient.getQueryData(spaceQueries.list().queryKey)?.items ?? [];
      sync.spacesChanged(
        listed.map((space) => space.id),
        listed.filter((space) => !isInUse(space)).map((space) => space.id),
      );
      return;
    }
    const spaceId = spaceOfList(queryKey);
    if (spaceId !== null) {
      sync.conversationsChanged(spaceId);
    }
  });
  const heardStorage = (event: StorageEvent) => {
    const key = event.key === null ? null : changedPlace(accountId, event.key);
    if (key !== null) {
      sync.storedElsewhere(key, deviceDraft(accountId, key));
    }
  };
  const hidden = () => {
    if (document.visibilityState === "hidden") {
      sync.flush();
    }
  };
  const left = () => {
    leaving = true;
    sync.flush();
  };
  const back = () => {
    leaving = false;
  };
  window.addEventListener("storage", heardStorage);
  window.addEventListener("online", sync.flush);
  window.addEventListener("pagehide", left);
  window.addEventListener("pageshow", back);
  document.addEventListener("visibilitychange", hidden);
  // What the last visit left behind.
  sync.flush();
  if (sync.unplaced()) {
    // The next visit tries again.
    placeOldDrafts(queryClient, sync, () => stopped).catch(() => {});
  }
  return () => {
    stopped = true;
    stopWatching();
    window.removeEventListener("storage", heardStorage);
    window.removeEventListener("online", sync.flush);
    window.removeEventListener("pagehide", left);
    window.removeEventListener("pageshow", back);
    document.removeEventListener("visibilitychange", hidden);
  };
}
