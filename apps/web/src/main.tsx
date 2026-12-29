import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PendingView } from "@/components/layout/pending-view";
import { Providers } from "@/components/layout/providers";
import { RouteError } from "@/components/layout/route-error";
import { listenForInstall } from "@/lib/browser-install";
import { reportClientError, startErrorReporting } from "@/lib/error-reporting";
import { queryClient } from "@/lib/queries/client";
import { afterStepBack } from "@/lib/step-back";
import { startMessages } from "@/messages";
import { routeTree } from "./routeTree.gen";
import "./globals.css";

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  // The query cache decides when data is reloaded, not the router.
  defaultPreloadStaleTime: 0,
  defaultPendingComponent: PendingView,
  defaultPendingMs: 300,
  defaultErrorComponent: RouteError,
  defaultOnCatch: (error) => reportClientError("render", error),
});

// Every link and every `useNavigate` comes through here.
router.navigate = afterStepBack(router.navigate);

startErrorReporting(() => router.state.matches.at(-1)?.fullPath);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
  interface HistoryState {
    // The entry belongs to an open layer: going back closes it (src/lib/layers.ts).
    layer?: boolean;
    // The thread, the pinned messages or the files were opened from the conversation in the entry before: closing goes
    // back there.
    sideOpened?: boolean;
  }
}

declare global {
  // Radix primitives take the nonce for the <style> elements they insert themselves from this variable.
  var __webpack_nonce__: string | undefined;
}

// api gives every document a nonce (CSP); Vite stores it in this meta element (vite.config.ts, html.cspNonce).
const nonce = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce;
if (nonce) {
  globalThis.__webpack_nonce__ = nonce;
}

// The browser may offer to install the app before anything has rendered.
listenForInstall();

const root = document.getElementById("root");
if (!root) {
  throw new Error("#root is missing from the document");
}

// Nothing appears before the texts are there, those of the browser's language: the route `_app` waits for the profile's.
// If they cannot be loaded, the page stays empty, as without this script, and the error goes out as one nobody handles.
void startMessages(undefined).then(() =>
  createRoot(root).render(
    <StrictMode>
      <Providers>
        <RouterProvider router={router} />
      </Providers>
    </StrictMode>,
  ),
);
