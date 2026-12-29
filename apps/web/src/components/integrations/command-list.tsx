import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { commandPause } from "@/lib/custom-commands";
import { formatDate } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { customCommandQueries } from "@/lib/queries/custom-commands";
import { useLocale, useMessages } from "@/messages";
import type { CustomCommand, Space } from "@/types";
import { CommandDialog } from "./command-dialog";
import { useCommandActions } from "./use-command-actions";

// The Space's own slash commands, those that do not run included, and creating a new one (3.10).
export function CommandList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.integrations.commands;
  const query = useQuery(customCommandQueries.list(space.id));
  const actions = useCommandActions(space);
  const [creating, setCreating] = useState(false);
  const region = useRef<HTMLDivElement>(null);

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="commands-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const commands = query.data.items;
  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-4">
      <div>
        <Button onClick={() => setCreating(true)} data-testid="command-create">
          <Plus aria-hidden="true" />
          {texts.add}
        </Button>
        <CommandDialog
          space={space}
          command={null}
          open={creating}
          onOpenChange={setCreating}
          fallbackFocus={() => region.current}
        />
      </div>
      {query.isError && <ErrorNote error={query.error} testId="commands-error" />}
      {commands.length === 0 ? (
        <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="commands-empty">
          {texts.empty}
        </p>
      ) : (
        <ul
          aria-label={texts.list}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="command-list"
        >
          {commands.map((command) => (
            <CommandRow
              key={command.id}
              space={space}
              command={command}
              actions={actions}
              fallbackFocus={() => region.current}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

interface CommandRowProps {
  space: Space;
  command: CustomCommand;
  actions: ReturnType<typeof useCommandActions>;
  fallbackFocus: () => HTMLElement | null;
}

// One command: how the composer shows it, the bot it answers as, whether it runs, and what can be done about it.
function CommandRow({ space, command, actions, fallbackFocus }: CommandRowProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.integrations.commands;
  const [editing, setEditing] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const pause = commandPause(command);
  const bot = memberLabel(command.bot, messages.members.deletedAccount);
  const details = [
    texts.answersAs({ bot }),
    texts.createdBy({
      name: memberLabel(command.createdBy, messages.members.deletedAccount),
      date: formatDate(locale, command.createdAt),
    }),
  ];
  return (
    <li
      ref={row}
      tabIndex={-1}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 p-4"
      data-testid="command-row"
      data-command-id={command.id}
      data-name={command.name}
      data-pause={pause ?? undefined}
    >
      <Avatar id={command.bot.id} name={command.bot.name} src={command.bot.avatarUrl} size="sm" />
      <div className="flex min-w-40 flex-1 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="truncate font-mono text-label" data-testid="command-usage">
            {command.usage}
          </span>
          <Badge variant={pause === null ? "accent" : "warning"} data-testid="command-state">
            {pause === null ? texts.state.active : texts.state.paused}
          </Badge>
          {command.mentions && (
            <Badge variant="muted" data-testid="command-mentions-badge">
              {texts.mentions}
            </Badge>
          )}
        </p>
        {command.description !== "" && (
          <p className="truncate text-caption text-muted" data-testid="command-description">
            {command.description}
          </p>
        )}
        <p className="truncate font-mono text-caption text-muted" data-testid="command-url">
          {command.url}
        </p>
        <p className="text-caption text-muted">{details.join(" · ")}</p>
        {pause !== null && (
          <p className="text-caption text-muted" data-testid="command-paused">
            {texts.paused[pause]}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button variant="ghost" size="sm" onClick={() => setEditing(true)} data-testid="command-edit">
          <Pencil aria-hidden="true" />
          {texts.edit.button}
        </Button>
        <Button
          variant="dangerGhost"
          size="sm"
          disabled={actions.busy}
          onClick={() => actions.remove(command)}
          data-testid="command-remove"
        >
          <Trash2 aria-hidden="true" />
          {texts.remove.button}
        </Button>
      </div>
      <CommandDialog
        space={space}
        command={command}
        open={editing}
        onOpenChange={setEditing}
        fallbackFocus={() => row.current ?? fallbackFocus()}
      />
    </li>
  );
}
