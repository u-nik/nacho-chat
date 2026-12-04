import * as z from "zod";

const schema = z.object({
  build: z.string().min(1),
});

export type PublicConfig = z.infer<typeof schema>;

function read(): PublicConfig {
  const element = document.getElementById("public-config");
  if (!element?.textContent) {
    throw new Error("public-config fehlt im Dokument");
  }
  return schema.parse(JSON.parse(element.textContent));
}

// Die Rolle api schreibt die Werte bei jeder Auslieferung in index.html. Einzige Lesestelle.
export const publicConfig = read();
