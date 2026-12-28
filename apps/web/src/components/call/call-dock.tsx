import { Link, useParams } from "@tanstack/react-router";
import { Phone } from "lucide-react";
import { useCallStore } from "@/lib/call-session";
import { useMessages } from "@/messages";
import { CallControls } from "./call-controls";

// The call while the person reads elsewhere: a narrow strip above the content with the conversation, who speaks and
// the buttons. The conversation of the call has the call's own view instead.
export function CallDock() {
  const texts = useMessages().call;
  const place = useCallStore((state) => state.place);
  const status = useCallStore((state) => state.status);
  const people = useCallStore((state) => state.people);
  const { conversationId } = useParams({ strict: false });
  if (place === null || status === "idle" || conversationId === place.conversationId) {
    return null;
  }
  const speaking = people.find((person) => person.speaking && !person.local);
  const state =
    status === "joining"
      ? texts.joining
      : status === "reconnecting"
        ? texts.reconnecting
        : speaking !== undefined
          ? speaking.name
          : texts.people({ count: people.length });
  return (
    <section
      aria-label={texts.region({ name: place.title })}
      className="flex shrink-0 items-center gap-3 border-b border-border bg-surface px-4 py-2"
      data-testid="call-dock"
      data-status={status}
    >
      <Phone aria-hidden="true" className="size-4 shrink-0 text-success" />
      <div className="flex min-w-0 flex-1 flex-col">
        <Link
          to="/s/$slug/c/$conversationId"
          params={{ slug: place.slug, conversationId: place.conversationId }}
          className="truncate text-label font-semibold hover:underline"
          title={texts.open}
          data-testid="call-dock-open"
        >
          {place.title}
        </Link>
        <span className="truncate text-caption text-muted" aria-live="polite">
          {state}
        </span>
      </div>
      <CallControls compact />
    </section>
  );
}
