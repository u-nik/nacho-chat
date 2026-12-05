import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Die Schriftrollen aus globals.css. tailwind-merge hielte `text-label` sonst für eine Farbe und striche es vor `text-muted`.
export const TEXT_ROLES = ["display", "title", "heading", "body", "label", "caption", "code"] as const;

const merge = extendTailwindMerge({
  extend: { classGroups: { "font-size": [{ text: [...TEXT_ROLES] }] } },
});

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
