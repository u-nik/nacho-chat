// Where the documentation is published: GitHub Pages of the repository (.github/workflows/docs.yml).
export const REPOSITORY = "https://github.com/u-nik/nacho-chat";
export const SITE = "https://u-nik.github.io";
export const BASE = "/nacho-chat";

export const LOCALES = ["en", "de"] as const;
export type Locale = (typeof LOCALES)[number];

// What the site itself says in each language; everything else of its frame comes from Starlight.
export const LANGUAGES: Record<Locale, { label: string; title: string; markdown: string; everything: string }> = {
  en: {
    label: "English",
    title: "Nacho Docs",
    markdown: "View as Markdown",
    everything: "[Everything in English](%): all English pages in one file",
  },
  de: {
    label: "Deutsch",
    title: "Nacho-Doku",
    markdown: "Als Markdown ansehen",
    everything: "[Alles auf Deutsch](%): all German pages in one file",
  },
};

// The address of a page, or of its Markdown source, below the base.
export function pagePath(locale: Locale, slug: string): string {
  return slug === "index" ? `${BASE}/${locale}/` : `${BASE}/${locale}/${slug}/`;
}

export function markdownPath(locale: Locale, slug: string): string {
  return `${BASE}/${locale}/${slug}.md`;
}
