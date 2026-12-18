import { allSteps, isSendStep, type SummaryNames } from "@/lib/workflows";
import type { Space, WorkflowStep } from "@/types";
import { useChannelNames } from "./use-channel-names";
import { useMemberNames } from "./use-member-names";

// The channels and members the steps name, for their summaries and their fields: a step holds only their IDs.
export function useStepNames(space: Space, steps: readonly WorkflowStep[]): SummaryNames {
  const channels: string[] = [];
  const members: string[] = [];
  for (const step of allSteps(steps)) {
    if (isSendStep(step)) {
      const to = step.to;
      if (to?.kind === "channel" && to.conversationId !== undefined) {
        channels.push(to.conversationId);
      }
      if (to?.kind === "member" && to.memberId !== undefined) {
        members.push(to.memberId);
      }
    }
    if (step.type === "add_to_channel") {
      if (step.channel?.conversationId !== undefined) {
        channels.push(step.channel.conversationId);
      }
      if (step.member?.memberId !== undefined) {
        members.push(step.member.memberId);
      }
    }
    if (step.type === "condition") {
      for (const comparison of step.conditions ?? []) {
        if (comparison.conversationId !== undefined) {
          channels.push(comparison.conversationId);
        }
      }
    }
  }
  const channel = useChannelNames(space.id, channels);
  const member = useMemberNames(space.id, members);
  return { channel: (id) => channel(id) ?? null, member };
}
