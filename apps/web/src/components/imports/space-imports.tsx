import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { hasErrorCode } from "@/lib/api/errors";
import { dropImportUpload, useImportUploadStore } from "@/lib/import-upload";
import { isImportOpen } from "@/lib/imports";
import { importQueries } from "@/lib/queries/imports";
import { useMessages } from "@/messages";
import type { Space, SpaceImport } from "@/types";
import { ImportHistory } from "./import-history";
import { ImportPreview } from "./import-preview";
import { ImportReport } from "./import-report";
import { ImportStart } from "./import-start";
import { ImportUploading } from "./import-uploading";
import { ImportWorking } from "./import-working";

// The imports of a Space (3.34): the one that runs, where it is; otherwise how the last one ended, and the way to a new
// one. A Space has one at a time.
export function SpaceImports({ space }: { space: Space }) {
  const messages = useMessages();
  const list = useInfiniteQuery(importQueries.list(space.id));
  if (list.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="imports-pending">
        {messages.loading}
      </p>
    );
  }
  if (list.data === undefined) {
    return <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />;
  }
  const [latest, ...earlier] = list.data.pages.flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-12">
      {list.isError && <ErrorNote error={list.error} testId="imports-error" />}
      {latest !== undefined && isImportOpen(latest.status) ? (
        <CurrentImport space={space} current={latest} />
      ) : (
        <>
          {latest !== undefined && <ImportReport space={space} ended={latest} />}
          <ImportStart spaceId={space.id} />
        </>
      )}
      {earlier.length > 0 && <ImportHistory entries={earlier} />}
      {list.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
            data-testid="imports-more"
          >
            {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}

function CurrentImport({ space, current }: { space: Space; current: SpaceImport }) {
  const spaceId = space.id;
  // Another owner began it first, and the server refused the one of this tab. Once it has ended, nothing is in the way.
  const refused = useImportUploadStore(({ uploads }) => hasErrorCode(uploads[spaceId]?.error, "import_running"));
  useEffect(() => {
    if (refused) {
      dropImportUpload(spaceId);
    }
  }, [refused, spaceId]);
  switch (current.status) {
    case "uploading":
      return <ImportUploading spaceId={spaceId} current={current} />;
    case "ready":
      return <ImportPreview key={current.id} space={space} current={current} />;
    case "checking":
    case "importing":
    case "cancelling":
      return <ImportWorking spaceId={spaceId} current={current} phase={current.status} />;
    default:
      return null;
  }
}
