import type { QueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { showAppBadge, tellWorker, unsubscribeFromPush } from "@/lib/browser-notifications";
import { leaveCall } from "@/lib/call-session";
import { forgetClips } from "@/lib/clip-recorder";
import { clearAccountStorage } from "@/lib/storage";
import { accountQueries } from "./account";

// End of the session in this tab: what the device remembered for the account and all loaded data disappear. The person
// leaves the call they are in or just joining, which turns off the microphone, camera and screen in use; the server takes
// them out of it as well (3.29). A clip that is recorded or waits goes too (3.7). The service worker forgets what it has
// shown, and the browser unsubscribes from its push service: the address belonged to the session, which no longer exists.
// The app's icon no longer counts anything.
export function forgetSession(queryClient: QueryClient): void {
  const account = queryClient.getQueryData(accountQueries.current().queryKey);
  if (account !== undefined) {
    clearAccountStorage(account.id);
  }
  // Rendered before the data goes: the views of the call would otherwise ask the server for it again, without a session,
  // and show for a moment that it refuses.
  flushSync(() => void leaveCall());
  forgetClips();
  void tellWorker({ type: "forget" });
  void showAppBadge(0);
  void unsubscribeFromPush();
  queryClient.clear();
}
