import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { appSignInLink, isAppSignIn } from "@/lib/desktop-protocol";
import { accountQueries } from "@/lib/queries/account";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// Where api's route of the app sign-in begins (apps/server/internal/auth/handlers.go): it signs the browser in first
// if it has no session yet, and leads back here.
const APP_SIGN_IN_PATH = "/auth/app";

const searchSchema = z.object({
  challenge: z.string().catch(""),
  state: z.string().catch(""),
});

export const Route = createFileRoute("/app-sign-in")({
  validateSearch: searchSchema,
  component: AppSignIn,
});

// Where api sends the system browser when the desktop app asks for a sign-in (docs/specification.md 5.3). Nothing
// reaches the app before the person confirms here, as whom: only then does the page get a code for the app's
// challenge and open the app with it. The browser asks before it opens the app; if they declined, or the question went
// by, the button opens it again.
function AppSignIn() {
  const messages = useMessages();
  const texts = messages.appSignIn;
  const { challenge, state } = Route.useSearch();
  const valid = isAppSignIn(challenge, state);
  const account = useQuery({ ...accountQueries.current(), enabled: valid });
  const issue = $api.useMutation("post", "/api/v1/session/app-codes");
  const link = issue.data === undefined ? null : appSignInLink(window.location.host, issue.data.code, state);

  const confirm = () => {
    issue.mutate(
      { body: { challenge } },
      {
        onSuccess: ({ code }) => {
          const opened = appSignInLink(window.location.host, code, state);
          if (opened !== null) {
            window.location.assign(opened);
          }
        },
      },
    );
  };

  if (!valid || (issue.data !== undefined && link === null)) {
    return (
      <CenteredPage title={texts.title} testId="app-sign-in">
        <p className="text-muted" data-testid="app-sign-in-invalid">
          {texts.invalid}
        </p>
        <div>
          <Link to="/" className={buttonVariants({ variant: "secondary" })}>
            {texts.stay}
          </Link>
        </div>
      </CenteredPage>
    );
  }

  if (link !== null) {
    return (
      <CenteredPage title={texts.title} testId="app-sign-in">
        <p className="text-muted">{texts.done}</p>
        <div className="flex flex-wrap gap-3">
          <a href={link} className={buttonVariants()} data-testid="app-sign-in-open">
            <ExternalLink aria-hidden="true" />
            {texts.open}
          </a>
          <Link to="/" className={buttonVariants({ variant: "secondary" })}>
            {texts.stay}
          </Link>
        </div>
      </CenteredPage>
    );
  }

  if (account.isError) {
    return (
      <CenteredPage title={texts.title} testId="app-sign-in">
        {hasErrorCode(account.error, "unauthenticated") ? (
          <>
            <p className="text-muted" data-testid="app-sign-in-signed-out">
              {texts.signedOut}
            </p>
            <div>
              <a href={`${APP_SIGN_IN_PATH}?${new URLSearchParams({ challenge, state })}`} className={buttonVariants()}>
                {texts.signIn}
              </a>
            </div>
          </>
        ) : (
          <div data-testid="app-sign-in-error">
            <ErrorPanel error={account.error} onRetry={() => void account.refetch()} />
          </div>
        )}
      </CenteredPage>
    );
  }

  return (
    <CenteredPage title={texts.title} testId="app-sign-in">
      {account.data === undefined ? (
        <p role="status" className="text-muted" data-testid="pending">
          {messages.loading}
        </p>
      ) : (
        <>
          <p data-testid="app-sign-in-account">{texts.question(account.data.email)}</p>
          <p className="text-muted">{texts.hint}</p>
        </>
      )}
      {issue.isError && <ErrorNote error={issue.error} testId="app-sign-in-error" />}
      <div className="flex flex-wrap gap-3">
        <Button
          onClick={confirm}
          disabled={account.data === undefined || issue.isPending}
          data-testid="app-sign-in-confirm"
        >
          {texts.confirm}
        </Button>
        <Link to="/" className={buttonVariants({ variant: "secondary" })} data-testid="app-sign-in-cancel">
          {texts.cancel}
        </Link>
      </div>
    </CenteredPage>
  );
}
