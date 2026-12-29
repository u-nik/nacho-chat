// The build that a dialog and a confirmation prompt share (DESIGN.md, Spacing and sizes). The box has the border and the
// rounded corners and does not scroll; between the title and the buttons only the content does, so that its scrollbar
// stays inside the border.
export const DIALOG_BOX =
  "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-3rem)] w-[calc(100%-3rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-surface border border-border bg-surface shadow-raised data-[state=open]:animate-open";

// What lies in the box. In a low window title and buttons would leave nothing to the content: there everything scrolls
// together.
export const DIALOG_FRAME = "relative flex min-h-0 flex-1 flex-col low:m-2 low:overflow-y-auto";

export const DIALOG_HEADER = "mx-2 flex flex-col gap-4 px-4 pt-6 pb-1 low:mx-0 low:pt-4";

// What has the focus stays clear of the title and of the buttons, which stick to the lower edge in a form. `relative`:
// what is positioned in the content, such as a text for screen readers, would otherwise lie outside of the scrolling
// area and make the box scroll.
export const DIALOG_BODY =
  "relative mx-2 mb-2 flex min-h-0 flex-1 scroll-pt-20 scroll-pb-24 flex-col gap-6 overflow-y-auto px-4 pt-1 low:mx-0 low:mb-0 low:flex-none low:overflow-visible";
