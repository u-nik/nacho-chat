import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Button, buttonVariants } from "@/components/ui/button";
import { hasErrorCode } from "@/lib/api/errors";
import { isAppSignIn } from "@/lib/desktop-protocol";
import { accountQueries } from "@/lib/queries/account";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// Routes of api's app sign-in (apps/server/internal/auth/handlers.go): where it begins, which signs the browser in
// first if it has no session yet and leads back here, and where the confirmation goes.
const APP_SIGN_IN_PATH = "/auth/app";
const APP_CONFIRM_PATH = "/auth/app/confirm";

const searchSchema = z.object({
  challenge: z.string().catch(""),
  state: z.string().catch(""),
  // Set by api when the session's account was no longer the one the page had named. A flag as `true`, as the router
  // reads it from the address; anything else counts as not given.
  changed: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/app-sign-in")({
  validateSearch: searchSchema,
  component: AppSignIn,
});

// Where api sends the system browser when the desktop app asks for a sign-in (docs/specification.md 5.3). Nothing
// reaches the app before the person confirms here, as whom. The confirmation is a form that the browser sends as a
// navigation of the whole page: api answers with the link that opens the app with a code, which no script of the page
// sees. The browser asks before it opens the app; if they declined, or the question went by, the same form once more
// gets a new code.
function AppSignIn() {
  const messages = useMessages();
  const texts = messages.appSignIn;
  const { challenge, state, changed } = Route.useSearch();
  const valid = isAppSignIn(challenge, state);
  const account = useQuery({ ...accountQueries.current(), enabled: valid });
  const [sent, setSent] = useState(false);

  if (!valid) {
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

  return (
    <CenteredPage title={texts.title} testId="app-sign-in">
      {/* Whatever has focus and goes (the error giving way to loading on retry) leaves it in the card. */}
      <FocusKeeper className="gap-4">
        {account.isError ? (
          hasErrorCode(account.error, "unauthenticated") ? (
            <>
              <p className="text-muted" data-testid="app-sign-in-signed-out">
                {texts.signedOut}
              </p>
              <div>
                <a
                  href={`${APP_SIGN_IN_PATH}?${new URLSearchParams({ challenge, state })}`}
                  className={buttonVariants()}
                >
                  {texts.signIn}
                </a>
              </div>
            </>
          ) : (
            <div data-testid="app-sign-in-error">
              <ErrorPanel error={account.error} onRetry={() => void account.refetch()} />
            </div>
          )
        ) : account.data === undefined ? (
          <p role="status" className="text-muted" data-testid="pending">
            {messages.loading}
          </p>
        ) : (
          <>
            {changed === true && !sent && (
              <p
                role="alert"
                className="flex items-start gap-3 rounded-control border border-warning bg-warning/10 p-3"
                data-testid="app-sign-in-changed"
              >
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
                {texts.changed}
              </p>
            )}
            {/* role=status: a screen reader hears that the page has done its part, without the focus moving. */}
            <div role="status" className="flex flex-col gap-4">
              {sent ? (
                <p className="text-muted" data-testid="app-sign-in-done">
                  {texts.done}
                </p>
              ) : (
                <>
                  <p data-testid="app-sign-in-account">{texts.question({ email: account.data.email })}</p>
                  <p className="text-muted">{texts.hint}</p>
                </>
              )}
            </div>
            {/* The same form and the same button before and after: the browser sends only a form that is still in the
                document, and the focus stays where it was. */}
            <form method="post" action={APP_CONFIRM_PATH} onSubmit={() => setSent(true)}>
              <input type="hidden" name="challenge" value={challenge} />
              <input type="hidden" name="state" value={state} />
              <input type="hidden" name="account" value={account.data.id} />
              <div className="flex flex-wrap gap-3">
                <Button type="submit" data-testid={sent ? "app-sign-in-open" : "app-sign-in-confirm"}>
                  {sent && <ExternalLink aria-hidden="true" />}
                  {sent ? texts.open : texts.confirm}
                </Button>
                <Link to="/" className={buttonVariants({ variant: "secondary" })} data-testid="app-sign-in-cancel">
                  {sent ? texts.stay : texts.cancel}
                </Link>
              </div>
            </form>
          </>
        )}
      </FocusKeeper>
    </CenteredPage>
  );
}
