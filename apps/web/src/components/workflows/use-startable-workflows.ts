import { useQuery } from "@tanstack/react-query";
import { workflowQueries } from "@/lib/queries/workflows";
import { startableWorkflows } from "@/lib/workflows";
import type { ChannelWorkflow, Space } from "@/types";

interface StartableWorkflows {
  workflows: ChannelWorkflow[];
  // The list has been answered, with workflows or without; until then the lightning is missing because nothing is known.
  settled: boolean;
}

// What the composer offers to start in a channel. A pod that does not know the routes yet answers 404: then there is
// nothing to start, and the lightning stays away (specification 9).
export function useStartableWorkflows(space: Space, conversationId: string, enabled: boolean): StartableWorkflows {
  const query = useQuery({ ...workflowQueries.inChannel(space.id, conversationId), enabled });
  return {
    workflows: startableWorkflows(query.data?.items ?? []),
    settled: query.isSuccess || query.isError,
  };
}
