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
  // Solange der Link weder kopiert noch bestätigt ist, lädt die Seite nicht von selbst neu (`data-unsaved`).
  unconfirmed: boolean;
  onCopied: () => void;
  onDone: () => void;
}

// Der eben erzeugte Einladungslink. Er steht nur in der Antwort auf das Anlegen und ist danach nicht mehr abrufbar.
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
      // Ohne Berechtigung für die Zwischenablage bleibt der Weg von Hand: Der Link ist dafür schon markiert.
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
