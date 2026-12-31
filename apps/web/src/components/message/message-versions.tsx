import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { bringRefusalIntoView } from "@/components/ui/use-refusal-in-view";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDateTime, formatRecent } from "@/lib/format";
import { isRestorable } from "@/lib/message-versions";
import { isEditable } from "@/lib/messages";
import { reportMutationError } from "@/lib/queries/client";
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
  // Once a text is restored, or the message is gone.
  onClose: () => void;
}

const intoView = (note: HTMLElement | null) => {
  if (note !== null) {
    bringRefusalIntoView(note);
  }
};

// Every text the message had, the newest first, with the way back to each. The list loads anew every time it opens, and
// when the message is edited meanwhile, in another window or by an application (applyMessage).
export function MessageVersions({ space, message, threadRootId, archived, onClose }: MessageVersionsProps) {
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
  // The version whose text was brought back last: two can say the same.
  const [chosen, setChosen] = useState<number | null>(null);
  // Whether the dialog is still there when the answer arrives.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  // Bringing a text back is an edit like any other.
  const restore = $api.useMutation(
    "patch",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}",
    {
      onSuccess: (restored) => applyMessage(queryClient, path.spaceId, restored, false),
      onError: (error) => {
        if (!shown.current) {
          reportMutationError(messages.message.editFailed, error);
        }
        // Something about the message or the channel has usually changed.
        reloadMessage(queryClient, path.spaceId, { ...message, threadRootId: message.threadRootId ?? threadRootId });
      },
    },
  );
  const bringBack = (version: MessageVersion) => {
    setChosen(version.number);
    // This callback goes with the dialog: closed meanwhile, the answer does not close the next one.
    restore.mutate({ params: { path }, body: { body: version.body } }, { onSuccess: onClose });
  };

  // Retention removes a message without a trace (specification 3.35): what it said is not shown any longer either.
  const gone = query.data !== undefined && hasErrorCode(query.error, "not_found");
  const leave = useEffectEvent(onClose);
  useEffect(() => {
    if (gone) {
      leave();
    }
  }, [gone]);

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
  const row = (version: MessageVersion) => {
    const when = formatRecent(locale, version.appliedAt, now);
    const restoring = restore.isPending && chosen === version.number;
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
              aria-label={restoring ? undefined : texts.restoreFrom({ when })}
              disabled={restore.isPending}
              aria-busy={restoring}
              onClick={() => bringBack(version)}
              data-testid="version-restore"
            >
              {restoring ? texts.restoring : texts.restore}
            </Button>
          )}
        </div>
        {restore.isError && chosen === version.number && (
          <div ref={intoView}>
            <ErrorNote error={restore.error} testId="version-restore-error" />
          </div>
        )}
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
