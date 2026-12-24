import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { PRODUCT_NAME } from "../../src/constants/app.ts";

// The manifest and the icons lie in public/, which Vite copies into the build as they are; api serves them from there
// (apps/server/internal/web). scripts/app-manifest.mjs writes them, and `npm run lint` checks that they are current.
const PUBLIC = new URL("../../public/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.webmanifest", PUBLIC), "utf8"));
const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

// Width and height from the header of a PNG.
function pngSize(file) {
  const bytes = readFileSync(file);
  assert.equal(bytes.toString("latin1", 1, 4), "PNG", `${file.pathname} is not a PNG`);
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

// The rows of a PNG as app-manifest.mjs writes it: in one IDAT chunk right after the header.
function rows(file) {
  const bytes = readFileSync(file);
  assert.equal(bytes.toString("latin1", 37, 41), "IDAT", `${file.pathname} was not written by the script`);
  return inflateSync(bytes.subarray(41, 41 + bytes.readUInt32BE(33)));
}

// Its pixels: RGBA, no row filtered.
function pixels(file) {
  const raw = rows(file);
  const size = readFileSync(file).readUInt32BE(16);
  return Array.from({ length: size * size }, (_, index) => {
    const x = index % size;
    const y = Math.floor(index / size);
    const start = y * (size * 4 + 1) + 1 + x * 4;
    return { x, y, size, color: raw.toString("hex", start, start + 4) };
  });
}

function inPublic(path) {
  const [, file] = path.match(/^\/([a-z0-9-]+\.[a-z]+)(?:\?v=[0-9a-f]{8})?$/) ?? [];
  assert.ok(file !== undefined, `${path} is not a file at the root of the app`);
  return new URL(file, PUBLIC);
}

test("the manifest names the app and opens it in a window of its own at the start", () => {
  // api puts the installation's name in place of the product name; the build carries the product name.
  assert.equal(manifest.name, PRODUCT_NAME);
  assert.equal(manifest.short_name, PRODUCT_NAME);
  assert.equal(manifest.id, "/");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/);
});

test("the manifest's icons exist in the build, in 192 and 512 px and once maskable, at the size it names", () => {
  assert.ok(Array.isArray(manifest.icons));
  for (const icon of manifest.icons) {
    const file = inPublic(icon.src);
    assert.ok(existsSync(file), `${icon.src} is missing in public/`);
    assert.equal(icon.type, "image/png");
    assert.equal(pngSize(file), icon.sizes, `${icon.src} is not ${icon.sizes}`);
  }
  const regular = manifest.icons.filter((icon) => icon.purpose === undefined || icon.purpose === "any");
  assert.deepEqual(regular.map((icon) => icon.sizes).sort(), ["192x192", "512x512"]);
  assert.ok(manifest.icons.some((icon) => icon.purpose === "maskable" && icon.sizes === "512x512"));
});

test("another picture gives an icon another address: Chrome fetches it for an installed app only then", () => {
  for (const icon of manifest.icons) {
    const digest = createHash("sha256")
      .update(rows(inPublic(icon.src)))
      .digest("hex");
    assert.equal(icon.src.split("?v=")[1], digest.slice(0, 8), icon.src);
  }
});

test("no icon cuts the logo off: the edge stays clear, and a maskable one shows it within the circle every mask leaves", () => {
  for (const icon of manifest.icons) {
    const all = pixels(inPublic(icon.src));
    const background = all[0].color;
    const shown = all.filter(({ color }) => color !== background);
    assert.ok(shown.length > 0, `${icon.src} is empty`);
    for (const { x, y, size } of shown) {
      const within =
        icon.purpose === "maskable"
          ? Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) <= 0.4 * size
          : Math.min(x, y) > 0 && Math.max(x, y) < size - 1;
      assert.ok(within, `${icon.src} shows the logo at ${x}, ${y}`);
    }
  }
});

test("the badge of a notification is white on transparent: Android takes only its opacity", () => {
  assert.deepEqual([...new Set(pixels(inPublic("/badge.png")).map(({ color }) => color))].sort(), [
    "00000000",
    "ffffffff",
  ]);
});

test("the document links the manifest and the icons, and colors the browser per color scheme", () => {
  const links = Object.fromEntries(
    [...html.matchAll(/<link rel="([a-z-]+)" href="([^"]+)"/g)].map(([, rel, href]) => [rel, href]),
  );
  assert.equal(links.manifest, "/manifest.webmanifest");
  for (const rel of ["icon", "apple-touch-icon"]) {
    assert.ok(existsSync(inPublic(links[rel])), `${links[rel]} is missing in public/`);
  }
  assert.equal(pngSize(inPublic(links["apple-touch-icon"])), "180x180");
  const colors = Object.fromEntries(
    [
      ...html.matchAll(/<meta name="theme-color" media="\(prefers-color-scheme: (light|dark)\)" content="([^"]*)"/g),
    ].map(([, scheme, color]) => [scheme, color]),
  );
  assert.match(colors.light ?? "", /^#[0-9a-f]{6}$/);
  assert.match(colors.dark ?? "", /^#[0-9a-f]{6}$/);
  // The light scheme is also that of the splash screen.
  assert.equal(colors.light, manifest.theme_color);
});
