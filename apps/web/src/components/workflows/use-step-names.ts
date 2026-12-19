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
    // The comparisons of a step that goes on only if and of the branches of a step branch; the line under the name of a
    // branch also names the member it compares with.
    const comparisons =
      step.type === "condition"
        ? (step.conditions ?? [])
        : step.type === "branch"
          ? step.branches.flatMap((branch) => branch.conditions)
          : [];
    for (const comparison of comparisons) {
      if (comparison.conversationId !== undefined) {
        channels.push(comparison.conversationId);
      }
      if (step.type === "branch" && comparison.memberId !== undefined) {
        members.push(comparison.memberId);
      }
    }
  }
  const channel = useChannelNames(space.id, channels);
  const member = useMemberNames(space.id, members);
  return { channel: (id) => channel(id) ?? null, member };
}
