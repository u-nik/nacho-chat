import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import type { Account, ConversationList, SpaceList } from "@/types";
import { accountQueries } from "./account";
import { conversationQueries, fetchConversations } from "./conversations";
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
