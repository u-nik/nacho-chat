import * as z from "@/lib/schema";

const schema = z.object({
  build: z.string().min(1),
  // Keycloak's account pages for email address, password and second factors; the value becomes a link. Missing where
  // the installation signs people in itself.
  accountConsoleUrl: z.url({ protocol: /^https?$/ }).optional(),
  // Whether the installation signs people in itself, on the pages of this client (docs/specification.md 5.3). A pod of
  // the previous release does not name it: it signs in at Keycloak.
  builtInSignIn: z.boolean().default(false),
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
  // Whether the built-in registration asks for the captcha (docs/specification.md 5.3).
  captcha: z.boolean().default(false),
  // Whether people sign in with a password of Nacho's own; without, only the providers sign in. A pod of the previous
  // release does not name it.
  passwordSignIn: z.boolean().default(true),
  // The identity providers of the built-in sign-in, in their order: the buttons of the sign-in page.
  providers: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
        name: z
          .string()
          .min(1)
          .refine((name) => [...name].length <= 64),
      }),
    )
    .default([]),
  // Whether the installation runs a media server for calls (3.29); without, no conversation offers one. A pod of the
  // previous release does not name it and has none.
  calls: z.boolean().default(false),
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
