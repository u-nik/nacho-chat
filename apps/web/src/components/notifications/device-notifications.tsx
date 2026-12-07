import { BellRing } from "lucide-react";
import { useRef } from "react";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import { useNotificationAccess } from "./use-notification-access";

// Was am Browser hängt und nicht am Account: ob er Benachrichtigungen zeigen darf und ob Web Push für ihn eingerichtet ist.
export function DeviceNotifications() {
  const messages = useMessages();
  const texts = messages.notify.device;
  const { access, push, pushReference, retryPush, asking, allow } = useNotificationAccess();
  const region = useRef<HTMLFieldSetElement>(null);
  // Mit der Antwort des Browsers verschwindet die Schaltfläche: Der Fokus geht auf den Bereich, der jetzt sagt, wie es steht.
  const ask = () =>
    allow((next) => {
      if (next !== "default") {
        region.current?.focus();
      }
    });
  // Während des neuen Versuchs ist die Schaltfläche weg; ebenso.
  const retry = (again: () => void) => {
    region.current?.focus();
    again();
  };
  return (
    // Ziel des Fokus nach der Antwort des Browsers: Als Gruppe mit Namen sagt ein Screenreader, wo er steht.
    <fieldset
      ref={region}
      aria-label={texts.title}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-4 rounded-control"
      data-testid="device-notifications"
      data-access={access}
      data-push={push}
    >
      <Notice
        tone={access === "denied" ? "warning" : "info"}
        role="status"
        testId="notification-access"
        actions={
          access === "default" ? (
            <Button variant="secondary" onClick={ask} disabled={asking} data-testid="notification-allow">
              <BellRing aria-hidden="true" />
              {asking ? texts.asking : texts.allow}
            </Button>
          ) : undefined
        }
      >
        {texts.access[access]}
      </Notice>
      {access === "granted" && (
        <div className="flex flex-col items-start gap-2">
          <p role="status" className="text-caption text-muted" data-testid="push-state">
            {texts.push[push]}
          </p>
          {pushReference !== "" && (
            <p className="text-caption text-muted" data-testid="push-reference">
              {messages.errorView.reference(pushReference)}
            </p>
          )}
          {retryPush !== null && (
            <Button variant="secondary" size="sm" onClick={() => retry(retryPush)} data-testid="push-retry">
              {texts.retry}
            </Button>
          )}
        </div>
      )}
    </fieldset>
  );
}
