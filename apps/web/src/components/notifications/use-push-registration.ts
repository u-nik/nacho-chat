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

// Hält die Anmeldung dieses Browsers für Web Push auf dem Stand von Erlaubnis und Profil: Mit beidem meldet er sich bei seinem Push-Dienst an und nennt dem Server die Adresse; fällt eines weg, meldet er sich ab. Die Adresse gehört zur Session; nach jeder Anmeldung nennt der Browser sie neu. Was scheitert, sagt das Profil mit dem, woran es lag, und die Person kann es dort noch einmal versuchen.
export function usePushRegistration(enabled: boolean): void {
  const access = useNotificationStore((state) => state.access);
  const setPush = useNotificationStore((state) => state.setPush);
  const setRetry = useNotificationStore((state) => state.setRetryPush);
  const wanted = wantsPush(access, enabled);
  const configuration = useQuery({ ...notificationQueries.pushConfiguration(), enabled: wanted });
  const { mutateAsync: signUp } = $api.useMutation("put", SUBSCRIPTION_PATH, {
    // Antwortet der Server gerade nicht, versucht der Browser es von selbst noch einmal.
    retry: (failures, error) => failures < PUSH_SIGN_UP_RETRIES && isRetryable(error),
  });
  const { mutateAsync: signOff } = $api.useMutation("delete", SUBSCRIPTION_PATH);
  // undefined: noch nicht geladen. null: Die Umgebung bietet kein Web Push an.
  const serverKey = configuration.data?.applicationServerKey;
  // Nur solange es keine Antwort gibt und keine unterwegs ist: Ein späteres Nachladen, das scheitert, nimmt die frühere nicht weg.
  const unknown = configuration.isError && !configuration.isFetching && configuration.data === undefined;
  const problem = unknown ? requestIdOf(configuration.error) : "";
  const { refetch } = configuration;
  // Die Läufe folgen einander: An- und Abmelden sind je zwei Schritte, beim Push-Dienst und beim Server, und ein Lauf, der zwischen ihnen überholt würde, meldete ab, was der nächste eben angemeldet hat.
  const runs = useRef<Promise<void>>(Promise.resolve());
  // Der Lauf zum jetzigen Stand, für die Bitte der Person, es noch einmal zu versuchen.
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
          // Dem Server sagt es nur ein Browser, der angemeldet war: Sonst kennt der keine Adresse von ihm.
          if (await unsubscribeFromPush()) {
            // Erfährt es der Server nicht, vergisst er die Adresse mit dem nächsten Push: Der Push-Dienst kennt sie nicht mehr.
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
        // Ein Lauf, den der nächste schon abgelöst hat, bevor er begann, fängt nicht mehr an.
        if (!current) {
          return;
        }
        try {
          await settle();
        } catch {
          // Was scheitert, zeigt das Profil am Stand von Web Push; die Anwendung läuft ohne.
          report("failed");
        }
      });
    };
    again.current = () => {
      if (unknown) {
        // Der Schlüssel des Servers fehlt: Was die neue Frage bringt, löst den nächsten Lauf aus.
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
