import { Copy } from "lucide-react";
import { useId, useRef } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/messages";

interface CreatedCommandSecretProps {
  name: string;
  secret: string;
  onCopied: () => void;
  onDone: () => void;
}

// The secret of the command just created, with how the system behind it checks a call. It is only in the answer to
// the creation and cannot be fetched afterwards.
export function CreatedCommandSecret({ name, secret, onCopied, onDone }: CreatedCommandSecretProps) {
  const texts = useMessages().integrations.commands.created;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      onCopied();
      toast.success(texts.copied, { testId: "toast-command-secret-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the secret is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: "toast-command-secret-copy-failed" });
    }
  };

  return (
    <Notice
      tone="warning"
      role="status"
      title={texts.title({ name })}
      testId="created-command"
      actions={
        <Button variant="secondary" size="sm" onClick={onDone} data-testid="created-command-done">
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
            data-testid="created-command-secret"
          />
          <Button onClick={() => void copy()} data-testid="created-command-copy">
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        </div>
        <p className="text-caption">{texts.signature}</p>
      </div>
    </Notice>
  );
}
