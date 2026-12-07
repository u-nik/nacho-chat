import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { PUSH_SIGN_UP_RETRIES } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { isRetryable, requestIdOf } from "@/lib/api/errors";
import { pushSupported, subscribeToPush, unsubscribeFromPush } from "@/lib/browser-notifications";
import { useNotificationStore } from "@/lib/notification-store";
import { type PushState, pushStep, wantsPush } from "@/lib/notifications";
import { notificationQueries } from "@/lib/queries/notifications";

const SUBSCRIPTION_PATH = "/api/v1/session/push-subscription";

// Keeps this browser's Web Push registration in line with the permission and the profile: with both, it subscribes with
// its push service and tells the server the address; if either goes away, it unsubscribes. The address belongs to the
// session; after every sign-in the browser tells it again. Whatever fails is shown in the profile with its cause, and
// the person can try again there.
export function usePushRegistration(enabled: boolean): void {
  const access = useNotificationStore((state) => state.access);
  const setPush = useNotificationStore((state) => state.setPush);
  const setRetry = useNotificationStore((state) => state.setRetryPush);
  const wanted = wantsPush(access, enabled);
  const configuration = useQuery({ ...notificationQueries.pushConfiguration(), enabled: wanted });
  const { mutateAsync: signUp } = $api.useMutation("put", SUBSCRIPTION_PATH, {
    // If the server is not answering right now, the browser tries again by itself.
    retry: (failures, error) => failures < PUSH_SIGN_UP_RETRIES && isRetryable(error),
  });
  const { mutateAsync: signOff } = $api.useMutation("delete", SUBSCRIPTION_PATH);
  // undefined: not loaded yet. null: the environment does not offer Web Push.
  const serverKey = configuration.data?.applicationServerKey;
  // Only as long as there is no response and none is on its way: a later reload that fails does not take away the
  // earlier one.
  const unknown = configuration.isError && !configuration.isFetching && configuration.data === undefined;
  const problem = unknown ? requestIdOf(configuration.error) : "";
  const { refetch } = configuration;
  // The runs follow one another: subscribing and unsubscribing are two steps each, at the push service and at the
  // server, and a run that was overtaken between them would unsubscribe what the next one has just subscribed.
  const runs = useRef<Promise<void>>(Promise.resolve());
  // The run for the current state, for when the person asks to try again.
  const again = useRef<() => void>(() => undefined);

  useEffect(() => {
    let current = true;
    const report = (state: PushState, reference = "") => {
      if (current) {
        setPush(state, reference);
      }
    };
    const settle = async () => {
      switch (pushStep({ supported: pushSupported(), wanted, unknown, serverKey })) {
        case "unsupported":
          report("unsupported");
          return;
        case "leave":
          // Only a browser that was subscribed tells the server: otherwise the server knows no address of it.
          if (await unsubscribeFromPush()) {
            // If the server does not learn of it, it forgets the address with the next push: the push service no longer
            // knows it.
            await signOff({}).catch(() => undefined);
          }
          report("off");
          return;
        case "failed":
          report("failed", problem);
          return;
        case "wait":
          report("pending");
          return;
        case "unavailable":
          report("unavailable");
          return;
        case "join": {
          if (typeof serverKey !== "string") {
            return;
          }
          report("pending");
          const endpoint = await subscribeToPush(serverKey);
          if (endpoint === null) {
            report("refused");
            return;
          }
          try {
            await signUp({ body: { endpoint } });
          } catch (error) {
            report("failed", requestIdOf(error));
            return;
          }
          report("on");
        }
      }
    };
    const queue = () => {
      runs.current = runs.current.then(async () => {
        // A run that the next one has already superseded before it began does not start anymore.
        if (!current) {
          return;
        }
        try {
          await settle();
        } catch {
          // Whatever fails is shown in the profile under the Web Push state; the application runs without it.
          report("failed");
        }
      });
    };
    again.current = () => {
      if (unknown) {
        // The server's key is missing: whatever the new request brings triggers the next run.
        void refetch();
        return;
      }
      queue();
    };
    queue();
    return () => {
      current = false;
    };
  }, [wanted, serverKey, unknown, problem, signUp, signOff, setPush, refetch]);

  useEffect(() => {
    setRetry(() => again.current());
    return () => setRetry(null);
  }, [setRetry]);
}
