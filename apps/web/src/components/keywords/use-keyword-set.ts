import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { type KeywordSet, keywordSet } from "@/lib/keywords";
import { keywordQueries } from "@/lib/queries/keywords";

const NONE: readonly string[] = [];

// The person's keywords in the Space, for marking them in messages. Until they have loaded, and where loading fails,
// nothing is marked: the messages do not wait for it, and the "Notifications" view shows the error.
export function useKeywordSet(spaceId: string): KeywordSet {
  const { data } = useQuery(keywordQueries.list(spaceId));
  const keywords = data?.keywords ?? NONE;
  return useMemo(() => keywordSet(keywords), [keywords]);
}
