import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The type roles from globals.css. Otherwise tailwind-merge would take `text-label` for a color and drop it in favor of
// `text-muted`.
export const TEXT_ROLES = ["display", "title", "heading", "body", "label", "caption", "code", "entry"] as const;

const merge = extendTailwindMerge({
  extend: { classGroups: { "font-size": [{ text: [...TEXT_ROLES] }] } },
});

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
