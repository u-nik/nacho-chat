import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { FileKind } from "@/types";

const KINDS = [undefined, "image", "other"] as const;

interface FileKindFilterProps {
  // undefined: every file.
  value: FileKind | undefined;
  onChange: (value: FileKind | undefined) => void;
}

// Which files of a conversation show: all, the images or the others. The pressed button is the current choice.
export function FileKindFilter({ value, onChange }: FileKindFilterProps) {
  const texts = useMessages().conversationFiles.kinds;
  return (
    <fieldset className="flex flex-wrap gap-2" data-testid="files-kind">
      <legend className="sr-only">{texts.label}</legend>
      {KINDS.map((kind) => (
        <Button
          key={kind ?? "all"}
          variant="secondary"
          size="sm"
          aria-pressed={value === kind}
          className="aria-pressed:border-control aria-pressed:bg-surface-raised"
          onClick={() => onChange(kind)}
          data-testid={`files-kind-${kind ?? "all"}`}
        >
          {texts[kind ?? "all"]}
        </Button>
      ))}
    </fieldset>
  );
}
