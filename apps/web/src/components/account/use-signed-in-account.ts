import { useSuspenseQuery } from "@tanstack/react-query";
import { accountQueries } from "@/lib/queries/account";
import type { Account } from "@/types";

// Die angemeldete Person. Die Route `_app` lädt den Account, bevor ihre Ansichten erscheinen.
export function useSignedInAccount(): Account {
  return useSuspenseQuery(accountQueries.current()).data;
}
