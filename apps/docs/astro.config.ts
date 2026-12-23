import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig, passthroughImageService } from "astro/config";
import { pageLinks } from "./src/lib/page-links.ts";
import { BASE, LANGUAGES, LOCALES, REPOSITORY, SITE } from "./src/lib/site.ts";
import { sidebar } from "./src/structure.ts";

export default defineConfig({
  site: SITE,
  base: BASE,
  trailingSlash: "always",
  // The screenshots are WebP already (tests/e2e/docs); no image library is needed to build.
  image: { service: passthroughImageService() },
  markdown: { processor: satteri({ mdastPlugins: [pageLinks({ base: BASE })] }) },
  integrations: [
    starlight({
      title: Object.fromEntries(LOCALES.map((locale) => [locale, LANGUAGES[locale].title])),
      logo: { src: "./src/assets/logo.svg", alt: "" },
      favicon: "/favicon.svg",
      defaultLocale: "en",
      locales: Object.fromEntries(LOCALES.map((locale) => [locale, { label: LANGUAGES[locale].label, lang: locale }])),
      social: [{ icon: "github", label: "GitHub", href: REPOSITORY }],
      editLink: { baseUrl: `${REPOSITORY}/edit/main/apps/docs/` },
      sidebar: sidebar(),
      customCss: ["./src/styles/theme.css"],
      components: {
        Head: "./src/components/Head.astro",
        PageTitle: "./src/components/PageTitle.astro",
      },
      // The colors of code blocks follow the page instead of bringing a theme's own background, and shell examples look
      // like the others, without the frame of a terminal window.
      expressiveCode: {
        defaultProps: { frame: "none" },
        themes: ["github-dark-default", "github-light-default"],
        styleOverrides: { borderRadius: "0.25rem", codeBackground: "var(--sl-color-bg-inline-code)" },
      },
    }),
  ],
});
