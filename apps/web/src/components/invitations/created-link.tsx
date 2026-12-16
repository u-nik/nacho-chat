import { Copy } from "lucide-react";
import { useId, useRef } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/messages";

interface CreatedLinkProps {
  // The link from the response to the creation; null if the server left it out.
  url: string | null;
  // A line below the warning, such as until when the link is valid.
  note?: string;
  // As long as the link is neither copied nor confirmed, the page does not reload by itself (`data-unsaved`).
  unconfirmed: boolean;
  onCopied: () => void;
  onDone: () => void;
}

// An invitation link just created: into the Space, or of another Space into a channel (3.27). It is only in the
// response to the creation and cannot be fetched afterwards.
export function CreatedLink({ url, note, unconfirmed, onCopied, onDone }: CreatedLinkProps) {
  const messages = useMessages();
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const texts = messages.invitations.link.created;

  const copy = async () => {
    if (url === null) {
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      onCopied();
      toast.success(texts.copied, { testId: "toast-link-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the link is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: "toast-link-copy-failed" });
    }
  };

  if (url === null) {
    return (
      <Notice tone="warning" role="alert" testId="created-link-missing">
        {texts.missing}
      </Notice>
    );
  }
  return (
    <Notice
      tone="warning"
      role="status"
      title={texts.title}
      testId="created-link"
      actions={
        <Button variant="secondary" size="sm" onClick={onDone} data-testid="created-link-done">
          {texts.done}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-unsaved={unconfirmed ? "" : undefined} data-testid="created-link-body">
        <p>{texts.warning}</p>
        {note !== undefined && <p data-testid="created-link-note">{note}</p>}
        <div className="flex flex-col gap-2">
          <Label htmlFor={inputId} className="sr-only">
            {texts.label}
          </Label>
          <div className="flex flex-wrap gap-2">
            <Input
              ref={input}
              id={inputId}
              readOnly
              value={url}
              onFocus={(event) => event.target.select()}
              className="min-w-0 flex-1 font-mono text-code"
              data-testid="created-link-url"
            />
            <Button onClick={copy} data-testid="created-link-copy">
              <Copy aria-hidden="true" />
              {texts.copy}
            </Button>
          </div>
        </div>
      </div>
    </Notice>
  );
}
