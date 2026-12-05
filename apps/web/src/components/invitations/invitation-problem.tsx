import { Link } from "@tanstack/react-router";
import { SignOutButton } from "@/components/account/sign-out-button";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { CenteredPage } from "@/components/layout/centered-page";
import { buttonVariants } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";

export type InvitationProblemKind = "gone" | "notForYou" | "deactivated" | "notFound" | "limit";

// Warum eine Einladung nicht angenommen werden kann, mit dem Ausweg, den es jeweils gibt.
export function InvitationProblem({ kind }: { kind: InvitationProblemKind }) {
  const messages = useMessages();
  const account = useSignedInAccount();
  const problems = messages.invitation.problems;
  const text = {
    gone: problems.gone.text,
    notForYou: problems.notForYou.text(account.email),
    deactivated: problems.deactivated.text,
    notFound: problems.notFound.text,
    limit: problems.limit.text(LIMITS.spacesPerAccount),
  }[kind];
  return (
    <CenteredPage title={problems[kind].title} testId="invitation-problem">
      <p className="text-muted" data-testid="invitation-problem-kind" data-kind={kind}>
        {text}
      </p>
      {/* Mit der falschen Adresse angemeldet: Abmelden ist der Weg zur richtigen. */}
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
