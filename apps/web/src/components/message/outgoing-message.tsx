import { CircleAlert, LoaderCircle } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { OutgoingAttachments } from "@/components/files/outgoing-attachments";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/api/errors";
import type { OutgoingRow } from "@/lib/messages";
import type { OutgoingMessage as OutgoingEntry } from "@/lib/outbox";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { MessageBody } from "./message-body";

interface OutgoingMessageProps {
  row: OutgoingRow;
  space: Space;
  // Der Name, unter dem die Person im Space auftritt.
  author: string;
  onRetry: (entry: OutgoingEntry) => void;
  onDiscard: (entry: OutgoingEntry) => void;
}

// Eine Nachricht, die der Server noch nicht bestätigt hat. Scheitert das Senden, bleibt sie stehen: mit dem Grund, einem neuen Versuch und dem Verwerfen.
export function OutgoingMessage({ row, space, author, onRetry, onDiscard }: OutgoingMessageProps) {
  const messages = useMessages();
  const texts = messages.message;
  const { entry, grouped } = row;
  // Das eigene Bild kommt vom Account: Die Nachricht hat noch keinen Verfasser vom Server.
  const account = useSignedInAccount();
  const failure = entry.status === "failed" ? describeError(entry.error, messages.errors) : null;
  return (
    <div
      className="flex gap-3 px-6 py-1"
      data-testid="outgoing-message"
      data-client-id={entry.clientId}
      data-status={entry.status}
      data-grouped={grouped}
    >
      {grouped ? <span className="w-10 shrink-0" /> : <Avatar name={author} src={account.avatarUrl} />}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {!grouped && <p className="truncate text-label">{author}</p>}
        <div className={failure === null ? "opacity-50" : undefined}>
          {entry.body !== "" && (
            <MessageBody body={entry.body} space={space} mentions={entry.mentions} mentionsAll={entry.mentionsAll} />
          )}
          <OutgoingAttachments attachments={entry.attachments} />
        </div>
        {failure === null ? (
          <p role="status" className="flex items-center gap-1 text-caption text-muted">
            <LoaderCircle aria-hidden="true" className="size-4 shrink-0" />
            {texts.sending}
          </p>
        ) : (
          <div role="alert" className="flex flex-wrap items-center gap-2" data-code={failure.code}>
            {/* Der Grund nimmt in einem schmalen Fenster die Zeile für sich; die Schaltflächen stehen dann zusammen darunter. */}
            <p className="flex min-w-48 flex-1 items-center gap-1 text-caption">
              <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
              {texts.notSent(failure.title)}
            </p>
            {failure.requestId !== "" && (
              <p className="text-caption text-muted">{messages.errorView.reference(failure.requestId)}</p>
            )}
            <Button variant="secondary" size="sm" onClick={() => onRetry(entry)} data-testid="outgoing-retry">
              {texts.retry}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onDiscard(entry)} data-testid="outgoing-discard">
              {texts.discard}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
