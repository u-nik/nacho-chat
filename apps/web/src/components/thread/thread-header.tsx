import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface ThreadHeaderProps {
  // What the thread is in: the name of the conversation.
  context: string | null;
  onClose: () => void;
  // On the right, before closing: following.
  children?: ReactNode;
}

// The header of the thread column; it is shown also while the thread is loading or could not be loaded.
export function ThreadHeader({ context, onClose, children }: ThreadHeaderProps) {
  const texts = useMessages().thread;
  return (
    <header
      className="flex min-h-16 shrink-0 items-center gap-2 border-b border-border px-4 md:px-6 py-3"
      data-testid="thread-header"
    >
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <h2 className="text-title">{texts.title}</h2>
        {context !== null && (
          <p className="truncate text-caption text-muted" data-testid="thread-context">
            {context}
          </p>
        )}
      </div>
      {children}
      <Button
        variant="ghost"
        size="icon"
        aria-label={texts.close}
        title={texts.close}
        className="text-muted hover:text-foreground"
        onClick={onClose}
        data-testid="thread-close"
      >
        <X aria-hidden="true" />
      </Button>
    </header>
  );
}
