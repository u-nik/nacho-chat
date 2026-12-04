import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/api/errors";
import { useMessages } from "@/messages";
import { useSignOut } from "./use-sign-out";

export function SignOutButton() {
  const messages = useMessages();
  const { signOut, busy, error } = useSignOut();
  const failure = error === null ? null : describeError(error, messages.errors);
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button variant="secondary" onClick={signOut} disabled={busy} data-testid="sign-out">
          <LogOut aria-hidden="true" />
          {busy ? messages.home.signingOut : messages.home.signOut}
        </Button>
      </div>
      {failure !== null && (
        <div role="alert" className="flex flex-col gap-1" data-testid="sign-out-error">
          <p className="text-caption text-danger">{failure.title}</p>
          {failure.requestId !== "" && (
            <p className="text-caption text-muted">{messages.errorView.reference(failure.requestId)}</p>
          )}
        </div>
      )}
    </div>
  );
}
