import { Group, type GroupProps, Panel, type PanelProps, Separator, type SeparatorProps } from "react-resizable-panels";
import { cn } from "@/lib/utils";

export function ResizablePanelGroup({ className, ...props }: GroupProps) {
  return <Group data-slot="resizable-panel-group" className={cn("min-h-0 min-w-0 flex-1", className)} {...props} />;
}

export function ResizablePanel(props: PanelProps) {
  return <Panel data-slot="resizable-panel" {...props} />;
}

// The line between two columns: dragged with the mouse, adjusted with the arrow keys on the keyboard. The hit area is a
// wider strip than what is visible.
export function ResizableHandle({ className, ...props }: SeparatorProps) {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn(
        "relative w-px shrink-0 bg-border after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2 hover:bg-control data-[separator=active]:bg-control",
        className,
      )}
      {...props}
    />
  );
}
