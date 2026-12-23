import type { APIRoute } from "astro";
import { pageIndex } from "../lib/pages.ts";
import { BASE, REPOSITORY, SITE } from "../lib/site.ts";

// The entry point for agents (https://llmstxt.org): what Nacho is and every page as Markdown.
export const GET: APIRoute = async () =>
  new Response(
    `# Nacho

> Nacho is a self-hosted team chat: Spaces with channels, threads, direct messages, files, search, calls, bots and
> workflows. This is the documentation for the people who use it, in English and German.

Each page answers one topic and stands on its own. Words in bold are labels of the user interface, exactly as the
interface shows them in that language. Every installation has its own address; the pages write https://chat.example.com
for it.

- [Everything in English](${SITE}${BASE}/en/llms-full.txt): all English pages in one file
- [Alles auf Deutsch](${SITE}${BASE}/de/llms-full.txt): all German pages in one file
- [Running an installation](${REPOSITORY}/blob/main/docs/operations.md): installation, configuration and operation
- [API description](${REPOSITORY}/blob/main/apps/server/openapi/openapi.yaml): OpenAPI of the REST API

## English

${await pageIndex("en")}

## Deutsch

${await pageIndex("de")}
`,
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
