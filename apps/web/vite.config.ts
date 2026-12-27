import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { MESSAGES, writeMessages } from "./scripts/messages.ts";
import { PRODUCT_NAME } from "./src/constants/app";

// api replaces both markers on every delivery (apps/server/internal/web); as a JSON string, index.html stays valid.
const NONCE_PLACEHOLDER = "__NACHO_CSP_NONCE__";
const CONFIG_PLACEHOLDER = '"__NACHO_PUBLIC_CONFIG__"';

// Only `task web`: hostname as in the cluster so that the session cookie applies; API, sign-in and WebSocket are
// passed through.
const DEV_HOST = "app.nacho.localhost";
const CLUSTER_ORIGIN = process.env.NACHO_DEV_CLUSTER_ORIGIN ?? `https://${DEV_HOST}:8443`;
const CERT_DIR = fileURLToPath(new URL("../../dev/.local/certs/", import.meta.url));

function devPublicConfig(): Plugin {
  return {
    name: "nacho-dev-public-config",
    apply: "serve",
    transformIndexHtml: (html) =>
      html.replace(
        CONFIG_PLACEHOLDER,
        // As api answers for the local cluster, which signs people in itself with the captcha and open registration
        // (dev/values.local.yaml); otherwise api provides the values.
        JSON.stringify({
          build: "dev",
          captcha: true,
          passwordSignIn: true,
          providers: [
            { id: "keycloak", name: "Keycloak" },
            { id: "keycloak-untrusted", name: "Keycloak (untrusted)" },
          ],
          registration: true,
          appName: PRODUCT_NAME,
        }),
      ),
  };
}

// The texts as modules (scripts/messages.ts); a build writes them before it, for the types. Vite then notices that the
// module has changed; a mistake in a text shows in the overlay.
function messages(): Plugin {
  return {
    name: "nacho-messages",
    apply: "serve",
    configureServer: writeMessages,
    // Also for a language that is new or gone.
    hotUpdate: ({ file }) => {
      if (file.endsWith(".json") && `${dirname(file)}/` === MESSAGES) {
        writeMessages();
      }
    },
  };
}

// sonner inserts its CSS as <style> without a nonce, which api's CSP rejects; the build removes the call, and the CSS
// comes as a file (ui/sonner.tsx).
const SONNER_MODULE = /node_modules\/sonner\/dist\/index\.mjs$/;
const SONNER_INLINE_CSS = /\n__insertCSS\("(?:[^"\\]|\\.)*"\);?/;

function sonnerWithoutInlineCss(): Plugin {
  return {
    name: "nacho-sonner-without-inline-css",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      if (!SONNER_MODULE.test(id.split("?")[0] ?? id)) {
        return null;
      }
      if (!SONNER_INLINE_CSS.test(code)) {
        this.error("sonner: the call to __insertCSS was not found; adjust the plugin in vite.config.ts.");
      }
      return { code: code.replace(SONNER_INLINE_CSS, "\n"), map: null };
    },
  };
}

function devHttps() {
  const cert = `${CERT_DIR}tls.crt`;
  const key = `${CERT_DIR}tls.key`;
  if (!existsSync(cert) || !existsSync(key)) {
    return undefined;
  }
  return { cert: readFileSync(cert), key: readFileSync(key) };
}

function clusterProxy(ws = false) {
  return {
    // The hostname resolves to 127.0.0.1 in the browser, but not everywhere in Node; hence the address directly.
    target: `https://127.0.0.1:${new URL(CLUSTER_ORIGIN).port}`,
    // The local certificate is valid for the hostname, not for the address.
    secure: false,
    ws,
    headers: { host: new URL(CLUSTER_ORIGIN).host, origin: CLUSTER_ORIGIN },
  };
}

export default defineConfig(({ command }) => {
  const https = command === "serve" ? devHttps() : undefined;
  return {
    plugins: [
      tanstackRouter({ target: "react", autoCodeSplitting: true }),
      react(),
      tailwindcss(),
      devPublicConfig(),
      messages(),
      sonnerWithoutInlineCss(),
    ],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        // micromark resolves named character references (`&amp;`) in the browser through `document`, which does not
        // exist in the worker for long texts (src/lib/markdown-worker.ts): the worker would fail while loading. The
        // version with its own table runs everywhere, on the page as well as in the worker.
        "decode-named-character-reference": fileURLToPath(
          new URL("./node_modules/decode-named-character-reference/index.js", import.meta.url),
        ),
      },
    },
    html: { cspNonce: NONCE_PLACEHOLDER },
    build: {
      outDir: "dist",
      target: "es2023",
    },
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      allowedHosts: [DEV_HOST],
      ...(https ? { https } : {}),
      proxy: {
        "/api": clusterProxy(),
        "/auth": clusterProxy(),
        "/ws": clusterProxy(true),
      },
    },
  };
});
