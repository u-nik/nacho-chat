import { useMatch, useNavigate, useSearch } from "@tanstack/react-router";
import type { DirectsView } from "@/lib/directs";

export interface DirectsAddress {
  // What the list shows; null: the address shows the sidebar.
  view: DirectsView | null;
  setView: (view: DirectsView) => void;
}

// The list of all direct messages as the address names it (specification 3.6): beside a conversation in its `directs`,
// on the page of its own in `unread`.
export function useDirectsView(): DirectsAddress {
  const navigate = useNavigate();
  const beside = useSearch({ strict: false, select: (search) => search.directs });
  const onlyUnread = useMatch({
    from: "/_app/s/$slug/directs",
    shouldThrow: false,
    select: (match) => match.search.unread === true,
  });
  const page = onlyUnread === undefined ? undefined : onlyUnread ? "unread" : "all";
  return {
    view: beside ?? page ?? null,
    // In the entry of the history that is there. It leaves out what the entry knew of the one before: a column that
    // closed by going back would turn the choice back as well.
    setView: (view) =>
      void navigate({
        to: ".",
        params: true,
        search: (now) => (page === undefined ? { ...now, directs: view } : view === "unread" ? { unread: true } : {}),
        replace: true,
      }),
  };
}
