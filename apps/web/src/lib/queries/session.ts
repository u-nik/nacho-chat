import type { QueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { create } from "zustand";
import { showAppBadge, tellWorker, unsubscribeFromPush } from "@/lib/browser-notifications";
import { leaveCall } from "@/lib/call-session";
import { forgetClips } from "@/lib/clip-recorder";
import { clearAccountStorage } from "@/lib/storage";
import { showMessages } from "@/messages";
import { accountQueries } from "./account";
import { forgetDrafts } from "./draft-store";

// Whether the session has ended while the app is still the page: it shows nothing then (src/routes/_app.tsx).
export const useSessionEnd = create<{ ended: boolean }>(() => ({ ended: false }));

// End of the session in this tab: what the device remembered for the account and all loaded data disappear. The person
// leaves the call they are in or just joining, which turns off the microphone, camera and screen in use; the server takes
// them out of it as well (3.29). A clip that is recorded or waits goes too (3.7). The service worker forgets what it has
// shown, and the browser unsubscribes from its push service: the address belonged to the session, which no longer exists.
// The app's icon no longer counts anything.
export function forgetSession(queryClient: QueryClient): void {
  const account = queryClient.getQueryData(accountQueries.current().queryKey);
  forgetDrafts();
  if (account !== undefined) {
    clearAccountStorage(account.id);
  }
  // The views go before the data: one that rendered again until the next page is there would ask the server for it,
  // without a session, and show that it refuses.
  flushSync(() => {
    void leaveCall();
    useSessionEnd.setState({ ended: true });
  });
  forgetClips();
  void tellWorker({ type: "forget" });
  void showAppBadge(0);
  void unsubscribeFromPush();
  queryClient.clear();
  // What comes next is a page without an account: it speaks the browser's language.
  void showMessages(undefined);
}
