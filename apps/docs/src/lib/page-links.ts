import { existsSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { SatteriResolvedOptions } from "@astrojs/markdown-satteri";

type MdastPlugin = SatteriResolvedOptions["mdastPlugins"][number];

const PAGES = fileURLToPath(new URL("../content/docs/", import.meta.url));

// Pages link to each other as files ("../channels/manage.md#archive"): that works on GitHub, in an editor and for an
// agent reading the sources. Here such a link becomes the address of the page; one without a target fails the build.
export function pageLinks({ base }: { base: string }): MdastPlugin {
  return ({ fileURL }) => ({
    name: "nacho-page-links",
    link(node) {
      const match = /^(\.{1,2}\/[^#?]+\.md)(#.*)?$/.exec(node.url);
      if (!match?.[1] || !fileURL) {
        return;
      }
      const source = fileURLToPath(fileURL);
      const target = resolve(dirname(source), match[1]);
      if (!target.startsWith(PAGES) || !existsSync(target)) {
        throw new Error(`${relative(PAGES, source)} links to ${node.url}, which is no page.`);
      }
      const path = relative(PAGES, target)
        .split(sep)
        .join("/")
        .replace(/(^|\/)index\.md$/, "$1")
        .replace(/\.md$/, "/");
      return { ...node, url: `${base}/${path}${match[2] ?? ""}` };
    },
  });
}
