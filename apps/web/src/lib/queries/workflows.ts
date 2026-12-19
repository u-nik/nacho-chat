import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { scheduleRefresh } from "@/lib/workflows";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const WORKFLOWS_PATH = "/api/v1/spaces/{spaceId}/workflows" satisfies keyof paths;
const WORKFLOW_PATH = "/api/v1/spaces/{spaceId}/workflows/{workflowId}" satisfies keyof paths;
const RUNS_PATH = "/api/v1/spaces/{spaceId}/workflows/{workflowId}/runs" satisfies keyof paths;

export const workflowQueries = {
  // The workflows of a Space by name, for whoever may manage bots (3.25). No event keeps it current: it loads whenever
  // the list opens; the route's loader loads it, and the view does not load it a second time when it mounts. While it
  // is shown, it loads again when a next run it shows has come (scheduleRefresh).
  list: (spaceId: string) =>
    infiniteQueryOptions({
      ...cursorQueryOptions(
        $api.queryOptions("get", WORKFLOWS_PATH, { params: { path: { spaceId } } }).queryKey,
        async (cursor, signal) => {
          const { data } = await api.GET(WORKFLOWS_PATH, {
            params: { path: { spaceId }, query: cursorQuery(cursor) },
            signal,
          });
          return data;
        },
      ),
      staleTime: 0,
      refetchOnMount: false,
      refetchInterval: (query) =>
        scheduleRefresh(
          query.state.data?.pages.flatMap((page) => page.items.map((workflow) => workflow.nextRunAt)) ?? [],
          Date.now(),
        ),
    }),
  // The whole record the editor saves with its ETag. It loads whenever the editor opens, through the route's loader,
  // so that a save does not start from a version another tab has replaced since. While it is shown, it loads again when
  // its next run has come (scheduleRefresh); the job of a schedule changes no version.
  detail: (spaceId: string, workflowId: string) =>
    queryOptions({
      ...$api.queryOptions("get", WORKFLOW_PATH, { params: { path: { spaceId, workflowId } } }),
      staleTime: 0,
      refetchOnMount: false,
      refetchInterval: (query) => scheduleRefresh([query.state.data?.nextRunAt], Date.now()),
    }),
  // The templates the server brings, in the language of the account, for "New workflow". No event keeps it current:
  // it loads whenever the dialog offers it.
  templates: (spaceId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/workflow-templates", { params: { path: { spaceId } } }),
      staleTime: 0,
    }),
  // Where the workflow is switched on. No event tells the editor about a channel that was archived or a bot that left
  // one: the list loads again whenever the editor opens.
  channels: (spaceId: string, workflowId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/workflows/{workflowId}/channels", {
        params: { path: { spaceId, workflowId } },
      }),
      staleTime: 0,
    }),
  // The history, newest first, in the state the filter names (empty: every state). No event keeps it current, as for
  // the audit log: it loads whenever the editor opens and when the person asks for it again.
  runs: (spaceId: string, workflowId: string, state: string) => {
    const query = state === "" ? {} : { state };
    return infiniteQueryOptions({
      ...cursorQueryOptions(
        $api.queryOptions("get", RUNS_PATH, { params: { path: { spaceId, workflowId }, query } }).queryKey,
        async (cursor, signal) => {
          const { data } = await api.GET(RUNS_PATH, {
            params: { path: { spaceId, workflowId }, query: { ...query, ...cursorQuery(cursor) } },
            signal,
          });
          return data;
        },
      ),
      staleTime: 0,
    });
  },
  // One run with what each of its steps came to: loads when its row opens, and the row's line reads it from then on.
  run: (spaceId: string, workflowId: string, runId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/workflows/{workflowId}/runs/{runId}", {
        params: { path: { spaceId, workflowId, runId } },
      }),
      staleTime: 0,
    }),
  // What is switched on in a channel, as everybody in it sees it: the composer's start menu and the channel's dialog.
  // `workflows.changed` of the conversation reloads it.
  inChannel: (spaceId: string, conversationId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/workflows", {
        params: { path: { spaceId, conversationId } },
      }),
    ),
};

export const workflowKeys = {
  // The list of a Space's workflows; the editor's record, its channels and its runs have keys of their own.
  ofSpace: (spaceId: string) => ["get", WORKFLOWS_PATH, { params: { path: { spaceId } } }] as const,
  // What is switched on in each channel of a Space.
  inChannels: (spaceId: string) =>
    [
      "get",
      "/api/v1/spaces/{spaceId}/conversations/{conversationId}/workflows",
      { params: { path: { spaceId } } },
    ] as const,
  // The runs of a workflow loaded one by one, with their steps.
  runDetails: (spaceId: string, workflowId: string) =>
    [
      "get",
      "/api/v1/spaces/{spaceId}/workflows/{workflowId}/runs/{runId}",
      { params: { path: { spaceId, workflowId } } },
    ] as const,
  // The history of a workflow under every filter.
  runs: (spaceId: string, workflowId: string) =>
    ["get", RUNS_PATH, { params: { path: { spaceId, workflowId } } }] as const,
};
