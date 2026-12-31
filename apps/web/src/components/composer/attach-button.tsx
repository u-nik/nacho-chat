import { Paperclip } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface AttachButtonProps {
  disabled: boolean;
  // Why the next message takes no files; the name of the button says it.
  reason: string | null;
  onFiles: (files: File[]) => void;
}

// Choosing files through the system's dialog. The input behind it is invisible and takes no focus: the button is what
// gets operated.
export function AttachButton({ disabled, reason, onFiles }: AttachButtonProps) {
  const texts = useMessages().files;
  const off = disabled || reason !== null;
  const label = reason === null ? texts.attach : `${texts.attach} (${reason})`;
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        aria-hidden="true"
        disabled={off}
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])]);
          // The same file can then be chosen once more.
          event.target.value = "";
        }}
        data-testid="composer-file-input"
      />
      <Button
        variant="ghost"
        size="iconLg"
        aria-label={label}
        title={label}
        disabled={off}
        onClick={() => inputRef.current?.click()}
        data-testid="composer-attach"
      >
        <Paperclip aria-hidden="true" />
      </Button>
    </>
  );
}
