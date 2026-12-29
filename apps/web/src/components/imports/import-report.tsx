import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { importQueries } from "@/lib/queries/imports";
import { useLocale, useMessages } from "@/messages";
import type { Space, SpaceImport } from "@/types";
import { ImportContents } from "./import-contents";

const STEP = 100;

// How the latest import ended (3.34): what came along and what did not, or why nothing did.
export function ImportReport({ space, ended }: { space: Space; ended: SpaceImport }) {
  const texts = useMessages().imports.report;
  const locale = useLocale();
  const date = formatDate(locale, ended.finishedAt ?? ended.createdAt);
  return (
    <Section title={texts.title} testId="import-report">
      {ended.status === "done" ? (
        <>
          <Notice title={texts.done} role="status" testId="import-done">
            {texts.doneText({ date })}
          </Notice>
          <ImportContents contents={ended.contents} />
          <ImportedChannels space={space} ended={ended} />
        </>
      ) : ended.status === "cancelled" ? (
        <Notice title={texts.cancelled} role="status" testId="import-cancelled">
          {texts.cancelledText({ date })}
        </Notice>
      ) : (
        <Notice tone="warning" title={texts.failed} role="status" testId="import-failed">
          {/* A reason this client does not know is one of the server's. */}
          <p data-failure={ended.failure ?? "error"}>
            {texts.failure[ended.failure ?? "error"] ?? texts.failure.error} {texts.nothingLeft}
          </p>
        </Notice>
      )}
    </Section>
  );
}

function ImportedChannels({ space, ended }: { space: Space; ended: SpaceImport }) {
  const messages = useMessages();
  const texts = messages.imports;
  const channels = useQuery(importQueries.channels(space.id, ended));
  const [limit, setLimit] = useState(STEP);
  if (channels.isPending) {
    return (
      <p role="status" className="text-muted">
        {messages.loading}
      </p>
    );
  }
  if (channels.data === undefined) {
    return <ErrorPanel error={channels.error} onRetry={() => void channels.refetch()} />;
  }
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-label">{texts.report.channels}</h3>
      <ul
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        data-testid="imported-channels"
      >
        {channels.data.slice(0, limit).map((channel) => (
          <li
            key={channel.id}
            className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2"
            data-testid="imported-channel"
            data-name={channel.name}
          >
            {channel.conversationId === null ? (
              <span className="min-w-0 truncate text-label">#{channel.name}</span>
            ) : (
              <Link
                to="/s/$slug/c/$conversationId"
                params={{ slug: space.slug, conversationId: channel.conversationId }}
                className="min-w-0 truncate text-label hover:underline"
                data-testid="imported-channel-link"
              >
                #{channel.name}
              </Link>
            )}
            <span className="text-caption text-muted">
              {texts.preview.channels.messages({ count: channel.messages })}
            </span>
          </li>
        ))}
      </ul>
      {channels.data.length > limit && (
        <div>
          <Button variant="secondary" onClick={() => setLimit(limit + STEP)} data-testid="imported-more">
            {texts.showMore}
          </Button>
        </div>
      )}
    </div>
  );
}
