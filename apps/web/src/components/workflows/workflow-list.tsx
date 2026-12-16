import { useInfiniteQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { workflowQueries } from "@/lib/queries/workflows";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CreateWorkflowDialog } from "./create-workflow-dialog";
import { WorkflowRow } from "./workflow-row";

// The workflows of a Space by name, and creating a new one, which then opens in the editor.
export function WorkflowList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.workflows;
  const query = useInfiniteQuery(workflowQueries.list(space.id));
  const [creating, setCreating] = useState(false);
  const region = useRef<HTMLDivElement>(null);

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="workflows-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const workflows = query.data.pages.flatMap((page) => page.items);
  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-4">
      <div>
        <Button onClick={() => setCreating(true)} data-testid="workflow-create">
          <Plus aria-hidden="true" />
          {texts.create}
        </Button>
        <CreateWorkflowDialog
          space={space}
          open={creating}
          onOpenChange={setCreating}
          fallbackFocus={() => region.current}
        />
      </div>
      {query.isError && <ErrorNote error={query.error} testId="workflows-error" />}
      {workflows.length === 0 ? (
        <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="workflows-empty">
          {texts.empty}
        </p>
      ) : (
        <ul
          aria-label={texts.list}
          className="flex flex-col divide-y divide-border overflow-hidden rounded-surface border border-border"
          data-testid="workflow-list"
          data-complete={!query.hasNextPage}
        >
          {workflows.map((workflow) => (
            <WorkflowRow key={workflow.id} space={space} workflow={workflow} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="workflows-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
