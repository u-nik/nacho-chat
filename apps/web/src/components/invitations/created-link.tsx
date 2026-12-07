import { Copy } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/messages";
import type { Invitation } from "@/types";

interface CreatedLinkProps {
  invitation: Invitation;
  // As long as the link is neither copied nor confirmed, the page does not reload by itself (`data-unsaved`).
  unconfirmed: boolean;
  onCopied: () => void;
  onDone: () => void;
}

// The invitation link just created. It is only in the response to the creation and cannot be fetched afterwards.
export function CreatedLink({ invitation, unconfirmed, onCopied, onDone }: CreatedLinkProps) {
  const messages = useMessages();
  const input = useRef<HTMLInputElement>(null);
  const texts = messages.invitations.link.created;
  const url = invitation.url ?? null;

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
        <div className="flex flex-col gap-2">
          <Label htmlFor="created-link-url" className="sr-only">
            {texts.label}
          </Label>
          <div className="flex flex-wrap gap-2">
            <Input
              ref={input}
              id="created-link-url"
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
