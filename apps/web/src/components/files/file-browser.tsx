import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LIMITS } from "@/constants/limits";
import { conversationFileQueries } from "@/lib/queries/conversation-files";
import { trimSpace } from "@/lib/text";
import { useSettled } from "@/lib/use-settled";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { FileKind, Space } from "@/types";
import { FileKindFilter } from "./file-kind-filter";
import { FileRow } from "./file-row";

interface FileBrowserProps {
  space: Space;
  conversationId: string;
  // In a narrow window the column stands in place of the history and makes room for the message.
  staysOpen: boolean;
}

// The files of a conversation (specification 3.33), the newest message first, across all pages of the API, narrowed to
// images or other files and by a part of the name. While another choice loads, the list before it stays.
export function FileBrowser({ space, conversationId, staysOpen }: FileBrowserProps) {
  const messages = useMessages();
  const texts = messages.conversationFiles;
  const [kind, setKind] = useState<FileKind>();
  const [name, setName] = useState("");
  const typed = trimSpace(name);
  const asked = useSettled(typed);
  const list = useInfiniteQuery({
    ...conversationFileQueries.list(space.id, conversationId, {
      ...(kind === undefined ? {} : { kind }),
      ...(asked === "" ? {} : { query: asked }),
    }),
    placeholderData: keepPreviousData,
  });
  const files = list.data?.pages.flatMap((page) => page.items) ?? [];
  // The list still belongs to the choice before, or to what was typed before.
  const stale = list.isPlaceholderData || asked !== typed;
  const narrowed = kind !== undefined || asked !== "";
  const pending = <LoadingLines label={messages.loading} testId="files-pending" className="px-6 py-3" />;

  return (
    <div className="flex flex-col" data-testid="file-browser" data-stale={stale}>
      <div className="sticky top-0 z-10 flex flex-col gap-3 border-b border-border bg-surface px-4 py-3 md:px-6">
        <FileKindFilter value={kind} onChange={setKind} />
        <Input
          type="search"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label={texts.search}
          placeholder={texts.searchPlaceholder}
          maxLength={LIMITS.fileNameLength}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          data-testid="files-search"
        />
      </div>
      {list.isPending ? (
        pending
      ) : list.data === undefined ? (
        <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <>
          {/* A reload that failed after the first page shows above whatever is there. */}
          {list.isError && (
            <div className="px-6 pt-3">
              <ErrorNote error={list.error} testId="files-error" />
            </div>
          )}
          {files.length > 0 ? (
            <ul
              className={cn("flex flex-col divide-y divide-border transition-opacity", stale && "opacity-50")}
              aria-busy={stale}
              data-testid="file-list"
              data-complete={!list.hasNextPage}
            >
              {files.map((entry) => (
                <FileRow
                  key={entry.file.id}
                  space={space}
                  conversationId={conversationId}
                  entry={entry}
                  staysOpen={staysOpen}
                />
              ))}
            </ul>
          ) : stale ? (
            // The choice before found nothing and the new one is on its way: nobody knows yet whether there are files.
            pending
          ) : (
            <div className="flex flex-col gap-1 px-6 py-3" role="status" data-testid="files-empty">
              <p className="text-heading">{narrowed ? texts.noMatch.title : texts.empty.title}</p>
              <p className="text-muted">{narrowed ? texts.noMatch.text : texts.empty.text}</p>
            </div>
          )}
          {list.hasNextPage && !stale && (
            <div className="px-6 py-3">
              <Button
                variant="secondary"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
                data-testid="files-more"
              >
                {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
