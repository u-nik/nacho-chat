import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { workflowsChanged } from "../../src/lib/realtime/workflows.ts";

const KEY = ["get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/workflows", { params: { path: {} } }];
const OTHER = ["get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/workflows", { params: { other: 1 } }];

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

// Lets everything run that is already queued.
function turn() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("workflows.changed makes the channel's list stale at once and reloads it later only where it is shown", async () => {
  const queryClient = client();
  let fetches = 0;
  const queryFn = async () => {
    fetches += 1;
    return { items: [] };
  };
  queryClient.setQueryData(KEY, { items: [{ id: "w1" }] });
  queryClient.setQueryData(OTHER, { items: [] });
  const delayed = [];
  workflowsChanged(queryClient, KEY, (reload) => delayed.push(reload));
  // Whatever opens next loads it afresh; nothing has loaded yet, and another channel's list stays as it was.
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, true);
  assert.equal(queryClient.getQueryState(OTHER)?.isInvalidated, false);
  assert.equal(delayed.length, 1);
  // Nobody shows it: the delayed reload fetches nothing.
  delayed[0]();
  await turn();
  assert.equal(fetches, 0);

  // A composer shows it: after its delay it reloads.
  const observer = new QueryObserver(queryClient, { queryKey: KEY, queryFn, staleTime: Number.POSITIVE_INFINITY });
  const stop = observer.subscribe(() => {});
  await turn();
  const before = fetches;
  workflowsChanged(queryClient, KEY, (reload) => delayed.push(reload));
  await turn();
  assert.equal(fetches, before);
  delayed[1]();
  await turn();
  assert.equal(fetches, before + 1);
  stop();
});
