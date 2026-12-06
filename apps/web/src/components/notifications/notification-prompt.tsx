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
  // Was nach der Leiste kommt: Verschwindet sie mit dem Fokus, geht er dort an das erste bedienbare Element, wie mit Tab.
  next: RefObject<HTMLElement | null>;
}

// Die Leiste über dem Inhalt, die zum Erlauben der Benachrichtigungen einlädt (3.14). Sie steht nur da, solange dieser Browser noch nicht gefragt wurde, die Person im Profil Benachrichtigungen im Browser oder per Web Push will und sie die Leiste in diesem Browser nicht ausgeblendet hat. Der Browser fragt erst auf den Klick hin.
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
  // Ob die Leiste den Fokus hat, bevor sie verschwindet.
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
