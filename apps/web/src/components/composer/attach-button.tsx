import { Paperclip } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface AttachButtonProps {
  disabled: boolean;
  onFiles: (files: File[]) => void;
}

// Choosing files through the system's dialog. The input behind it is invisible and takes no focus: the button is what
// gets operated.
export function AttachButton({ disabled, onFiles }: AttachButtonProps) {
  const texts = useMessages().files;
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
        disabled={disabled}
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
        aria-label={texts.attach}
        title={texts.attach}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        data-testid="composer-attach"
      >
        <Paperclip aria-hidden="true" />
      </Button>
    </>
  );
}
