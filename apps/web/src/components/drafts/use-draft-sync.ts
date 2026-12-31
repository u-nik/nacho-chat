import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import type { DraftSync, ShownDraft } from "@/lib/draft-sync";
import { placeOf } from "@/lib/message-drafts";
import { draftSyncOf, watchDrafts } from "@/lib/queries/draft-store";
import { draftQueries } from "@/lib/queries/drafts";
import { watchChoices } from "@/lib/self-deleting-store";

// The drafts of the signed-in person, on this device and on the server.
export function useDraftSync(): DraftSync {
  const queryClient = useQueryClient();
  return draftSyncOf(queryClient, useSignedInAccount().id);
}

// Keeps the drafts in step as long as the app is open, and which of them delete themselves; in the app shell, once.
export function useWatchDrafts(): void {
  const queryClient = useQueryClient();
  const accountId = useSignedInAccount().id;
  useEffect(() => watchDrafts(queryClient, accountId), [queryClient, accountId]);
  useEffect(() => watchChoices(accountId), [accountId]);
}

// Keeps the server's drafts of the Space loaded and current for its composers and marks; in the Space's frame, because
// in a narrow window the sidebar is mounted only while the drawer is open. The frame itself shows none of them.
export function useKeepDrafts(spaceId: string): void {
  useQuery({ ...draftQueries.list(spaceId), notifyOnChangeProps: [] });
}

// The person's drafts in the Space, the one changed last first.
export function useShownDrafts(spaceId: string): readonly ShownDraft[] {
  const sync = useDraftSync();
  return useSyncExternalStore(sync.subscribe, () => sync.shown(spaceId));
}

export interface WaitingDrafts {
  count: number;
  // The conversations they are in, those of a thread included.
  conversations: ReadonlySet<string>;
}

// The drafts that wait in a composer that is not open: what is being written right now is not forgotten yet. It changes
// only when one comes or goes, not with every key.
export function useWaitingDrafts(spaceId: string): WaitingDrafts {
  const sync = useDraftSync();
  const places = useSyncExternalStore(sync.subscribe, () => sync.places(spaceId));
  return useMemo(() => {
    const keys = places === "" ? [] : places.split(",");
    return { count: keys.length, conversations: new Set(keys.map((key) => placeOf(key).conversationId)) };
  }, [places]);
}
