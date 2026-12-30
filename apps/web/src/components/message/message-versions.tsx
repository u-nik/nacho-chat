import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { $api } from "@/lib/api/client";
import { formatDateTime, formatRecent } from "@/lib/format";
import { isRestorable } from "@/lib/message-versions";
import { isEditable } from "@/lib/messages";
import { messageVersionQueries } from "@/lib/queries/message-versions";
import { applyMessage, reloadMessage } from "@/lib/queries/sync";
import { useLocale, useMessages } from "@/messages";
import type { Message, MessageVersion, Space } from "@/types";
import { MessageBody } from "./message-body";
import { ViaMark } from "./via-mark";

interface MessageVersionsProps {
  space: Space;
  message: Message;
  threadRootId: string | null;
  archived: boolean;
  onRestored: () => void;
}

// Every text the message had, the newest first, with the way back to each. The list loads anew every time it opens, and
// when the message is edited meanwhile, in another window or by an application (applyMessage).
export function MessageVersions({ space, message, threadRootId, archived, onRestored }: MessageVersionsProps) {
  const messages = useMessages();
  const texts = messages.versions;
  const locale = useLocale();
  const queryClient = useQueryClient();
  const path = { spaceId: space.id, conversationId: message.conversationId, messageId: message.id };
  const query = useQuery({
    ...messageVersionQueries.list(path.spaceId, path.conversationId, path.messageId),
    staleTime: 0,
    gcTime: 0,
  });
  // Bringing a text back is an edit like any other.
  const restore = $api.useMutation(
    "patch",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}",
    {
      onSuccess: (restored) => {
        applyMessage(queryClient, path.spaceId, restored, false);
        onRestored();
      },
      // Something about the message or the channel has usually changed.
      onError: () =>
        reloadMessage(queryClient, path.spaceId, { ...message, threadRootId: message.threadRootId ?? threadRootId }),
    },
  );

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="versions-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const { items, originalKept, mentions, groupMentions, customEmoji } = query.data;
  const editable = !archived && isEditable(space, message);
  const now = new Date();
  const restoring = restore.isPending ? restore.variables.body.body : null;
  const row = (version: MessageVersion) => {
    const when = formatRecent(locale, version.appliedAt, now);
    return (
      <li
        key={version.number}
        className="flex flex-col gap-1 px-4 py-3"
        data-testid="version"
        data-number={version.number}
        data-current={version.current}
      >
        <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 pointer-coarse:min-h-touch">
          <time
            dateTime={version.appliedAt}
            title={formatDateTime(locale, version.appliedAt)}
            className="text-label"
            data-testid="version-time"
          >
            {when}
          </time>
          <ViaMark via={version.via} />
          {version.current && (
            <Badge variant="muted" data-testid="version-current">
              {texts.current}
            </Badge>
          )}
          {editable && isRestorable(message, version) && (
            <Button
              variant="secondary"
              size="sm"
              className="ml-auto"
              aria-label={restoring === version.body ? undefined : texts.restoreFrom({ when })}
              disabled={restore.isPending}
              onClick={() => restore.mutate({ params: { path }, body: { body: version.body } })}
              data-testid="version-restore"
            >
              {restoring === version.body ? texts.restoring : texts.restore}
            </Button>
          )}
        </div>
        {version.body === "" ? (
          <p className="text-muted" data-testid="version-empty">
            {texts.noText}
          </p>
        ) : (
          <MessageBody
            body={version.body}
            space={space}
            mentions={mentions}
            // The text itself says whether it was for everybody.
            mentionsAll
            groupMentions={groupMentions}
            customEmoji={customEmoji}
            inSentence={message.kind === "action"}
            {...(message.kind === "action" ? { className: "italic" } : {})}
          />
        )}
      </li>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="versions-error" />}
      {restore.isError && <ErrorNote error={restore.error} testId="version-restore-error" />}
      <ol
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        aria-label={texts.title}
        data-testid="versions"
      >
        {items.map(row)}
      </ol>
      {!originalKept && (
        <p className="text-muted" data-testid="versions-incomplete">
          {texts.incomplete}
        </p>
      )}
    </div>
  );
}
