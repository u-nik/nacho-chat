import * as z from "@/lib/schema";

const schema = z.object({
  build: z.string().min(1),
  // Keycloak's account pages for email address, password and second factors; the value becomes a link.
  accountConsoleUrl: z.url({ protocol: /^https?$/ }),
  // Whether anybody may register on this installation; without, no page offers it (Keycloak would refuse).
  registration: z.boolean(),
  // The name of the app: the installation's own or the product name (apps/server/internal/web, NACHO_APP_NAME).
  appName: z.string().min(1),
  // Whether the installation offers link previews; without, a Space's settings leave out the switch. A pod of the
  // previous release does not name it.
  linkPreviews: z.boolean().default(true),
  // Whether the installation runs the custom slash commands of the Spaces (outbound integrations); without, the
  // integrations page says so. A pod of the previous release does not name it.
  outboundIntegrations: z.boolean().default(true),
  // Whether the installation runs a media server for calls (3.29); without, no conversation offers one. A pod of the
  // previous release does not name it and has none.
  calls: z.boolean().default(false),
  // How many people fit into one call.
  callParticipants: z.number().int().positive().optional(),
});

export type PublicConfig = z.infer<typeof schema>;

function read(): PublicConfig {
  const element = document.getElementById("public-config");
  if (!element?.textContent) {
    throw new Error("public-config is missing from the document");
  }
  return schema.parse(JSON.parse(element.textContent));
}

// The api role writes the values into index.html on every delivery. The only place that reads them.
export const publicConfig = read();
