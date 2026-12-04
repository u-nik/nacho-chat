import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// api ersetzt beide Marker je Auslieferung (apps/server/internal/web); als JSON-String bleibt index.html gültig.
const NONCE_PLACEHOLDER = "__NACHO_CSP_NONCE__";
const CONFIG_PLACEHOLDER = '"__NACHO_PUBLIC_CONFIG__"';

// Nur `task web`: Hostname wie im Cluster, damit das Session-Cookie gilt; API, Anmeldung und WebSocket werden durchgereicht.
const DEV_HOST = "app.nacho.localhost";
const CLUSTER_ORIGIN = process.env.NACHO_DEV_CLUSTER_ORIGIN ?? `https://${DEV_HOST}:8443`;
const CERT_DIR = fileURLToPath(new URL("../../dev/.local/certs/", import.meta.url));

function devPublicConfig(): Plugin {
  return {
    name: "nacho-dev-public-config",
    apply: "serve",
    transformIndexHtml: (html) => html.replace(CONFIG_PLACEHOLDER, JSON.stringify({ build: "dev" })),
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
    // Der Hostname löst im Browser auf 127.0.0.1 auf, in Node nicht überall; deshalb die Adresse direkt.
    target: `https://127.0.0.1:${new URL(CLUSTER_ORIGIN).port}`,
    // Das lokale Zertifikat gilt für den Hostnamen, nicht für die Adresse.
    secure: false,
    ws,
    headers: { host: new URL(CLUSTER_ORIGIN).host, origin: CLUSTER_ORIGIN },
  };
}

export default defineConfig(({ command }) => {
  const https = command === "serve" ? devHttps() : undefined;
  return {
    plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss(), devPublicConfig()],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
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
