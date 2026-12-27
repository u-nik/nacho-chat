import { useQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { importQueries } from "@/lib/queries/imports";
import { useMessages } from "@/messages";
import type { ImportChannel, SpaceImport } from "@/types";
import { ImportChannels } from "./import-channels";
import { ImportContents } from "./import-contents";
import { ImportPeople } from "./import-people";
import { useCancelImport } from "./use-cancel-import";
import { useImportChoice } from "./use-import-choice";

interface ImportPreviewProps {
  spaceId: string;
  current: SpaceImport;
}

// What is in the export, before anything happens (3.34): the owner chooses the channels and starts the import.
export function ImportPreview({ spaceId, current }: ImportPreviewProps) {
  const messages = useMessages();
  const channels = useQuery(importQueries.channels(spaceId, current));
  if (channels.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="import-preview-pending">
        {messages.loading}
      </p>
    );
  }
  if (channels.data === undefined) {
    return <ErrorPanel error={channels.error} onRetry={() => void channels.refetch()} />;
  }
  return <Choice spaceId={spaceId} current={current} channels={channels.data} />;
}

function Choice({ spaceId, current, channels }: ImportPreviewProps & { channels: readonly ImportChannel[] }) {
  const messages = useMessages();
  const texts = messages.imports.preview;
  const choice = useImportChoice(spaceId, current.id, channels);
  const { cancel, busy } = useCancelImport(spaceId);
  return (
    <div className="flex flex-col gap-12" data-testid="import-preview">
      <Section title={texts.title} description={texts.text}>
        <p className="text-label wrap-anywhere">{current.fileName}</p>
        <ImportContents contents={current.contents} />
      </Section>
      <ImportChannels channels={channels} choice={choice} />
      <ImportPeople spaceId={spaceId} importId={current.id} />
      <div className="flex flex-col gap-3">
        {choice.refusal !== null && (
          <p role="alert" className="text-label text-danger" data-testid="import-refusal" data-refusal={choice.refusal}>
            {choice.refusal === "none" ? texts.none : texts.tooMany(LIMITS.channelsPerSpace)}
          </p>
        )}
        {choice.error !== null && (
          <ErrorNote
            error={choice.error}
            testId="import-start-refused"
            overrides={{ limit_reached: texts.limitReached(LIMITS.channelsPerSpace) }}
          />
        )}
        <div className="flex flex-wrap gap-2">
          <Button disabled={choice.busy || busy} onClick={choice.start} data-testid="import-begin">
            {choice.busy ? texts.starting : texts.start(choice.count)}
          </Button>
          <Button
            variant="secondary"
            disabled={choice.busy || busy}
            onClick={() => cancel(current)}
            data-testid="import-cancel"
          >
            {messages.imports.cancel.button}
          </Button>
        </div>
      </div>
    </div>
  );
}
