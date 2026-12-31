import { useEffect, useMemo } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import type { ReadableSeconds } from "@/constants/self-deleting";
import {
  beginOrdinary,
  choiceKey,
  choose,
  followChoice,
  storedChoice,
  useSelfDeletingStore,
} from "@/lib/self-deleting-store";

interface ReadableChoice {
  // For how long the next message of the composer is readable once somebody opens it, null for an ordinary one.
  readableSeconds: ReadableSeconds | null;
  chooseReadable: (seconds: ReadableSeconds | null) => void;
  // The text went out: the next message is an ordinary one again.
  backToOrdinary: () => void;
}

// Whether what is written in a composer (`placeKey`) deletes itself (specification 3.7).
export function useReadableChoice(place: string): ReadableChoice {
  const { id: accountId } = useSignedInAccount();
  const key = choiceKey(accountId, place);
  const kept = useMemo(() => storedChoice(accountId, place), [accountId, place]);
  const chosen = useSelfDeletingStore((state) => state.places[key]);
  useEffect(() => followChoice(key), [key]);
  return {
    readableSeconds: chosen === undefined ? kept : chosen,
    chooseReadable: (seconds) => choose(accountId, place, seconds),
    backToOrdinary: () => beginOrdinary(accountId, place),
  };
}
