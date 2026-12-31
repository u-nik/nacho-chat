import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The type roles from globals.css. Otherwise tailwind-merge would take `text-label` for a color and drop it in favor of
// `text-muted`.
export const TEXT_ROLES = [
  "display",
  "title",
  "heading",
  "headline",
  "body",
  "label",
  "caption",
  "code",
  "entry",
  "emoji",
] as const;

// The sizes from globals.css beyond Tailwind's scale. Otherwise tailwind-merge would not take `min-h-touch` for a height
// and would keep it next to a later `min-h-12`: the order of the CSS would decide, not the order of the classes.
export const SPACINGS = ["touch"] as const;

const merge = extendTailwindMerge({
  extend: {
    theme: { spacing: [...SPACINGS] },
    classGroups: { "font-size": [{ text: [...TEXT_ROLES] }] },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
