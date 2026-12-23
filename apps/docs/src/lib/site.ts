// Where the documentation is published: GitHub Pages of the repository (.github/workflows/docs.yml).
export const REPOSITORY = "https://github.com/u-nik/nacho-chat";
export const SITE = "https://u-nik.github.io";
export const BASE = "/nacho-chat";

export const LOCALES = ["en", "de"] as const;
export type Locale = (typeof LOCALES)[number];

// The address of a page, or of its Markdown source, below the base.
export function pagePath(locale: Locale, slug: string): string {
  return slug === "index" ? `${BASE}/${locale}/` : `${BASE}/${locale}/${slug}/`;
}

export function markdownPath(locale: Locale, slug: string): string {
  return `${BASE}/${locale}/${slug}.md`;
}
