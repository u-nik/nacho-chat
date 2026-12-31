import type { APIRoute } from "astro";
import { pageIndex } from "../lib/pages.ts";
import { BASE, LANGUAGES, LOCALES, REPOSITORY, SITE } from "../lib/site.ts";

// The entry point for agents (https://llmstxt.org): what Nacho is and every page as Markdown.
export const GET: APIRoute = async () =>
  new Response(
    `# Nacho

> Nacho is a self-hosted team chat: Spaces with channels, threads, direct messages, files, search, calls, bots and
> workflows. This is the documentation for the people who use it and for those who run it, in English and German.

Each page answers one topic and stands on its own. Words in bold are labels of the user interface, exactly as the
interface shows them in that language. Every installation has its own address; the pages write https://chat.example.com
for it.

${LOCALES.map((locale) => `- ${LANGUAGES[locale].everything.replace("%", `${SITE}${BASE}/${locale}/llms-full.txt`)}`).join("\n")}
- [Values of the Helm chart](${REPOSITORY}/blob/main/.infra/values.yaml): every setting of an installation on Kubernetes
- [API description](${REPOSITORY}/blob/main/apps/server/openapi/openapi.yaml): OpenAPI of the REST API

${(await Promise.all(LOCALES.map(async (locale) => `## ${LANGUAGES[locale].label}\n\n${await pageIndex(locale)}`))).join("\n\n")}
`,
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
