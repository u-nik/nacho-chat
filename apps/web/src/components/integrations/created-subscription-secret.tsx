import { Copy } from "lucide-react";
import { useId, useRef } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/messages";

interface CreatedSubscriptionSecretProps {
  secret: string;
  // Whether the secret is new to an existing subscription rather than to one just created.
  reissued: boolean;
  onCopied: () => void;
  onDone: () => void;
}

// The secret of a subscription just created or given a new one, with how the address checks a call. It is only in
// that answer and cannot be fetched afterwards.
export function CreatedSubscriptionSecret({ secret, reissued, onCopied, onDone }: CreatedSubscriptionSecretProps) {
  const texts = useMessages().integrations.subscriptions.created;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      onCopied();
      toast.success(texts.copied, { testId: "toast-subscription-secret-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the secret is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: "toast-subscription-secret-copy-failed" });
    }
  };

  return (
    <Notice
      tone="warning"
      role="status"
      title={reissued ? texts.reissuedTitle : texts.title}
      testId="created-subscription"
      actions={
        <Button variant="secondary" size="sm" onClick={onDone} data-testid="created-subscription-done">
          {texts.done}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p>{reissued ? texts.reissuedWarning : texts.warning}</p>
        <Label htmlFor={id} className="sr-only">
          {texts.label}
        </Label>
        <div className="flex flex-wrap gap-2">
          <Input
            ref={input}
            id={id}
            readOnly
            value={secret}
            onFocus={(event) => event.target.select()}
            className="min-w-0 flex-1 font-mono text-code"
            data-testid="created-subscription-secret"
          />
          <Button onClick={() => void copy()} data-testid="created-subscription-copy">
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        </div>
        <p className="text-caption">{texts.signature}</p>
      </div>
    </Notice>
  );
}
