import { useQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { importQueries } from "@/lib/queries/imports";
import { periodAt } from "@/lib/retention";
import { useMessages } from "@/messages";
import type { ImportChannel, Space, SpaceImport } from "@/types";
import { ImportChannels } from "./import-channels";
import { ImportContents } from "./import-contents";
import { ImportPeople } from "./import-people";
import { useCancelImport } from "./use-cancel-import";
import { useImportChoice } from "./use-import-choice";

interface ImportPreviewProps {
  space: Space;
  current: SpaceImport;
}

// What is in the export, before anything happens (3.34): the owner chooses the channels and starts the import.
export function ImportPreview({ space, current }: ImportPreviewProps) {
  const messages = useMessages();
  const channels = useQuery(importQueries.channels(space.id, current));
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
  return <Choice space={space} current={current} channels={channels.data} />;
}

function Choice({ space, current, channels }: ImportPreviewProps & { channels: readonly ImportChannel[] }) {
  const messages = useMessages();
  const texts = messages.imports.preview;
  const choice = useImportChoice(space.id, current.id, channels);
  const { cancel, busy } = useCancelImport(space.id);
  // What is older than the period of the Space would go at once: the channels of an import are left out of it (3.34).
  const period = periodAt(space.retention?.channels, Date.now());
  return (
    <div className="flex flex-col gap-12" data-testid="import-preview">
      <Section title={texts.title} description={texts.text}>
        <p className="text-label wrap-anywhere">{current.fileName}</p>
        <ImportContents contents={current.contents} />
      </Section>
      <ImportChannels channels={channels} choice={choice} />
      <ImportPeople spaceId={space.id} importId={current.id} />
      <div className="flex flex-col gap-3">
        {(period.days !== null || period.next !== null) && (
          <Notice title={texts.kept.title} testId="import-kept">
            {texts.kept.text}
          </Notice>
        )}
        {choice.refusal !== null && (
          <p role="alert" className="text-label text-danger" data-testid="import-refusal" data-refusal={choice.refusal}>
            {choice.refusal === "none" ? texts.none : texts.tooMany({ max: LIMITS.channelsPerSpace })}
          </p>
        )}
        {choice.error !== null && (
          <ErrorNote
            error={choice.error}
            testId="import-start-refused"
            overrides={{ limit_reached: texts.limitReached({ max: LIMITS.channelsPerSpace }) }}
          />
        )}
        <div className="flex flex-wrap gap-2">
          <Button disabled={choice.busy || busy} onClick={choice.start} data-testid="import-begin">
            {choice.busy ? texts.starting : texts.start({ count: choice.count })}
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
