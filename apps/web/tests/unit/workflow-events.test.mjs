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
  // Loaded once by a view that is gone by now: the query knows how to fetch, nobody shows it.
  await queryClient.fetchQuery({ queryKey: KEY, queryFn });
  queryClient.setQueryData(OTHER, { items: [] });
  fetches = 0;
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

test("a fetch of the channel's list under way when the event arrives is followed by another", async () => {
  const queryClient = client();
  let answer = () => {};
  let fetches = 0;
  const queryFn = () => {
    fetches += 1;
    return fetches === 1 ? new Promise((resolve) => (answer = () => resolve({ items: [] }))) : { items: [] };
  };
  const observer = new QueryObserver(queryClient, { queryKey: KEY, queryFn, staleTime: Number.POSITIVE_INFINITY });
  const stop = observer.subscribe(() => {});
  await turn();
  assert.equal(fetches, 1);
  // The first answer was read before the change: once it arrives, the list counts as stale and reloads.
  workflowsChanged(queryClient, KEY, () => {});
  answer();
  await turn();
  await turn();
  assert.equal(fetches, 2);
  stop();
});
