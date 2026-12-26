import { SidePanel, type SidePanelProps } from "@/components/conversation/side-panel";
import { useMessages } from "@/messages";
import { PinList } from "./pin-list";

// The pinned messages of a conversation in the column beside its history.
export function PinsPanel({ wide, ...panel }: SidePanelProps) {
  const texts = useMessages().pins;
  return (
    <SidePanel {...panel} title={texts.title} closeLabel={texts.close} testId="pins">
      <PinList space={panel.space} conversationId={panel.conversationId} staysOpen={wide} />
    </SidePanel>
  );
}
