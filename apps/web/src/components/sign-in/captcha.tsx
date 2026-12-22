import type {} from "altcha/types/react";
import { useCallback, useEffect, useState } from "react";
import { useLocale, useMessages } from "@/messages";

interface CaptchaProps {
  // What the widget found, or "" while it has found nothing (again).
  onPayload: (payload: string) => void;
  // A new value starts the widget over: a solution counts once, and a second request needs a new one.
  round: number;
}

interface StateChange {
  state: string;
  payload?: string;
}

// The captcha of the registration: the widget solves the challenge of api as soon as it loads, while the person types.
export function Captcha({ onPayload, round }: CaptchaProps) {
  const texts = useMessages().signIn.registration;
  const locale = useLocale();
  const [loaded, setLoaded] = useState<"pending" | "ready" | "failed">("pending");
  const [challengePath, setChallengePath] = useState("");

  useEffect(() => {
    let cancelled = false;
    import("@/lib/captcha-widget").then(
      (module) => {
        if (!cancelled) {
          setChallengePath(module.CHALLENGE_PATH);
          setLoaded("ready");
        }
      },
      () => {
        if (!cancelled) {
          setLoaded("failed");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // The widget of every round is a new element; the listener comes and goes with it.
  const attach = useCallback(
    (element: HTMLElement | null) => {
      if (element === null) {
        return;
      }
      const listener = (event: Event) => {
        const detail = (event as CustomEvent<StateChange>).detail;
        onPayload(detail.state === "verified" ? (detail.payload ?? "") : "");
      };
      element.addEventListener("statechange", listener);
      return () => element.removeEventListener("statechange", listener);
    },
    [onPayload],
  );

  if (loaded === "failed") {
    return (
      <p role="alert" className="text-caption text-danger" data-testid="captcha-failed">
        {texts.captchaFailed}
      </p>
    );
  }
  if (loaded === "pending") {
    return (
      <p role="status" className="text-caption text-muted" data-testid="captcha-pending">
        {texts.captchaPending}
      </p>
    );
  }
  return (
    <fieldset key={round} data-testid="captcha">
      <legend className="sr-only">{texts.captcha}</legend>
      <altcha-widget ref={attach} challenge={challengePath} auto="onload" language={locale} />
    </fieldset>
  );
}
