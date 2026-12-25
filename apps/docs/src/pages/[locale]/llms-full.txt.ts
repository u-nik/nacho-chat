import type { APIRoute, GetStaticPaths } from "astro";
import { pageMarkdown, pagesOf } from "../../lib/pages.ts";
import { LOCALES, type Locale } from "../../lib/site.ts";

// The whole documentation of a language in one file, for an agent that wants to read everything at once.
export const getStaticPaths = (() =>
  LOCALES.map((locale) => ({ params: { locale }, props: { locale } }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ locale: Locale }> = async ({ props }) =>
  new Response((await pagesOf(props.locale)).map(pageMarkdown).join("\n---\n\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
