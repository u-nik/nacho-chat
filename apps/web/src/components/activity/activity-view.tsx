import { useId, useState } from "react";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ACTIVITY_TABS, type ActivityTab, activityFilter } from "@/lib/activity";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { ActivityList } from "./activity-list";

interface ActivityViewProps {
  space: Space;
  tab: ActivityTab;
  unread: boolean;
  onTab: (tab: ActivityTab) => void;
  onUnread: (unread: boolean) => void;
}

function isTab(value: string): value is ActivityTab {
  return ACTIVITY_TABS.some((tab) => tab === value);
}

// What concerned the person in one Space, by kind and, except for reactions, only what is unread.
export function ActivityView({ space, tab, unread, onTab, onUnread }: ActivityViewProps) {
  const texts = useMessages().activity;
  const switchId = useId();
  // Up to where the person had seen their activity when they opened the view, on whichever tab: what is new stays marked
  // while they are here, although the visit is stored at once. Undefined until the first list is there.
  const [visited, setVisited] = useState<string | null>();
  const filter = activityFilter(tab, unread);
  return (
    <Tabs
      className="gap-4"
      value={tab}
      onValueChange={(value) => {
        if (isTab(value)) {
          onTab(value);
        }
      }}
    >
      <div className="flex min-h-9 flex-wrap items-center gap-x-6 gap-y-3">
        <TabsList aria-label={texts.filter} className="max-w-full flex-wrap">
          {ACTIVITY_TABS.map((name) => (
            <TabsTrigger key={name} value={name} data-testid={`activity-tab-${name}`}>
              {texts.tabs[name]}
            </TabsTrigger>
          ))}
        </TabsList>
        {/* A reaction has no read state: there is nothing to choose. */}
        {tab !== "reactions" && (
          <div className="flex items-center gap-2">
            <Switch id={switchId} checked={unread} onCheckedChange={onUnread} data-testid="activity-unread-only" />
            <Label htmlFor={switchId}>{texts.onlyUnread}</Label>
          </div>
        )}
      </div>
      <TabsContent value={tab} tabIndex={-1}>
        {/* Rows disappear once they are read: focus stays in the list. */}
        <FocusKeeper testId="activity-region">
          <ActivityList
            key={`${tab}:${filter.unread}`}
            space={space}
            filter={filter}
            visited={visited}
            onLoaded={setVisited}
          />
        </FocusKeeper>
      </TabsContent>
    </Tabs>
  );
}
