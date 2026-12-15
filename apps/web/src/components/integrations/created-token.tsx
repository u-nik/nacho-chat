import { Copy } from "lucide-react";
import { useId, useRef } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/messages";

interface CreatedTokenProps {
  secret: string;
  onCopied: () => void;
  onDone: () => void;
}

// The secret of the token just created. It is only in the answer to the creation and cannot be fetched afterwards.
export function CreatedToken({ secret, onCopied, onDone }: CreatedTokenProps) {
  const texts = useMessages().integrations.token.created;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      onCopied();
      toast.success(texts.copied, { testId: "toast-token-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the token is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: "toast-token-copy-failed" });
    }
  };

  return (
    <Notice
      tone="warning"
      role="status"
      title={texts.title}
      testId="created-token"
      actions={
        <Button variant="secondary" size="sm" onClick={onDone} data-testid="created-token-done">
          {texts.done}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p>{texts.warning}</p>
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
            data-testid="created-token-secret"
          />
          <Button onClick={copy} data-testid="created-token-copy">
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        </div>
      </div>
    </Notice>
  );
}
