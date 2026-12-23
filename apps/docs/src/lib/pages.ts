import { type CollectionEntry, getCollection } from "astro:content";
import { PAGES, SECTIONS } from "../structure.ts";
import { BASE, LOCALES, type Locale, markdownPath, pagePath, SITE } from "./site.ts";

export { markdownPath };

export interface Page {
  locale: Locale;
  slug: string;
  entry: CollectionEntry<"docs">;
}

function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

// "de/messages/write" is the page "messages/write" in German; "de" alone the German start page. Anything else, such as
// the page for a missing address, is no page of the documentation.
export function entryPage(id: string): { locale: Locale; slug: string } | null {
  const [locale = "", ...rest] = id.split("/");
  return isLocale(locale) ? { locale, slug: rest.join("/") || "index" } : null;
}

// The pages of a language in the order of the sidebar.
export async function pagesOf(locale: Locale): Promise<Page[]> {
  const entries = await getCollection("docs");
  return PAGES.map((slug) => {
    const id = slug === "index" ? locale : `${locale}/${slug}`;
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry) {
      throw new Error(`The page ${id} is in src/structure.ts, but has no file.`);
    }
    return { locale, slug, entry };
  });
}

const SCREENSHOTS = import.meta.glob<ImageMetadata>("../assets/screenshots/**/*.webp", {
  eager: true,
  import: "default",
});

// A page as Markdown for reading on its own: the title and the description in front, links to pages as links to their
// Markdown, pictures by their published address.
export function pageMarkdown({ locale, slug, entry }: Page): string {
  const folder = slug.includes("/") ? `${locale}/${slug.slice(0, slug.lastIndexOf("/"))}/` : `${locale}/`;
  const body = (entry.body ?? "")
    .replace(/\]\((\.{1,2}\/[^)#]+)\.md(#[^)]*)?\)/g, (_, path: string, hash: string | undefined) => {
      const target = new URL(path, `https://docs/${folder}`).pathname;
      return `](${SITE}${BASE}${target}.md${hash ?? ""})`;
    })
    .replace(/\]\((?:\.\.\/)+(assets\/screenshots\/[^)]+)\)/g, (_, path: string) => {
      const image = SCREENSHOTS[`../${path}`];
      if (!image) {
        throw new Error(`${locale}/${slug} shows ${path}, which does not exist.`);
      }
      return `](${SITE}${image.src})`;
    });
  return `# ${entry.data.title}\n\n${entry.data.description ?? ""}\n\nSource: ${SITE}${pagePath(locale, slug)}\n\n${body.trim()}\n`;
}

// The list of all pages by section, each with its address as Markdown and its description.
export async function pageIndex(locale: Locale): Promise<string> {
  const pages = await pagesOf(locale);
  const line = (slug: string) => {
    const page = pages.find((candidate) => candidate.slug === slug);
    return `- [${page?.entry.data.title}](${SITE}${markdownPath(locale, slug)}): ${page?.entry.data.description}`;
  };
  const sections = SECTIONS.map(({ label, pages: slugs }) => `### ${label[locale]}\n\n${slugs.map(line).join("\n")}`);
  return [line("index"), ...sections].join("\n\n");
}
