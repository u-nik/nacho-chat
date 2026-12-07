import { ExportButton } from "@/components/export/export-button";
import { Section } from "@/components/layout/section";
import { useMessages } from "@/messages";

// For Owners: what is in the Space and they can read, as a file.
export function SpaceExport({ spaceId }: { spaceId: string }) {
  const messages = useMessages();
  const texts = messages.settings.export;
  return (
    <Section title={texts.title} description={texts.text} testId="space-export">
      <ExportButton target={{ kind: "space", spaceId }} label={texts.button} testId="space-export-button" />
    </Section>
  );
}
