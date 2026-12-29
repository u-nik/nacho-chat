import { Link } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { buttonVariants } from "@/components/ui/button";
import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";

// Why the invitation cannot be accepted: it is used up, revoked or expired, or the link is broken.
export function ChannelInvitationProblem({ kind, error }: { kind: "gone" | "notFound"; error?: unknown }) {
  const messages = useMessages();
  const problem = messages.channelInvitation.problems[kind];
  const requestId = error === undefined ? "" : describeError(error, messages.errors).requestId;
  return (
    <CenteredPage title={problem.title} testId="channel-invitation-problem">
      <p className="text-muted" data-testid="channel-invitation-problem-kind" data-kind={kind}>
        {problem.text}
      </p>
      {requestId !== "" && (
        <p className="text-caption text-muted" data-request-id={requestId}>
          {messages.errorView.reference({ requestId })}
        </p>
      )}
      <div>
        <Link to="/" className={buttonVariants({ variant: "secondary" })} data-testid="channel-invitation-home">
          {messages.common.home}
        </Link>
      </div>
    </CenteredPage>
  );
}
