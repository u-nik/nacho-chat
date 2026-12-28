import { useQuery } from "@tanstack/react-query";
import { type LinkProps, useParams } from "@tanstack/react-router";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { isChannel } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import type { Space } from "@/types";

// The way to the list of all direct messages. Where it stands beside the content, a direct message that is open stays as
// it is, with the column at its side; from anywhere else, the page of the list finds one to open.
export function useDirectsWay(space: Space): Pick<LinkProps, "to" | "params" | "search"> {
  const wide = useWideLayout();
  const openId = useParams({ strict: false, select: (params) => params.conversationId });
  const { data: direct } = useQuery({
    ...conversationQueries.list(space.id),
    enabled: false,
    select: (list) => list.items.some((entry) => entry.id === openId && !isChannel(entry)),
  });
  return wide && direct === true
    ? { to: ".", params: true, search: (now) => ({ ...now, directs: "all" }) }
    : { to: "/s/$slug/directs", params: { slug: space.slug } };
}
