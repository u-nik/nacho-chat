import { Fragment } from "react";
import { Badge } from "@/components/ui/badge";
import { usePop } from "@/components/ui/use-pop";
import { type ListCounts, sidebarCounters, unreadBadge } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

interface SidebarCountersProps {
  counts: ListCounts;
  // Whether a change pops the counter: not for what the person is reading (ConversationLink).
  pop: boolean;
  testIds: Record<keyof ListCounts, string>;
  className?: string;
}

// The counters of an entry in the sidebar, or of a collapsed group or section: the unread messages first, then the
// mentions in their own counter ("5 @2"). Each says in words what it counts, for screen readers.
export function SidebarCounters({ counts, pop, testIds, className }: SidebarCountersProps) {
  const texts = useMessages().sidebar;
  const pops = {
    unread: usePop(unreadBadge(counts.unread), pop),
    mentions: usePop(unreadBadge(counts.mentions), pop),
  };
  const shown = sidebarCounters(counts);
  if (shown.length === 0) {
    return null;
  }
  return (
    <span className={cn("flex shrink-0 items-center gap-2", className)}>
      {shown.map((kind) => (
        <Fragment key={kind}>
          <Badge
            key={pops[kind]}
            aria-hidden="true"
            variant={kind === "unread" ? "count" : "mention"}
            className={cn(pops[kind] > 0 && "animate-pop")}
            data-testid={testIds[kind]}
          >
            {kind === "mentions" && "@"}
            {unreadBadge(counts[kind])}
          </Badge>
          <span className="sr-only">{texts[kind]({ count: counts[kind] })}</span>
        </Fragment>
      ))}
    </span>
  );
}
