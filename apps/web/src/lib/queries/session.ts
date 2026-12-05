import type { QueryClient } from "@tanstack/react-query";
import { clearAccountStorage } from "@/lib/storage";
import { accountQueries } from "./account";

// Ende der Session in diesem Tab: Was am Gerät zum Account gemerkt war und alle geladenen Daten verschwinden.
export function forgetSession(queryClient: QueryClient): void {
  const account = queryClient.getQueryData(accountQueries.current().queryKey);
  if (account !== undefined) {
    clearAccountStorage(account.id);
  }
  queryClient.clear();
}
