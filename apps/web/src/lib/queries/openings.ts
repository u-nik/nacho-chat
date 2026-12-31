import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import type { OpenedMessage } from "@/types";
import { reloadAfterFetch, reloadChanged } from "./changes";

const LIST_PATH = "/api/v1/spaces/{spaceId}/message-openings" satisfies keyof paths;
const COUNT_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/openings" satisfies keyof paths;
const OPEN_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/opening" satisfies keyof paths;

const PAGE_SIZE = 100;

// The self-deleting messages the person has opened (specification 3.7), by message: until when they can read each, by the
// clock of this device. What the messages say is in no query.
export type Openings = ReadonlyMap<string, number>;

async function fetchOpenings(spaceId: string, signal: AbortSignal): Promise<Openings> {
  const openings = new Map<string, number>();
  let cursor: string | null = null;
  do {
    const asked = Date.now();
    const { data }: Awaited<ReturnType<typeof fetchPage>> = await fetchPage(spaceId, cursor, signal);
    for (const { messageId, secondsLeft } of data?.items ?? []) {
      openings.set(messageId, asked + secondsLeft * 1000);
    }
    cursor = data?.nextCursor ?? null;
  } while (cursor !== null);
  return openings;
}

function fetchPage(spaceId: string, cursor: string | null, signal: AbortSignal) {
  return api.GET(LIST_PATH, {
    params: { path: { spaceId }, query: { limit: PAGE_SIZE, ...(cursor === null ? {} : { cursor }) } },
    signal,
  });
}

export const openingQueries = {
  own: (spaceId: string) =>
    queryOptions({
      queryKey: $api.queryOptions("get", LIST_PATH, { params: { path: { spaceId } } }).queryKey as readonly unknown[],
      queryFn: ({ signal }) => fetchOpenings(spaceId, signal),
      // Events keep it current (src/lib/realtime).
      staleTime: Number.POSITIVE_INFINITY,
      // A map is no JSON: every answer is a new one.
      structuralSharing: false,
    }),
  // How many have opened a message, of how many who may; only its author asks.
  count: (spaceId: string, conversationId: string, messageId: string) =>
    $api.queryOptions("get", COUNT_PATH, { params: { path: { spaceId, conversationId, messageId } } }),
};

// The person has opened a message, perhaps on another device.
export function reloadOpenings(queryClient: QueryClient, spaceId: string): void {
  reloadChanged(queryClient, openingQueries.own(spaceId).queryKey);
}

// The person has opened a message here: the list knows it before the event says so. Without a list, the event or the
// next question brings it.
export function noteOpened(queryClient: QueryClient, spaceId: string, messageId: string, until: number): void {
  queryClient.setQueryData<Openings>(openingQueries.own(spaceId).queryKey, (openings) =>
    openings === undefined ? openings : new Map(openings).set(messageId, until),
  );
}

export interface OpeningCount {
  opened: number;
  readers: number;
}

// Somebody has opened the person's message. Two events can arrive the wrong way round: the number only grows.
export function applyOpened(
  queryClient: QueryClient,
  place: { spaceId: string; conversationId: string; messageId: string },
  count: OpeningCount,
): void {
  const { queryKey } = openingQueries.count(place.spaceId, place.conversationId, place.messageId);
  queryClient.setQueryData<OpeningCount>(queryKey, (current) =>
    current === undefined || current.opened > count.opened ? current : { ...current, ...count },
  );
  reloadAfterFetch(queryClient, queryKey);
}

export interface OpenedText {
  text: OpenedMessage;
  // Until when the person can read it, by the clock of this device: counted from the question, not from the answer.
  until: number;
}

// Opens a self-deleting message, or asks again for what it says. A call of its own and neither query nor mutation: both
// would keep the text in the cache after it is over.
export async function openMessage(spaceId: string, conversationId: string, messageId: string): Promise<OpenedText> {
  const asked = Date.now();
  const { data } = await api.POST(OPEN_PATH, { params: { path: { spaceId, conversationId, messageId } } });
  if (data === undefined) {
    throw clientError("unknown", "Response without body");
  }
  return { text: data, until: asked + data.secondsLeft * 1000 };
}
