import { useQuery } from "@tanstack/react-query";
import { workflowQueries } from "@/lib/queries/workflows";
import { startableWorkflows, startListProblem } from "@/lib/workflows";
import type { ChannelWorkflow, Space } from "@/types";

interface StartableWorkflows {
  workflows: ChannelWorkflow[];
  // The list has been answered, with workflows or without; until then the lightning is missing because nothing is known.
  settled: boolean;
  // Why the list could not be loaded; the lightning then offers to try again instead of the workflows.
  error: unknown;
  retry: () => void;
}

// What the composer offers to start in a channel. A pod that does not know the routes yet answers 404: then there is
// nothing to start, and the lightning stays away without a word (specification 9). Every other error shows.
export function useStartableWorkflows(space: Space, conversationId: string, enabled: boolean): StartableWorkflows {
  const query = useQuery({ ...workflowQueries.inChannel(space.id, conversationId), enabled });
  return {
    workflows: startableWorkflows(query.data?.items ?? []),
    settled: query.isSuccess || query.isError,
    error: startListProblem(query.error),
    retry: () => void query.refetch(),
  };
}
