import type { APIRoute, GetStaticPaths } from "astro";
import { type Page, pageMarkdown, pagesOf } from "../../lib/pages.ts";
import { LOCALES } from "../../lib/site.ts";

// Every page also as plain Markdown, at its address with ".md".
export const getStaticPaths = (async () => {
  const pages = await Promise.all(LOCALES.map(pagesOf));
  return pages.flat().map((page) => ({ params: { locale: page.locale, slug: page.slug }, props: { page } }));
}) satisfies GetStaticPaths;

export const GET: APIRoute<{ page: Page }> = ({ props }) =>
  new Response(pageMarkdown(props.page), { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
