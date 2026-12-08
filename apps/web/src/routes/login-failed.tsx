import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { buttonVariants } from "@/components/ui/button";
import { LOGIN_FAILED_REASONS, loginHref } from "@/lib/auth";
import { publicConfig } from "@/lib/public-config";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// An unknown reason counts as "unavailable", so that an older client survives new reasons from api.
const searchSchema = z.object({
  reason: z.enum(LOGIN_FAILED_REASONS).catch("unavailable"),
});

export const Route = createFileRoute("/login-failed")({
  validateSearch: searchSchema,
  component: LoginFailed,
});

function LoginFailed() {
  const messages = useMessages();
  const { reason } = Route.useSearch();
  return (
    <CenteredPage title={messages.loginFailed.title} testId="login-failed">
      <p data-testid="login-failed-reason" data-reason={reason}>
        {messages.loginFailed.reasons[reason]}
      </p>
      <div className="flex flex-wrap gap-3">
        <a href={loginHref("/")} className={buttonVariants()}>
          {messages.loginFailed.retry}
        </a>
        {publicConfig.registration && (
          <a
            href={loginHref("/", "register")}
            className={buttonVariants({ variant: "secondary" })}
            data-testid="login-failed-register"
          >
            {messages.loginFailed.register}
          </a>
        )}
      </div>
    </CenteredPage>
  );
}
