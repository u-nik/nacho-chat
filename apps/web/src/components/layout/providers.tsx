import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { queryClient } from "@/lib/queries/client";
import { AlertDialogHost } from "./alert-dialog-host";
import { Notifications } from "./notifications";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <AlertDialogHost />
      <Notifications />
    </QueryClientProvider>
  );
}
