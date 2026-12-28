import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

// Copies the address of a member.
export function CopyEmail({ email }: { email: string }) {
  const messages = useMessages();
  const texts = messages.profileCard;
  const copy = () => {
    const clipboard: Clipboard | undefined = navigator.clipboard;
    const refused = () =>
      toast.error(texts.emailCopyFailed, { description: messages.message.copyRefused, testId: "toast-copy-failed" });
    if (clipboard === undefined) {
      refused();
      return;
    }
    clipboard.writeText(email).then(() => toast.success(texts.emailCopied, { testId: "toast-email-copied" }), refused);
  };
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={texts.copyEmail}
      title={texts.copyEmail}
      // Taller than the address: it does not push the lines around it apart.
      className="-my-1.5 text-muted hover:text-foreground"
      onClick={copy}
      data-testid="profile-copy-email"
    >
      <Copy aria-hidden="true" />
    </Button>
  );
}
