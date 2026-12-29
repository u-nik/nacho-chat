import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RUN_STATES } from "@/constants/workflows";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";
import { RunRow } from "./run-row";
import { useChannelNames } from "./use-channel-names";
import { useRunActions } from "./use-run-actions";

// A workflow's history, newest first, with a filter by state and "Load more". Nothing keeps it current on its own, as
// for the audit log: it loads when the editor opens and on "Refresh". While another filter loads, the old rows stay.
export function WorkflowRuns({ space, workflow }: { space: Space; workflow: Workflow }) {
  const messages = useMessages();
  const texts = messages.workflows.runs;
  const queryClient = useQueryClient();
  const [state, setState] = useState("");
  const filterId = useId();
  const list = useInfiniteQuery({
    ...workflowQueries.runs(space.id, workflow.id, state),
    placeholderData: keepPreviousData,
  });
  const actions = useRunActions(space, workflow.id);
  const runs = list.data?.pages.flatMap((page) => page.items) ?? [];
  // How many runs the caps kept a trigger from starting lately; a pod of the release before does not say (absent).
  const capped = list.data?.pages[0]?.cappedCount ?? 0;
  const names = useChannelNames(
    space.id,
    runs.flatMap((run) => (run.conversationId === null ? [] : [run.conversationId])),
  );
  // The rows still belong to another filter, or the history is loading again right now.
  const stale = list.isPlaceholderData || list.isRefetching;

  const controls = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex min-w-40 flex-col gap-2">
        <Label htmlFor={filterId}>{texts.filter}</Label>
        <NativeSelect
          id={filterId}
          value={state}
          onChange={(event) => setState(event.target.value)}
          data-testid="workflow-runs-filter"
        >
          <option value="">{texts.all}</option>
          {RUN_STATES.map((known) => (
            <option key={known} value={known}>
              {texts.state[known]}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Button
        variant="secondary"
        size="sm"
        disabled={list.isFetching}
        onClick={() => {
          void list.refetch();
          // An opened run shows its steps: they may have gone on as well.
          void queryClient.invalidateQueries({ queryKey: workflowKeys.runDetails(space.id, workflow.id) });
        }}
        data-testid="workflow-runs-refresh"
      >
        <RefreshCw aria-hidden="true" className={cn(list.isRefetching && "motion-safe:animate-spin")} />
        {texts.refresh}
      </Button>
    </div>
  );

  if (list.isPending) {
    return (
      <div className="flex flex-col gap-4">
        {controls}
        <p role="status" className="text-muted" data-testid="workflow-runs-pending">
          {messages.loading}
        </p>
      </div>
    );
  }
  if (list.data === undefined) {
    return (
      <div className="flex flex-col gap-4">
        {controls}
        <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="workflow-runs">
      {controls}
      {list.isError && <ErrorNote error={list.error} testId="workflow-runs-error" />}
      {capped > 0 && (
        <Notice tone="warning" testId="workflow-runs-capped">
          {texts.capped({ count: capped })}
        </Notice>
      )}
      {runs.length === 0 ? (
        list.isPlaceholderData ? (
          <p role="status" className="text-muted" data-testid="workflow-runs-pending">
            {messages.loading}
          </p>
        ) : (
          <p
            className="rounded-surface border border-border p-6 text-center text-muted"
            data-testid="workflow-runs-empty"
            data-filtered={state !== ""}
          >
            {state === "" ? texts.empty : texts.emptyFiltered}
          </p>
        )
      ) : (
        <ul
          aria-label={texts.list}
          aria-busy={stale || actions.busy}
          className={cn(
            "flex flex-col divide-y divide-border rounded-surface border border-border transition-opacity",
            stale && "opacity-50",
          )}
          data-testid="workflow-run-list"
          data-stale={stale}
          data-complete={!list.hasNextPage}
        >
          {runs.map((run) => (
            <RunRow
              key={run.id}
              space={space}
              workflow={workflow}
              run={run}
              channelName={run.conversationId === null ? null : names(run.conversationId)}
              onCancel={actions.cancel}
              busy={actions.busy}
            />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
            data-testid="workflow-runs-more"
          >
            {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
