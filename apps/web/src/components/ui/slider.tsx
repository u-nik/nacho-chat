import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

interface SliderProps extends Omit<ComponentProps<"input">, "type" | "min" | "max" | "value"> {
  min: number;
  max: number;
  value: number;
}

// The browser's own control under a line of the theme: what it draws itself takes a very dark line to go with the
// accent. The thumb (size-3) stays within the line, so the part before it begins and ends half a thumb further in.
const THUMB = "0.75rem";

// A value on a line. On a touch screen it is as tall as a finger needs it.
export function Slider({ className, min, max, value, ...props }: SliderProps) {
  const share = max > min ? Math.min(Math.max((value - min) / (max - min), 0), 1) : 0;
  return (
    <span
      className={cn(
        "relative flex h-4 w-full min-w-0 items-center has-disabled:opacity-50 pointer-coarse:min-h-touch",
        className,
      )}
    >
      <span aria-hidden="true" className="absolute inset-x-0 h-1 rounded-full bg-control" />
      <span
        aria-hidden="true"
        className="absolute left-0 h-1 rounded-full bg-foreground"
        style={{ width: `calc((100% - ${THUMB}) * ${share} + ${THUMB} / 2)` }}
      />
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        className="relative h-full w-full min-w-0 cursor-pointer appearance-none rounded-control bg-transparent disabled:cursor-default [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-foreground [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-foreground"
        {...props}
      />
    </span>
  );
}
