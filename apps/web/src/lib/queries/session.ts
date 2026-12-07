import type { QueryClient } from "@tanstack/react-query";
import { tellWorker, unsubscribeFromPush } from "@/lib/browser-notifications";
import { clearAccountStorage } from "@/lib/storage";
import { accountQueries } from "./account";

// Ende der Session in diesem Tab: Was am Gerät zum Account gemerkt war und alle geladenen Daten verschwinden. Der Service Worker vergisst, was er gezeigt hat, und der Browser meldet sich bei seinem Push-Dienst ab: Die Adresse gehörte zur Session, die es nicht mehr gibt.
export function forgetSession(queryClient: QueryClient): void {
  const account = queryClient.getQueryData(accountQueries.current().queryKey);
  if (account !== undefined) {
    clearAccountStorage(account.id);
  }
  void tellWorker({ type: "forget" });
  void unsubscribeFromPush();
  queryClient.clear();
}
