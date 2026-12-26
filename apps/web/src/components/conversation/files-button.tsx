import { Files } from "lucide-react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import { type ColumnControl, useColumnButton } from "./column-control";

// Opens and closes the column with the conversation's files. In a narrow window the conversation's menu does it: the
// header has no room for another button there.
export function FilesButton({ control }: { control: ColumnControl }) {
  const { open, toggle } = control;
  const button = useColumnButton(control);
  const texts = useMessages().conversationFiles;
  const keys = useHotkeyLabel("files.toggle");
  return (
    <Button
      ref={button}
      variant="ghost"
      size="icon"
      className="text-muted hover:text-foreground aria-pressed:text-foreground"
      aria-label={texts.button}
      aria-pressed={open}
      title={keys === null ? texts.button : `${texts.button} (${keys})`}
      onClick={toggle}
      data-testid="conversation-files"
      data-open={open}
    >
      <Files aria-hidden="true" />
    </Button>
  );
}
