import type { Conversation } from "../types/index.ts";
import type { Standing } from "./permissions.ts";
import { webhookRights } from "./webhooks.ts";
import { channelWorkflowRights } from "./workflows.ts";

export type ChannelTab = "info" | "members" | "settings" | "workflows" | "webhooks";

type ChannelFacts = Pick<Conversation, "kind" | "membership" | "archivedAt" | "postingRestricted">;

// The tabs of a channel's dialog (docs/specification.md 3.5). Everybody who opens it sees its details, its members and its
// settings; what is switched on in it, who is in it and no guest (3.25), and its webhooks, whoever manages bots (3.23).
export function channelTabs(space: Standing, conversation: ChannelFacts): ChannelTab[] {
  const tabs: ChannelTab[] = ["info", "members", "settings"];
  if (channelWorkflowRights(space, conversation).see) {
    tabs.push("workflows");
  }
  if (webhookRights(space, conversation).manage) {
    tabs.push("webhooks");
  }
  return tabs;
}
