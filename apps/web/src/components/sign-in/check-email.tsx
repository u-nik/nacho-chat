import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface CheckEmailProps {
  // What the page says about the email that went to the address.
  text: string;
  again: () => void;
  busy: boolean;
  // Sent again successfully at least once.
  sentAgain: boolean;
  // Sending again needs a solved captcha first, where the registration has one.
  ready: boolean;
  error: unknown;
  other: () => void;
}

// Where the person waits for the email: what went where, sending it again, and back to another address. The page says
// the same whether the address has an account or not (docs/specification.md 5.3).
export function CheckEmail({ text, again, busy, sentAgain, ready, error, other }: CheckEmailProps) {
  const texts = useMessages().signIn.checkEmail;
  return (
    <div className="flex flex-col gap-4" data-testid="check-email">
      {/* role=status: a screen reader hears it without the focus moving. */}
      <div role="status" className="flex flex-col gap-2">
        <p data-testid="check-email-text">{text}</p>
        {sentAgain && <p data-testid="check-email-again-done">{texts.sentAgain}</p>}
      </div>
      <p className="text-muted">{texts.spam}</p>
      {error !== null && <ErrorNote error={error} testId="check-email-error" />}
      <form
        className="flex flex-wrap gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          again();
        }}
      >
        <SubmitButton
          variant="secondary"
          busy={busy}
          disabled={!ready}
          label={texts.again}
          busyLabel={texts.again}
          data-testid="check-email-again"
        />
        <Button type="button" variant="ghost" onClick={other} data-testid="check-email-other">
          {texts.other}
        </Button>
      </form>
    </div>
  );
}
