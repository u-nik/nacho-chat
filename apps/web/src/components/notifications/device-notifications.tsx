import { BellRing } from "lucide-react";
import { useRef } from "react";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import { useNotificationAccess } from "./use-notification-access";

// What belongs to the browser and not to the account: whether it may show notifications and whether Web Push is set up
// for it.
export function DeviceNotifications() {
  const messages = useMessages();
  const texts = messages.notify.device;
  const { access, push, pushReference, retryPush, asking, allow } = useNotificationAccess();
  const region = useRef<HTMLFieldSetElement>(null);
  // With the browser's answer the button disappears: focus goes to the area that now says how things stand.
  const ask = () =>
    allow((next) => {
      if (next !== "default") {
        region.current?.focus();
      }
    });
  // During the retry the button is gone; likewise.
  const retry = (again: () => void) => {
    region.current?.focus();
    again();
  };
  return (
    // Target of focus after the browser's answer: as a named group, it tells a screen reader where it is.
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
              {messages.errorView.reference({ requestId: pushReference })}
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
