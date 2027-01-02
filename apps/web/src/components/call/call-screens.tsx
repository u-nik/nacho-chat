import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CallPerson } from "@/lib/call-session";
import { arrangeScreens, gridColumns, keptChoice, screenClick } from "@/lib/calls";
import { keepFocusIn } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { CallScreen } from "./call-screen";
import { useNarrowCall } from "./use-narrow-call";

interface CallScreensProps {
  // Whose screens show, in their order (shownScreens).
  screens: readonly CallPerson[];
  // The tiles of everybody in the call, and how many there are.
  children: ReactNode;
  tiles: number;
}

// The screens of a call with its people. Without a large screen the people stand in a grid; beside a single screen
// they are a strip, and with two of them a row below, so that the screens get the full width. A screen keeps its element
// wherever it stands: moved into another one, its picture would stop for a moment, and its button would lose the focus.
export function CallScreens({ screens, children, tiles }: CallScreensProps) {
  const texts = useMessages().call;
  const area = useRef<HTMLDivElement>(null);
  const narrow = useNarrowCall(area);
  // A screen's buttons go with it, and the one that enlarges it once there is nothing to enlarge.
  useEffect(() => (area.current === null ? undefined : keepFocusIn(area.current)), []);
  const [chosen, setChosen] = useState<string | null>(null);
  const kept = keptChoice(screens, chosen);
  if (kept !== chosen) {
    setChosen(kept);
  }
  const { large } = arrangeScreens(screens, chosen, narrow);
  const layout = large.length === 0 ? "grid" : screens.length === 1 ? "beside" : "below";
  return (
    <div
      ref={area}
      className={cn(
        "min-h-0 flex-1 gap-3",
        layout === "below"
          ? "grid grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto]"
          : "flex justify-center",
        large.length === 2 && "grid-cols-2",
      )}
      data-testid="call-area"
      data-layout={layout}
    >
      {screens.map((person) => {
        const isLarge = large.includes(person);
        const click = screenClick(screens, chosen, narrow, person.id);
        return (
          <CallScreen
            key={person.id}
            person={person}
            large={isLarge}
            click={click === null ? null : { action: click.action, run: () => setChosen(click.chosen) }}
            className={cn(
              isLarge && layout === "beside" && "flex-1",
              isLarge && layout === "below" && "row-start-1",
              isLarge && large.length === 1 && "col-span-2",
              !isLarge && layout === "below" && "row-start-2 aspect-video h-20 pointer-coarse:h-24",
              !isLarge && layout === "grid" && "order-last aspect-video w-40 shrink-0 self-center",
            )}
          />
        );
      })}
      {/* The people scroll where there are many; with the keyboard only if the area can take focus. The lint rule against
          `tabIndex` on non-interactive elements is turned off for this file (biome.json). */}
      <section
        aria-label={texts.people({ count: tiles })}
        tabIndex={0}
        className={cn(
          "min-h-0 gap-2 -outline-offset-2",
          layout === "grid" && "grid min-w-0 flex-1 place-content-center overflow-y-auto",
          layout === "beside" && "flex w-40 shrink-0 flex-col overflow-y-auto",
          layout === "below" && "row-start-2 flex h-20 min-w-0 overflow-x-auto pointer-coarse:h-24 *:shrink-0",
          layout === "below" && large.length === 2 && "col-span-2",
        )}
        style={
          layout === "grid" ? { gridTemplateColumns: `repeat(${gridColumns(tiles)}, minmax(0, 18rem))` } : undefined
        }
        data-testid={layout === "grid" ? "call-grid" : "call-strip"}
      >
        {children}
      </section>
    </div>
  );
}
