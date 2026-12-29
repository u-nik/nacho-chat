import { Link } from "@tanstack/react-router";
import { SignOutButton } from "@/components/account/sign-out-button";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { CenteredPage } from "@/components/layout/centered-page";
import { buttonVariants } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";

export type InvitationProblemKind = "gone" | "notForYou" | "deactivated" | "ended" | "notFound" | "limit";

interface InvitationProblemProps {
  kind: InvitationProblemKind;
  // The API's refusal; missing if the link already stands out as unusable in the browser.
  error?: unknown;
}

// Why an invitation cannot be accepted, with whatever way out there is in each case and the reference for support.
export function InvitationProblem({ kind, error }: InvitationProblemProps) {
  const messages = useMessages();
  const requestId = error === undefined ? "" : describeError(error, messages.errors).requestId;
  const account = useSignedInAccount();
  const problems = messages.invitation.problems;
  const text = {
    gone: problems.gone.text,
    notForYou: problems.notForYou.text({ email: account.email }),
    deactivated: problems.deactivated.text,
    ended: problems.ended.text,
    notFound: problems.notFound.text,
    limit: problems.limit.text({ max: LIMITS.spacesPerAccount }),
  }[kind];
  return (
    <CenteredPage title={problems[kind].title} testId="invitation-problem">
      <p className="text-muted" data-testid="invitation-problem-kind" data-kind={kind}>
        {text}
      </p>
      {requestId !== "" && (
        <p className="text-caption text-muted" data-testid="invitation-problem-reference" data-request-id={requestId}>
          {messages.errorView.reference({ requestId })}
        </p>
      )}
      {/* Signed in with the wrong address: signing out is the way to the right one. */}
      {kind === "notForYou" ? (
        <SignOutButton />
      ) : (
        <div>
          <Link to="/" className={buttonVariants({ variant: "secondary" })} data-testid="invitation-home">
            {messages.common.home}
          </Link>
        </div>
      )}
    </CenteredPage>
  );
}
