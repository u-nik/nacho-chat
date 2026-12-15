import { Copy } from "lucide-react";
import { useId, useRef } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { curlExample } from "@/lib/webhooks";
import { useMessages } from "@/messages";

interface CreatedWebhookProps {
  url: string;
  onCopied: () => void;
  onDone: () => void;
}

// The address of a webhook just created or given a new one, with a call to try it. It is only in that answer and
// cannot be fetched afterwards.
export function CreatedWebhook({ url, onCopied, onDone }: CreatedWebhookProps) {
  const texts = useMessages().webhooks.created;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const example = curlExample(url, texts.exampleText);

  const copy = async (value: string, copied: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onCopied();
      toast.success(copied, { testId: "toast-webhook-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the address is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: "toast-webhook-copy-failed" });
    }
  };

  return (
    <Notice
      tone="warning"
      role="status"
      title={texts.title}
      testId="created-webhook"
      actions={
        <Button variant="secondary" size="sm" onClick={onDone} data-testid="created-webhook-done">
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
            value={url}
            onFocus={(event) => event.target.select()}
            className="min-w-0 flex-1 font-mono text-code"
            data-testid="created-webhook-url"
          />
          <Button onClick={() => void copy(url, texts.copied)} data-testid="created-webhook-copy">
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-label">{texts.example}</p>
          <pre
            className="overflow-x-auto rounded-control border border-border bg-surface p-3 font-mono text-code"
            data-testid="created-webhook-example"
          >
            <code>{example}</code>
          </pre>
          <p className="text-caption text-muted">{texts.exampleHint}</p>
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void copy(example, texts.exampleCopied)}
              data-testid="created-webhook-copy-example"
            >
              <Copy aria-hidden="true" />
              {texts.copyExample}
            </Button>
          </div>
        </div>
      </div>
    </Notice>
  );
}
