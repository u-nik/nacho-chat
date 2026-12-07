import { BellRing } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Button } from "@/components/ui/button";
import { focusFirstIn } from "@/lib/focus";
import { readAccountValue, writeAccountValue } from "@/lib/storage";
import { useMessages } from "@/messages";
import { useNotificationAccess } from "./use-notification-access";

interface NotificationPromptProps {
  // What comes after the bar: if the bar disappears while it has focus, focus goes there to the first operable element,
  // as with Tab.
  next: RefObject<HTMLElement | null>;
}

// The bar above the content that invites the person to allow notifications (3.14). It is shown only as long as this
// browser has not been asked yet, the person wants notifications in the browser or by Web Push in the profile, and they
// have not hidden the bar in this browser. The browser asks only after the click.
export function NotificationPrompt({ next }: NotificationPromptProps) {
  const messages = useMessages();
  const texts = messages.notify.prompt;
  const account = useSignedInAccount();
  const { access, asking, allow } = useNotificationAccess();
  const [hidden, setHidden] = useState(() => readAccountValue(account.id, "notification-prompt") !== null);
  const bar = useRef<HTMLElement>(null);
  const handOver = useRef(false);
  const wanted = account.notifications.browser || account.notifications.push;
  const shown = access === "default" && wanted && !hidden;

  useEffect(() => {
    if (shown || !handOver.current) {
      return;
    }
    handOver.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      focusFirstIn(next.current);
    }
  }, [shown, next]);

  if (!shown) {
    return null;
  }
  // Whether the bar has focus before it disappears.
  const leaving = () => {
    handOver.current = bar.current?.contains(document.activeElement) ?? false;
  };
  return (
    <section
      ref={bar}
      aria-label={texts.label}
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface-raised px-4 py-2"
      data-testid="notification-prompt"
    >
      <BellRing aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <p className="min-w-0 flex-1 text-caption">{texts.text}</p>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={asking}
          onClick={() =>
            allow((answer) => {
              if (answer === "default") {
                return;
              }
              leaving();
              if (answer === "granted") {
                toast.success(texts.allowed, { testId: "toast-notifications-allowed" });
              } else {
                toast.info(messages.notify.device.access[answer], { testId: "toast-notifications-blocked" });
              }
            })
          }
          data-testid="notification-prompt-allow"
        >
          {asking ? messages.notify.device.asking : texts.allow}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={asking}
          onClick={() => {
            leaving();
            writeAccountValue(account.id, "notification-prompt", "hidden");
            setHidden(true);
          }}
          data-testid="notification-prompt-dismiss"
        >
          {texts.dismiss}
        </Button>
      </div>
    </section>
  );
}
