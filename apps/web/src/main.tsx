import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PendingView } from "@/components/layout/pending-view";
import { Providers } from "@/components/layout/providers";
import { RouteError } from "@/components/layout/route-error";
import { queryClient } from "@/lib/queries/client";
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
  defaultErrorComponent: RouteError,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

declare global {
  // Aus dieser Variable nehmen die Bausteine von Radix die Nonce für <style>-Elemente, die sie selbst einfügen.
  var __webpack_nonce__: string | undefined;
}

// api gibt jedem Dokument eine Nonce (CSP); Vite hinterlegt sie in diesem Meta-Element (vite.config.ts, html.cspNonce).
const nonce = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce;
if (nonce) {
  globalThis.__webpack_nonce__ = nonce;
}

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
