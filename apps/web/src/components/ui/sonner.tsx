import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
// As a file instead of the <style> element that sonner otherwise inserts itself: the CSP allows only styles from the
// same origin (vite.config.ts).
import "sonner/dist/styles.css";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

// At the top center: at the bottom right, pages end with their buttons, and a toast covered them there.
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="top-center"
      icons={{
        success: <CircleCheck aria-hidden="true" className="size-4 text-success" />,
        error: <CircleAlert aria-hidden="true" className="size-4 text-danger" />,
        warning: <TriangleAlert aria-hidden="true" className="size-4 text-warning" />,
        info: <Info aria-hidden="true" className="size-4 text-muted" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-full items-start gap-3 rounded-surface border border-border bg-surface p-4 text-foreground shadow-raised",
          // The text takes the room up to the buttons, which stay together at the end.
          content: "flex min-w-0 flex-1 flex-col gap-1",
          title: "text-label",
          description: "text-caption whitespace-pre-line text-muted",
          // A toast's one way onward, such as into the view it reports on.
          actionButton: cn(buttonVariants({ variant: "secondary", size: "sm" }), "ml-auto shrink-0 self-center"),
          // The way to put it aside without going there, such as "Later" for a call that rings.
          cancelButton: cn(buttonVariants({ variant: "ghost", size: "sm" }), "shrink-0 self-center"),
        },
      }}
      {...props}
    />
  );
}
