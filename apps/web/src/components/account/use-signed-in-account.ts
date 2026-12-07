import { useSuspenseQuery } from "@tanstack/react-query";
import { accountQueries } from "@/lib/queries/account";
import type { Account } from "@/types";

// The signed-in person. The route `_app` loads the account before its views appear.
export function useSignedInAccount(): Account {
  return useSuspenseQuery(accountQueries.current()).data;
}
