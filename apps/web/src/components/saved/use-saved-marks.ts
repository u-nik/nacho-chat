import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { savedQueries } from "@/lib/queries/saved";
import { marksByMessage } from "@/lib/saved";
import type { SavedMessageMark } from "@/types";

const NONE: ReadonlyMap<string, SavedMessageMark> = new Map();

// What the person saved in the Space, by message. Until it has loaded, nothing counts as saved: saving such a message
// again changes nothing on the server, and the "Saved" view shows it if loading fails.
export function useSavedMarks(spaceId: string): ReadonlyMap<string, SavedMessageMark> {
  const { data } = useQuery(savedQueries.marks(spaceId));
  return useMemo(() => (data === undefined ? NONE : marksByMessage(data)), [data]);
}
