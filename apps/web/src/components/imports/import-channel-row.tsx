import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Dotted } from "@/components/ui/dotted";
import { Input } from "@/components/ui/input";
import { CHANNEL_NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { normalizeChannelName } from "@/lib/channels";
import { formatPeriod } from "@/lib/format";
import type { ImportNameProblem } from "@/lib/imports";
import { useLocale, useMessages } from "@/messages";
import type { ImportChannel } from "@/types";

interface ImportChannelRowProps {
  channel: ImportChannel;
  chosen: boolean;
  name: string;
  problem: ImportNameProblem | null;
  disabled: boolean;
  onChoose: (chosen: boolean) => void;
  onRename: (name: string) => void;
}

// A channel of the export: whether it comes along, what is in it and what it will be called.
export function ImportChannelRow(props: ImportChannelRowProps) {
  const { channel, chosen, name, problem, disabled, onChoose, onRename } = props;
  const texts = useMessages().imports.preview.channels;
  const locale = useLocale();
  const id = useId();
  const facts = [channel.messages === 0 ? texts.empty : texts.messages({ count: channel.messages })];
  if (channel.firstAt !== null && channel.lastAt !== null) {
    facts.push(formatPeriod(locale, channel.firstAt, channel.lastAt));
  }
  if (channel.archived) {
    facts.push(texts.archived);
  }
  return (
    <li
      className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3"
      data-testid="import-channel"
      data-channel={channel.sourceName}
      data-chosen={chosen}
    >
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
        <Checkbox
          id={id}
          checked={chosen}
          disabled={disabled}
          onCheckedChange={(checked) => onChoose(checked === true)}
          aria-label={texts.choose({ name: channel.sourceName })}
          aria-describedby={`${id}-facts`}
          data-testid="import-channel-choose"
        />
        <div className="flex min-w-0 flex-col">
          <label htmlFor={id} className="truncate text-label">
            #{channel.sourceName}
          </label>
          <p id={`${id}-facts`} className="text-caption text-muted">
            <Dotted parts={facts} />
          </p>
        </div>
      </div>
      {chosen && (
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
          <Input
            value={name}
            disabled={disabled}
            maxLength={CHANNEL_NAME_INPUT_MAX_LENGTH}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-label={texts.name({ name: channel.sourceName })}
            aria-invalid={problem === null ? undefined : true}
            aria-describedby={problem === null ? undefined : `${id}-problem`}
            onChange={(event) => onRename(normalizeChannelName(event.target.value))}
            data-testid="import-channel-name"
          />
          {problem !== null && (
            <p
              id={`${id}-problem`}
              className="text-caption text-danger"
              data-testid="import-channel-problem"
              data-problem={problem}
            >
              {texts.problem[problem]}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
