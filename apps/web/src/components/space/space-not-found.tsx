import { Link } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";

// Unbekannter oder fremder Slug: Die Ansicht verrät nicht, ob es den Space für andere gibt.
export function SpaceNotFound() {
  const messages = useMessages();
  return (
    <CenteredPage title={messages.space.notFound.title} testId="space-not-found">
      <p className="text-muted">{messages.space.notFound.text}</p>
      <div>
        <Link to="/" className={buttonVariants({ variant: "secondary" })} data-testid="space-not-found-home">
          {messages.common.home}
        </Link>
      </div>
    </CenteredPage>
  );
}
