import { createFileRoute, redirect } from "@tanstack/react-router";

// The address the scheduled messages had before the drafts joined them.
export const Route = createFileRoute("/_app/s/$slug/scheduled")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/s/$slug/drafts", params, search: { tab: "scheduled" }, replace: true });
  },
});
