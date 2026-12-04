import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet, useRouter } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorView } from "@/components/layout/error-view";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  errorComponent: RootError,
  notFoundComponent: NotFound,
});

function RootError({ error }: { error: unknown }) {
  const router = useRouter();
  return <ErrorView error={error} onRetry={() => void router.invalidate()} />;
}

function NotFound() {
  const messages = useMessages();
  return (
    <CenteredPage title={messages.notFound.title} testId="not-found">
      <p className="text-muted">{messages.notFound.text}</p>
      <div>
        <Link to="/" className={buttonVariants({ variant: "secondary" })} data-testid="not-found-home">
          {messages.notFound.home}
        </Link>
      </div>
    </CenteredPage>
  );
}
