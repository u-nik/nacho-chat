import { SidePanel, type SidePanelProps } from "@/components/conversation/side-panel";
import { useMessages } from "@/messages";
import { FileBrowser } from "./file-browser";

// The files of a conversation in the column beside its history.
export function FilesPanel({ wide, ...panel }: SidePanelProps) {
  const texts = useMessages().conversationFiles;
  return (
    <SidePanel {...panel} title={texts.title} closeLabel={texts.close} testId="files">
      <FileBrowser space={panel.space} conversationId={panel.conversationId} staysOpen={wide} />
    </SidePanel>
  );
}
