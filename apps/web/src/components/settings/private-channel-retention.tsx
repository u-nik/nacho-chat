import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useId, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorNote } from "@/components/layout/error-note";
import { useRetentionLine } from "@/components/retention/use-retention-line";
import { Button } from "@/components/ui/button";
import { privateChannelQueries } from "@/lib/queries/private-channels";
import { channelPeriodAt } from "@/lib/retention";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { PrivateChannelRetentionForm } from "./private-channel-retention-form";

// The private channels an owner does not belong to, by name with their period: they have no other way to set one
// (specification 3.5, 3.35). Without any, nothing shows.
export function PrivateChannelRetention({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.retention.privateChannels;
  const line = useRetentionLine();
  const headingId = useId();
  const queryClient = useQueryClient();
  const query = useInfiniteQuery(privateChannelQueries.list(space.id));
  const [changing, setChanging] = useState<string | null>(null);
  const channels = query.data?.pages.flatMap((page) => page.items) ?? [];
  const chosen = channels.find((channel) => channel.id === changing);
  if (query.isPending) {
    return (
      <p role="status" className="text-caption text-muted" data-testid="private-channels-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.isError && channels.length === 0) {
    return <ErrorNote error={query.error} testId="private-channels-error" />;
  }
  if (channels.length === 0) {
    return null;
  }
  const now = Date.now();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3" data-testid="private-channel-retention">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-label">
          {texts.title}
        </h3>
        <p className="text-caption text-muted">{texts.text}</p>
      </div>
      <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
        {channels.map((channel) => (
          <li
            key={channel.id}
            className="flex flex-wrap items-center gap-3 px-4 py-3"
            data-testid="private-channel-row"
            data-name={channel.name}
          >
            <Lock aria-hidden="true" className="size-4 shrink-0 text-muted" />
            <div className="flex min-w-32 flex-1 flex-col">
              <p className="truncate text-label">{channel.name}</p>
              <p className="text-caption text-muted" data-testid="private-channel-period">
                {line(channelPeriodAt(channel.retention, space.retention?.channels, now))}
              </p>
            </div>
            {channel.etag !== undefined && (
              <Button
                variant="secondary"
                size="sm"
                aria-label={texts.changeOf({ name: channel.name })}
                onClick={() => setChanging(channel.id)}
                data-testid="private-channel-change"
              >
                {texts.change}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {query.isError && <ErrorNote error={query.error} testId="private-channels-error" />}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="private-channels-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
      <FormDialog
        open={chosen !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setChanging(null);
          }
        }}
        title={texts.dialog({ name: chosen?.name ?? "" })}
        description={messages.retention.channelText}
        size="md"
        testId="private-channel-retention-dialog"
      >
        {chosen?.etag !== undefined && (
          <PrivateChannelRetentionForm
            space={space}
            channel={{ id: chosen.id, etag: chosen.etag, retention: chosen.retention ?? null }}
            onStale={() => queryClient.invalidateQueries({ queryKey: privateChannelQueries.list(space.id).queryKey })}
          />
        )}
      </FormDialog>
    </section>
  );
}
