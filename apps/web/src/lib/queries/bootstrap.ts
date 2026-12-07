import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { shownSpace } from "@/lib/spaces";
import type { Account, ConversationList, SpaceList } from "@/types";
import { accountQueries } from "./account";
import { reloadAfterFetch } from "./changes";
import { conversationQueries, fetchConversations } from "./conversations";
import { messageKeys } from "./messages";
import { fetchSpaces, spaceQueries } from "./spaces";
import { unreadQueries } from "./unread";

export const bootstrapQueries = {
  // Der eine Aufruf beim Start. Seine Teile gehen in den Cache ihrer eigenen Routen; die Antwort selbst bleibt nicht liegen.
  start: (spaceId: string | null) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/bootstrap", spaceId === null ? {} : { params: { query: { spaceId } } }),
      staleTime: 0,
      gcTime: 0,
    }),
};

// Ein Teil mit `nextCursor` liest auf seiner eigenen Route weiter. Scheitert das, bleibt der Cache leer: Der Bereich, der die Liste braucht, lädt sie dann selbst und zeigt den Fehler dort.
async function seedSpaces(queryClient: QueryClient, firstPage: SpaceList): Promise<void> {
  try {
    queryClient.setQueryData(spaceQueries.list().queryKey, await fetchSpaces(undefined, firstPage));
  } catch {
    return;
  }
}

async function seedConversations(
  queryClient: QueryClient,
  spaceId: string,
  firstPage: ConversationList,
): Promise<void> {
  try {
    const list = await fetchConversations(spaceId, undefined, firstPage);
    queryClient.setQueryData(conversationQueries.list(spaceId).queryKey, list);
  } catch {
    return;
  }
}

// Lädt, was die Oberfläche zuerst braucht, und füllt den Cache unter den Schlüsseln, die die Komponenten verwenden. `spaceId` ist der Space, den die Adresse zeigt, soweit das Gerät ihn kennt; ein falscher Hinweis kostet nur den Teil `conversations`.
export async function loadStart(queryClient: QueryClient, spaceId: string | null): Promise<Account> {
  const known = queryClient.getQueryData(accountQueries.current().queryKey);
  if (known !== undefined) {
    return known;
  }
  const start = await queryClient.fetchQuery(bootstrapQueries.start(spaceId));
  queryClient.setQueryData(accountQueries.current().queryKey, start.account);
  queryClient.setQueryData(unreadQueries.counts().queryKey, start.unread);
  await Promise.all([
    seedSpaces(queryClient, start.spaces),
    spaceId !== null && start.conversations !== undefined
      ? seedConversations(queryClient, spaceId, start.conversations)
      : undefined,
  ]);
  return start.account;
}

// Ob der Cache unter dem Schlüssel seit dem Zeitpunkt etwas gehört hat: ein Event oder einen eigenen Abruf.
function changedSince(queryClient: QueryClient, queryKey: QueryKey, since: number): boolean {
  return (queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) >= since;
}

function reload(queryClient: QueryClient, queryKey: QueryKey): void {
  void queryClient.invalidateQueries({ queryKey, exact: true });
}

// Was der Start brachte, ist beim ersten Gruß der Echtzeit-Verbindung schon etwas alt, und was dazwischen geschah, hat niemand gehört. Derselbe Aufruf holt Spaces, Zähler und die Konversationen des gezeigten Space einmal nach; ein Teil, der inzwischen Neueres weiß, lädt lieber selbst neu, als sich überschreiben zu lassen. `slug` ist der Kurzname in der Adresse; null, wenn sie keinen Space zeigt.
export async function reloadStart(queryClient: QueryClient, slug: string | null): Promise<void> {
  // Ohne Account ist der Start noch unterwegs: Er antwortet nach dem Gruß und braucht kein Nachladen.
  if (queryClient.getQueryData(accountQueries.current().queryKey) === undefined) {
    return;
  }
  const spacesKey = spaceQueries.list().queryKey;
  const unreadKey = unreadQueries.counts().queryKey;
  const spaces = queryClient.getQueryData(spacesKey)?.items ?? [];
  const shown = shownSpace(spaces, slug);
  for (const space of spaces) {
    if (space.id !== shown?.id) {
      // Die Liste eines Space, den gerade niemand zeigt, hört auch niemand ab: Sie fällt weg und lädt frisch, wenn er wieder erscheint.
      const otherKey = conversationQueries.list(space.id).queryKey;
      queryClient.removeQueries({ queryKey: otherKey, exact: true, type: "inactive" });
      reload(queryClient, otherKey);
    }
  }
  // Verläufe bringt der Start nicht mit: Was gerade zu sehen ist, lädt neu, der Rest fällt weg. Eine Nachricht, die in der Lücke bearbeitet oder gelöscht wurde, stünde sonst weiter da wie zuvor.
  const histories = { queryKey: messageKeys.histories() };
  queryClient.removeQueries({ ...histories, type: "inactive" });
  for (const query of queryClient.getQueryCache().findAll(histories)) {
    // Ein erster Abruf, der noch unterwegs ist, ging vor dem Gruß hinaus.
    reloadAfterFetch(queryClient, query.queryKey);
  }
  void queryClient.invalidateQueries(histories, { cancelRefetch: false });
  const listKey = shown === null ? null : conversationQueries.list(shown.id).queryKey;
  const sentAt = Date.now();
  try {
    const start = await queryClient.fetchQuery(bootstrapQueries.start(shown?.id ?? null));
    if (changedSince(queryClient, unreadKey, sentAt)) {
      reload(queryClient, unreadKey);
    } else {
      queryClient.setQueryData(unreadKey, start.unread);
    }
    const fetched = await fetchSpaces(undefined, start.spaces);
    if (changedSince(queryClient, spacesKey, sentAt)) {
      reload(queryClient, spacesKey);
    } else {
      queryClient.setQueryData(spacesKey, fetched);
    }
    if (shown === null || listKey === null) {
      return;
    }
    if (start.conversations === undefined) {
      reload(queryClient, listKey);
      return;
    }
    const list = await fetchConversations(shown.id, undefined, start.conversations);
    if (changedSince(queryClient, listKey, sentAt)) {
      reload(queryClient, listKey);
    } else {
      queryClient.setQueryData(listKey, list);
    }
  } catch {
    // Jeder Teil lädt auf seiner eigenen Route nach und zeigt dort, wenn auch das scheitert.
    reload(queryClient, unreadKey);
    reload(queryClient, spacesKey);
    if (listKey !== null) {
      reload(queryClient, listKey);
    }
  }
}
