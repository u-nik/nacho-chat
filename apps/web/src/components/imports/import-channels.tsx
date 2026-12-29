import { useState } from "react";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { filterImportChannels, importedName } from "@/lib/imports";
import { useMessages } from "@/messages";
import type { ImportChannel } from "@/types";
import { ImportChannelRow } from "./import-channel-row";
import type { ImportChoice } from "./use-import-choice";

// A workspace can have thousands of channels; this many rows come at a time.
const STEP = 100;

interface ImportChannelsProps {
  channels: readonly ImportChannel[];
  choice: ImportChoice;
}

// The channels of the export with the choice among them.
export function ImportChannels({ channels, choice }: ImportChannelsProps) {
  const messages = useMessages();
  const texts = messages.imports.preview.channels;
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(STEP);
  const { attended } = choice;
  const matching =
    attended === null
      ? filterImportChannels(channels, filter, choice.draft)
      : channels.filter((channel) => attended.has(channel.id));
  const ids = matching.map((channel) => channel.id);
  return (
    <Section title={texts.title} description={texts.text} testId="import-channels-section">
      {attended === null ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-56">
            <Input
              type="search"
              value={filter}
              placeholder={texts.filter}
              aria-label={texts.filter}
              onChange={(event) => {
                setFilter(event.target.value);
                setLimit(STEP);
              }}
              data-testid="import-channel-filter"
            />
          </div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={choice.busy || ids.length === 0}
              onClick={() => choice.choose(ids, true)}
              data-testid="import-choose-all"
            >
              {texts.all}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={choice.busy || ids.length === 0}
              onClick={() => choice.choose(ids, false)}
              data-testid="import-choose-none"
            >
              {texts.none}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-label" data-testid="import-name-problems">
            {choice.problems.size > 0 && texts.problems({ count: choice.problems.size })}
          </p>
          <Button variant="secondary" size="sm" onClick={choice.showAll} data-testid="import-show-all">
            {texts.showAll}
          </Button>
        </div>
      )}
      <p role="status" className="text-caption text-muted" data-testid="import-chosen" data-count={choice.count}>
        {texts.chosen({ count: choice.count, total: channels.length })}
      </p>
      {matching.length === 0 ? (
        <p className="text-muted" data-testid="import-no-match">
          {texts.noMatch}
        </p>
      ) : (
        <ul
          aria-label={texts.title}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          data-testid="import-channel-list"
        >
          {matching.slice(0, limit).map((channel) => (
            <ImportChannelRow
              key={channel.id}
              channel={channel}
              chosen={!choice.draft.skipped.has(channel.id)}
              name={importedName(channel, choice.draft)}
              problem={choice.problems.get(channel.id) ?? null}
              disabled={choice.busy}
              onChoose={(chosen) => choice.choose([channel.id], chosen)}
              onRename={(name) => choice.rename(channel, name)}
            />
          ))}
        </ul>
      )}
      {matching.length > limit && (
        <div>
          <Button variant="secondary" onClick={() => setLimit(limit + STEP)} data-testid="import-more-channels">
            {messages.imports.showMore}
          </Button>
        </div>
      )}
    </Section>
  );
}
