import { Link } from "@tanstack/react-router";
import { type AuditTexts, auditLink, auditSentence } from "@/lib/audit";
import { atLineStart, formatDateTime } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { AuditEvent, Space } from "@/types";

const LINK = "text-label underline underline-offset-2 hover:text-muted";

interface AuditEntryProps {
  space: Space;
  event: AuditEvent;
  words: AuditTexts;
}

// An entry of the audit log: what happened as a sentence, when, and where its target can be looked at.
export function AuditEntry({ space, event, words }: AuditEntryProps) {
  const texts = useMessages().audit.open;
  const locale = useLocale();
  const link = auditLink(event);
  return (
    <li
      className="flex flex-col gap-1 px-4 py-3"
      data-testid="audit-entry"
      data-id={event.id}
      data-action={event.action}
      data-target-id={event.target?.id}
    >
      <p className="text-body" data-testid="audit-entry-text">
        {auditSentence(event, words)}
      </p>
      <p className="flex flex-wrap items-center gap-x-3 text-caption text-muted">
        <time dateTime={event.createdAt}>{atLineStart(locale, formatDateTime(locale, event.createdAt))}</time>
        {(link?.kind === "channel" || link?.kind === "conversation") && (
          <Link
            to="/s/$slug/c/$conversationId"
            params={{ slug: space.slug, conversationId: link.conversationId }}
            className={LINK}
            data-testid="audit-entry-link"
            data-kind={link.kind}
          >
            {texts[link.kind]}
          </Link>
        )}
        {link?.kind === "message" && (
          <Link
            to="/s/$slug/c/$conversationId/m/$messageId"
            params={{ slug: space.slug, conversationId: link.conversationId, messageId: link.messageId }}
            className={LINK}
            data-testid="audit-entry-link"
            data-kind={link.kind}
          >
            {texts.message}
          </Link>
        )}
      </p>
    </li>
  );
}
