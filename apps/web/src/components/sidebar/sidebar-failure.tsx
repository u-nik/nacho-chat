import { RotateCcw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface SidebarFailureProps {
  // What did not load.
  text: string;
  onRetry: () => void;
  testId: string;
  retryTestId?: string;
}

// A list of the sidebar that did not load: a note in `danger` and, below it, the way to try again as an outline button
// (DESIGN.md, Spacing and sizes).
export function SidebarFailure({ text, onRetry, testId, retryTestId }: SidebarFailureProps) {
  const retry = useMessages().errorView.retry;
  return (
    <div role="alert" className="flex flex-col items-start gap-2" data-testid={testId}>
      <p className="flex w-full items-center gap-2 rounded-control border border-danger bg-danger/10 px-3 py-2 text-caption text-foreground">
        <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
        {text}
      </p>
      <Button variant="secondary" size="sm" className="border-control" onClick={onRetry} data-testid={retryTestId}>
        <RotateCcw aria-hidden="true" />
        {retry}
      </Button>
    </div>
  );
}
