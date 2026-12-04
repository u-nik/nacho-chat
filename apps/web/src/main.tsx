import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PendingView } from "@/components/layout/pending-view";
import { Providers } from "@/components/layout/providers";
import { queryClient } from "@/lib/queries/client";
import { locale } from "@/messages";
import { routeTree } from "./routeTree.gen";
import "./globals.css";

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  // Der Query-Cache entscheidet, wann Daten neu geladen werden, nicht der Router.
  defaultPreloadStaleTime: 0,
  defaultPendingComponent: PendingView,
  defaultPendingMs: 300,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

document.documentElement.lang = locale;

const root = document.getElementById("root");
if (!root) {
  throw new Error("#root fehlt im Dokument");
}

createRoot(root).render(
  <StrictMode>
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  </StrictMode>,
);
