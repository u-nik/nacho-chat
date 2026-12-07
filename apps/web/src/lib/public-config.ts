import * as z from "@/lib/schema";

const schema = z.object({
  build: z.string().min(1),
  // Kontoseiten von Keycloak für E-Mail-Adresse, Passwort und zweite Faktoren; der Wert wird zu einem Link.
  accountConsoleUrl: z.url({ protocol: /^https?$/ }),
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
