import { type SummaryNames, stepDestinations } from "@/lib/workflows";
import type { Space, WorkflowStep } from "@/types";
import { useChannelNames } from "./use-channel-names";
import { useMemberNames } from "./use-member-names";

// The channels and members the steps name, for their summaries: a step holds only their IDs.
export function useStepNames(space: Space, steps: readonly WorkflowStep[]): SummaryNames {
  const { channels, members } = stepDestinations(steps);
  const channel = useChannelNames(space.id, channels);
  const member = useMemberNames(space.id, members);
  return { channel: (id) => channel(id) ?? null, member };
}
