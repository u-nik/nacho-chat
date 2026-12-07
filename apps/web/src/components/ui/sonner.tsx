import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
// Als Datei statt des <style>-Elements, das sonner sonst selbst einfügt: Die CSP erlaubt nur Styles der eigenen Origin (vite.config.ts).
import "sonner/dist/styles.css";

// Oben in der Mitte: Unten rechts enden Seiten mit ihren Schaltflächen, und ein Toast lag dort über ihnen.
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
          content: "flex min-w-0 flex-col gap-1",
          title: "text-label",
          description: "text-caption whitespace-pre-line text-muted",
        },
      }}
      {...props}
    />
  );
}
