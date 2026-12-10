import { Group, type GroupProps, Panel, type PanelProps, Separator, type SeparatorProps } from "react-resizable-panels";
import { cn } from "@/lib/utils";

// Overrides the library's inline `touch-action: pan-y`, which blocks pinch-zoom (WCAG 1.4.4); separators keep `none`.
const ZOOMABLE = "touch-auto!";

export function ResizablePanelGroup({ className, ...props }: GroupProps) {
  return (
    <Group data-slot="resizable-panel-group" className={cn("min-h-0 min-w-0 flex-1", ZOOMABLE, className)} {...props} />
  );
}

export function ResizablePanel({ className, ...props }: PanelProps) {
  return <Panel data-slot="resizable-panel" className={cn(ZOOMABLE, className)} {...props} />;
}

// The line between two columns: dragged with the mouse, adjusted with the arrow keys on the keyboard. The hit area is a
// wider strip than what is visible, above both columns; for a finger as wide as the library's target.
export function ResizableHandle({ className, ...props }: SeparatorProps) {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn(
        "relative w-px shrink-0 bg-border after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2 after:z-10 hover:bg-control data-[separator=active]:bg-control pointer-coarse:after:w-5",
        className,
      )}
      {...props}
    />
  );
}
