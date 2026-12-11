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

// The gap between two columns on the shell, 8 px wide; its line shows only while hovered or dragged. Dragged with the
// mouse, adjusted with the arrow keys on the keyboard; for a finger the hit area is as wide as the library's target.
// Line and focus ring lie on the shell, in the navigation's colors.
export function ResizableHandle({ className, ...props }: SeparatorProps) {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn(
        "nav-scope relative w-2 shrink-0 before:absolute before:inset-y-2 before:left-1/2 before:w-px before:-translate-x-1/2 hover:before:bg-control data-[separator=active]:before:bg-control after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2 after:z-10 pointer-coarse:after:w-5",
        className,
      )}
      {...props}
    />
  );
}
