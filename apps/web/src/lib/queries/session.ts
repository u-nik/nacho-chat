import type { QueryClient } from "@tanstack/react-query";
import { showAppBadge, tellWorker, unsubscribeFromPush } from "@/lib/browser-notifications";
import { clearAccountStorage } from "@/lib/storage";
import { accountQueries } from "./account";

// End of the session in this tab: what the device remembered for the account and all loaded data disappear. The service
// worker forgets what it has shown, and the browser unsubscribes from its push service: the address belonged to the
// session, which no longer exists. The app's icon no longer counts anything.
export function forgetSession(queryClient: QueryClient): void {
  const account = queryClient.getQueryData(accountQueries.current().queryKey);
  if (account !== undefined) {
    clearAccountStorage(account.id);
  }
  void tellWorker({ type: "forget" });
  void showAppBadge(0);
  void unsubscribeFromPush();
  queryClient.clear();
}
