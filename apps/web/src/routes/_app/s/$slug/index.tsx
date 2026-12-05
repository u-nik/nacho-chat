import { createFileRoute, redirect } from "@tanstack/react-router";

// Bis es Channels gibt (M2), ist die Mitgliederliste die erste Ansicht eines Space.
export const Route = createFileRoute("/_app/s/$slug/")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/s/$slug/members", params, replace: true });
  },
});
