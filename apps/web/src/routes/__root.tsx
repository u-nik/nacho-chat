import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorView } from "@/components/layout/error-view";
import { buttonVariants } from "@/components/ui/button";
import { useLocale, useMessages, useProfileLanguage } from "@/messages";

interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Root,
  errorComponent: RootError,
  notFoundComponent: NotFound,
});

function Root() {
  useProfileLanguage();
  const locale = useLocale();
  // Screen readers and hyphenation follow the document's language; it follows the interface.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return <Outlet />;
}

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
