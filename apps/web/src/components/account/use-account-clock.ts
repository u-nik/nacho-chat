import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { timeZoneName } from "@/lib/format";
import { accountQueries } from "@/lib/queries/account";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { followsBrowserZone, nextQuietChange, quietCheckDelay } from "@/lib/quiet";
import type { Account } from "@/types";

// What the account does by the clock (docs/specification.md 3.14). Pauses and working hours begin and end by
// themselves, which no event says: the account loads again then. And its time zone follows the browser until the person
// chooses one: the tab names its own when it starts, or once the account has a name, and when it comes to the front.
// Nothing waits for that, and nothing reports it: if it fails, the next time brings it.
export function useAccountClock(account: Account): void {
  const queryClient = useQueryClient();
  const accountKey = accountQueries.current().queryKey;
  const next = nextQuietChange(account.quietTime);
  const reload = useEffectEvent(() => void queryClient.invalidateQueries({ queryKey: accountKey, exact: true }));

  useEffect(() => {
    if (next === null) {
      return;
    }
    const at = Date.parse(next);
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const now = Date.now();
      if (now >= at) {
        reload();
      }
      timer = setTimeout(check, quietCheckDelay(at, now));
    };
    check();
    return () => clearTimeout(timer);
  }, [next]);

  const stampBefore = useRef("");
  // A zone the server does not know: this tab does not name it again.
  const refused = useRef<string | null>(null);
  const { mutate, isPending } = $api.useMutation("patch", "/api/v1/account", {
    onSuccess: (saved) => adoptResponse(queryClient, accountKey, saved, stampBefore.current),
    onError: (error, { body }) => {
      if (hasErrorCode(error, "precondition_failed")) {
        reload();
      } else if (hasErrorCode(error, "invalid_request")) {
        refused.current = body.timeZone ?? null;
      }
    },
  });
  const follow = useEffectEvent(() => {
    const zone = timeZoneName();
    if (
      document.visibilityState === "visible" &&
      !isPending &&
      refused.current !== zone &&
      followsBrowserZone(account, zone)
    ) {
      stampBefore.current = cacheStamp(queryClient, accountKey);
      mutate({ params: { header: { "If-Match": account.etag } }, body: { timeZone: zone, timeZoneChosen: false } });
    }
  });
  const named = account.name !== "";
  useEffect(() => {
    if (!named) {
      return;
    }
    follow();
    const onVisible = () => follow();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [named]);
}
