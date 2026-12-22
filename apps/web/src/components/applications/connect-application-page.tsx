import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { buttonVariants } from "@/components/ui/button";
import { hasErrorCode } from "@/lib/api/errors";
import { continueAuthorization, loginHref } from "@/lib/auth";
import { CONNECT_ENDINGS, type ConnectEnding, type ConnectProblem } from "@/lib/connect-application";
import { accountQueries } from "@/lib/queries/account";
import { useMessages } from "@/messages";
import { ConnectForm } from "./connect-form";

interface ConnectApplicationPageProps {
  request?: string | undefined;
  continue?: string | undefined;
  problem?: ConnectEnding | ConnectProblem | undefined;
  spaces?: string | undefined;
  write?: true | undefined;
}

function isEnding(problem: string | undefined): problem is ConnectEnding {
  return (CONNECT_ENDINGS as readonly string[]).includes(problem ?? "");
}

// The page that asks whether an application may act in Nacho as the person. Nothing reaches the application before they
// decide here; whatever is wrong with what it sent, the page says, and leads nowhere else.
export function ConnectApplicationPage({
  request,
  continue: resumed,
  problem,
  spaces,
  write,
}: ConnectApplicationPageProps) {
  const messages = useMessages();
  const texts = messages.connectApplication;
  useEffect(() => {
    if (resumed !== undefined) {
      continueAuthorization(resumed);
    }
  }, [resumed]);

  let content = (
    <p role="status" className="text-muted" data-testid="pending">
      {messages.loading}
    </p>
  );
  if (resumed === undefined) {
    content =
      request === undefined || isEnding(problem) ? (
        <Ended problem={request === undefined ? (problem ?? "request") : problem} />
      ) : (
        <Request request={request} problem={problem} spaces={spaces} write={write} />
      );
  }
  return (
    <CenteredPage title={texts.title} testId="connect-application">
      {content}
    </CenteredPage>
  );
}

function Ended({ problem }: { problem: ConnectEnding | ConnectProblem | undefined }) {
  const texts = useMessages().connectApplication;
  const shown = problem ?? "expired";
  return (
    <>
      <p className="text-muted" data-testid="connect-application-ended" data-code={shown}>
        {texts.problems[shown]}
      </p>
      <div>
        <Link to="/" className={buttonVariants({ variant: "secondary" })}>
          {texts.home}
        </Link>
      </div>
    </>
  );
}

interface RequestProps {
  request: string;
  problem: ConnectProblem | undefined;
  spaces: string | undefined;
  write: true | undefined;
}

function Request({ request, problem, spaces, write }: RequestProps) {
  const messages = useMessages();
  const texts = messages.connectApplication;
  const account = useQuery(accountQueries.current());
  const asked = useQuery(accountQueries.applicationRequest(request));
  const error = account.error ?? asked.error;
  if (error !== null) {
    if (hasErrorCode(error, "not_found")) {
      return <Ended problem="expired" />;
    }
    if (hasErrorCode(error, "unauthenticated")) {
      return (
        <>
          <p className="text-muted" data-testid="connect-application-signed-out">
            {texts.signedOut}
          </p>
          <div>
            <a href={loginHref(returnHere(request))} className={buttonVariants()}>
              {texts.signIn}
            </a>
          </div>
        </>
      );
    }
  }
  return (
    // Whatever has focus and goes (the error giving way to loading on retry) leaves it in the card.
    <FocusKeeper className="gap-4">
      {error !== null ? (
        <ErrorPanel
          error={error}
          onRetry={() => {
            void account.refetch();
            void asked.refetch();
          }}
        />
      ) : account.data === undefined || asked.data === undefined ? (
        <p role="status" className="text-muted" data-testid="pending">
          {messages.loading}
        </p>
      ) : (
        <ConnectForm
          request={request}
          asked={asked.data}
          account={account.data}
          problem={problem}
          spacesBefore={spaces}
          writeBefore={write === true}
          signInHref={loginHref(returnHere(request))}
        />
      )}
    </FocusKeeper>
  );
}

function returnHere(request: string): string {
  return `/connect-application?${new URLSearchParams({ request })}`;
}
