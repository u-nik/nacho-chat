import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { buttonVariants } from "@/components/ui/button";
import { LOGIN_FAILED_REASONS, loginHref } from "@/lib/auth";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// Ein unbekannter Grund gilt als „nicht erreichbar“, damit ein älterer Client neue Gründe von api übersteht.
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
        <a href={loginHref("/", "register")} className={buttonVariants({ variant: "secondary" })}>
          {messages.loginFailed.register}
        </a>
      </div>
    </CenteredPage>
  );
}
