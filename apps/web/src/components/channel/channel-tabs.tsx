import { type ReactNode, useCallback, useRef, useState } from "react";
import { Area } from "@/components/layout/area";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { DialogDescription, DialogTop } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChannelWebhooks } from "@/components/webhooks/channel-webhooks";
import { ChannelWorkflows } from "@/components/workflows/channel-workflows";
import { type ChannelTab, channelTabs } from "@/lib/channel-dialog";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelMembers } from "./channel-members";
import { ChannelQuickButtons } from "./channel-quick-buttons";
import { ChannelSettingsForm } from "./channel-settings-form";

interface ChannelTabsProps {
  space: Space;
  conversation: Conversation;
  // The tab the dialog opens at.
  initial: ChannelTab;
}

// The content of a channel's dialog. A tab loads what it shows when somebody opens it, "Info" and "Settings" together,
// since they are one form, and stays from then on, out of sight: changing tabs loses no input, and closing the dialog
// asks about it whichever tab it is on.
export function ChannelTabs({ space, conversation, initial }: ChannelTabsProps) {
  const messages = useMessages();
  const texts = messages.channelDialog;
  const [chosen, setChosen] = useState(initial);
  const [opened, setOpened] = useState<ReadonlySet<ChannelTab>>(new Set([initial]));
  const root = useRef<HTMLDivElement>(null);
  const triggers = useRef(new Map<ChannelTab, HTMLButtonElement>());
  const tabs = channelTabs(space, conversation);
  // A right can go while the dialog is open, and its tab with it.
  const tab = tabs.includes(chosen) ? chosen : "info";
  if (!opened.has(tab)) {
    setOpened(new Set([...opened, tab]));
  }
  // They scroll in one area: a tab begins at its start, not where the last one was left.
  const show = useCallback((next: ChannelTab) => {
    root.current?.closest('[data-slot="dialog-body"]')?.scrollTo({ top: 0 });
    setChosen(next);
  }, []);
  // Not the person's choice: what had the focus may be on the tab that goes out of sight.
  const lead = useCallback(
    (next: ChannelTab) => {
      show(next);
      triggers.current.get(next)?.focus();
    },
    [show],
  );
  const about: Record<ChannelTab, string> = {
    info: texts.aboutInfo,
    members: messages.channel.members.description,
    settings: texts.aboutSettings,
    workflows: messages.workflows.channelDialog.description,
    webhooks: messages.webhooks.description,
  };
  const panel = (value: ChannelTab, content: ReactNode) =>
    tabs.includes(value) && (
      <TabsContent value={value} forceMount tabIndex={-1} className="flex flex-1 flex-col data-[state=inactive]:hidden">
        {opened.has(value) && <Area>{content}</Area>}
      </TabsContent>
    );
  return (
    <Tabs
      ref={root}
      value={tab}
      onValueChange={(value) => {
        const next = tabs.find((entry) => entry === value);
        if (next !== undefined) {
          show(next);
        }
      }}
      className="flex-1 gap-6"
    >
      <DialogTop>
        {conversation.membership !== null && (
          // The header has the same buttons: here they are left out if they fail.
          <Area fallback={() => null}>
            <ChannelQuickButtons space={space} conversation={conversation} />
          </Area>
        )}
        <TabsList aria-label={texts.tabs} className="flex flex-wrap" data-testid="channel-tabs">
          {tabs.map((entry) => (
            <TabsTrigger
              key={entry}
              value={entry}
              ref={(element) => {
                if (element === null) {
                  triggers.current.delete(entry);
                } else {
                  triggers.current.set(entry, element);
                }
              }}
              // On a touch device a tab has the least width of a finger, which its name may exceed: so that the row wraps
              // then, it starts from its name.
              className="pointer-coarse:flex-auto"
              data-autofocus={entry === initial ? "" : undefined}
              data-testid={`channel-tab-${entry}`}
            >
              {texts[entry]}
              {entry === "members" && (
                <span className="text-caption" data-testid="channel-tab-count">
                  {conversation.memberCount}
                </span>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
      </DialogTop>
      <DialogDescription>{about[tab]}</DialogDescription>
      {(opened.has("info") || opened.has("settings")) && (
        <div className={cn("flex flex-1 flex-col", tab !== "info" && tab !== "settings" && "hidden")}>
          <Area>
            <ChannelSettingsForm space={space} conversation={conversation} tab={tab} onTab={lead} />
          </Area>
        </div>
      )}
      {panel("members", <ChannelMembers space={space} conversation={conversation} />)}
      {panel(
        "workflows",
        // Switching off takes the row with the focused button away: focus goes to the same button of the next row.
        <FocusKeeper className="flex-1" testId="channel-workflows-region">
          <ChannelWorkflows space={space} conversation={conversation} />
        </FocusKeeper>,
      )}
      {panel("webhooks", <ChannelWebhooks space={space} conversation={conversation} />)}
    </Tabs>
  );
}
