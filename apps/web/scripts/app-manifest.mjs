// Generates what makes the client installable (docs/specification.md 3.16, 5.12): the web app manifest and the icons
// of the app, drawn from the logo (public/favicon.svg), with the colors of the design tokens (src/globals.css); and it
// writes the same colors into the `theme-color` elements of index.html. `node scripts/app-manifest.mjs` writes
// everything, `--check` (part of `npm run lint`) fails if a file no longer matches what the script would write.
//
// The logo is drawn here, without a library: it is pixel art, filled paths whose edges run along whole units of the view
// box, and the script reads exactly the part of SVG that it needs. Anything else in the file stops it, instead of drawing
// something wrong.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { PRODUCT_NAME } from "../src/constants/app.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const LOGO = "public/favicon.svg";
const TOKENS = "src/globals.css";
const DOCUMENT = "index.html";
const MANIFEST = "public/manifest.webmanifest";

// `scale`: how many pixels of the icon one unit of the logo takes along each edge, a whole number so that the edges stay
// sharp. A maskable icon keeps everything within the circle in its middle that every mask leaves (80% of the edge); iOS
// rounds the corners of its icon itself. The badge is the mark that Android shows in its status bar, which takes only the
// opacity: what has one of the colors in `mark`, the chip's edge and the cheese, is white, everything else is open.
const ICONS = [
  { file: "public/icon-192.png", size: 192, scale: 10, opaque: false },
  { file: "public/icon-512.png", size: 512, scale: 27, opaque: false },
  { file: "public/icon-maskable-512.png", size: 512, scale: 16, opaque: true, purpose: "maskable" },
  { file: "public/apple-touch-icon.png", size: 180, scale: 7, opaque: true, manifest: false },
  {
    file: "public/badge.png",
    size: 96,
    scale: 5,
    opaque: false,
    mark: ["#6b2f0a", "#ffd400", "#fff3a6"],
    manifest: false,
  },
];

function fail(message) {
  throw new Error(`${message} (scripts/app-manifest.mjs)`);
}

function read(file) {
  return readFileSync(join(root, file), "utf8");
}

// --- Colors of the design tokens -------------------------------------------------------------------------------------

// OKLCH → sRGB as a hex value, as CSS converts it; values outside sRGB are clipped.
function hexOf([lightness, chroma, hue]) {
  const angle = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${linear
    .map((value) => {
      const clipped = Math.min(1, Math.max(0, value));
      const encoded = clipped <= 0.0031308 ? 12.92 * clipped : 1.055 * clipped ** (1 / 2.4) - 0.055;
      return Math.round(encoded * 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

// A token with a value for the light and one for the dark scheme, both in OKLCH.
function token(css, name) {
  const pattern = new RegExp(
    `^\\s*--${name}: light-dark\\(oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\), oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)\\);$`,
    "m",
  );
  const match = css.match(pattern);
  if (match === null) {
    fail(`--${name} in ${TOKENS} is not of the form light-dark(oklch(…), oklch(…))`);
  }
  const values = match.slice(1).map(Number);
  return { light: hexOf(values.slice(0, 3)), dark: hexOf(values.slice(3)) };
}

function hexBytes(hex) {
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
}

// --- The logo --------------------------------------------------------------------------------------------------------

function attributes(source) {
  return Object.fromEntries([...source.matchAll(/([A-Za-z:-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
}

function only(element, given, allowed) {
  for (const name of Object.keys(given)) {
    if (!allowed.includes(name)) {
      fail(`${LOGO}: <${element}> with the attribute ${name}, which the script does not draw`);
    }
  }
}

function whole(value, what) {
  if (!/^-?\d+$/.test(value ?? "")) {
    fail(`${LOGO}: ${what} is not a whole number`);
  }
  return Number(value);
}

// The outlines of a path of horizontal and vertical lines: M, H, V and Z, absolute and relative. Every outline is closed.
function outlines(d) {
  const tokens = d.match(/[MHVZ]|-?\d+/gi) ?? [];
  if (tokens.join("").length !== d.replace(/[\s,]/g, "").length) {
    fail(`${LOGO}: the path "${d}" holds more than horizontal and vertical lines between whole numbers`);
  }
  const shapes = [];
  let points = [];
  let x = 0;
  let y = 0;
  let index = 0;
  const next = () => whole(tokens[index++], `a coordinate in "${d}"`);
  while (index < tokens.length) {
    const command = tokens[index++];
    const relative = command === command.toLowerCase();
    if (command.toUpperCase() !== "M" && points.length === 0) {
      fail(`${LOGO}: an outline in "${d}" does not start with a moveto`);
    }
    switch (command.toUpperCase()) {
      case "M":
        if (points.length > 0) {
          fail(`${LOGO}: an outline in "${d}" is not closed`);
        }
        x = next() + (relative ? x : 0);
        y = next() + (relative ? y : 0);
        points = [[x, y]];
        break;
      case "H":
        x = next() + (relative ? x : 0);
        points.push([x, y]);
        break;
      case "V":
        y = next() + (relative ? y : 0);
        points.push([x, y]);
        break;
      case "Z":
        // The closing line is one of the edges as well.
        if (points.length < 4 || (x !== points[0][0] && y !== points[0][1])) {
          fail(`${LOGO}: an outline in "${d}" does not close along a horizontal or vertical line`);
        }
        shapes.push(points);
        [x, y] = points[0];
        points = [];
        break;
      default:
        fail(`${LOGO}: the path "${d}" has a coordinate without a command`);
    }
  }
  if (points.length > 0 || shapes.length === 0) {
    fail(`${LOGO}: an outline in "${d}" is not closed`);
  }
  return shapes;
}

// The logo as rows of cells, one for each unit of the view box: the color of the last path that covers it, or null.
function logo(svg) {
  const root = svg.match(/^\s*<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/);
  if (root === null) {
    fail(`${LOGO} is not a single <svg> element`);
  }
  const box = (attributes(root[1]).viewBox ?? "").split(/[\s,]+/).map((value) => whole(value, "the viewBox"));
  if (box.length !== 4 || box[2] <= 0 || box[2] !== box[3]) {
    fail(`${LOGO}: the viewBox is not a square`);
  }
  const [left, top, side] = box;
  const cells = Array.from({ length: side }, () => Array(side).fill(null));
  const body = root[2].replace(/<title>[^<]*<\/title>/, "");
  for (const [element, name, source] of body.matchAll(/<([a-z]+)\b([^>]*?)\/>|<[^>]*>/g)) {
    if (name !== "path") {
      fail(`${LOGO}: ${element} is not drawn by the script`);
    }
    const given = attributes(source);
    only(name, given, ["d", "fill"]);
    if (!/^#[0-9a-f]{6}$/.test(given.fill ?? "")) {
      fail(`${LOGO}: the color ${given.fill} is not a hex value of six lowercase digits`);
    }
    const polygons = outlines(given.d ?? "");
    for (const [row, line] of cells.entries()) {
      for (const column of line.keys()) {
        if (inside(polygons, left + column + 0.5, top + row + 0.5)) {
          line[column] = given.fill;
        }
      }
    }
  }
  if (cells.flat().every((color) => color === null)) {
    fail(`${LOGO} draws nothing`);
  }
  return cells;
}

// Nonzero winding, as SVG fills by default.
function inside(polygons, x, y) {
  let winding = 0;
  for (const points of polygons) {
    for (let i = 0; i < points.length; i += 1) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[(i + 1) % points.length];
      const side = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1);
      if (y1 <= y && y2 > y && side > 0) {
        winding += 1;
      } else if (y1 > y && y2 <= y && side < 0) {
        winding -= 1;
      }
    }
  }
  return winding !== 0;
}

// The logo reduced to the given colors, in white.
function marked(cells, colors) {
  for (const color of colors) {
    if (!cells.flat().includes(color)) {
      fail(`${LOGO}: nothing has the color ${color}, which the badge shows`);
    }
  }
  return cells.map((line) => line.map((color) => (colors.includes(color) ? "#ffffff" : null)));
}

// The icon's pixels as PNG scanlines: per row the filter byte 0, then RGBA. The logo is in the middle; where it is larger
// than the icon, its margin is cut off.
function draw(cells, { size, scale, opaque }, background) {
  const margin = (size - cells.length * scale) / 2;
  if (!Number.isInteger(margin)) {
    fail(`an icon of ${size} pixels has no middle for a logo at ${scale} pixels a unit`);
  }
  const base = opaque ? [...hexBytes(background), 255] : [0, 0, 0, 0];
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let row = 0; row < size; row += 1) {
    const offset = row * (size * 4 + 1);
    raw[offset] = 0;
    const line = cells[Math.floor((row - margin) / scale)];
    for (let column = 0; column < size; column += 1) {
      const color = line?.[Math.floor((column - margin) / scale)] ?? null;
      raw.set(color === null ? base : [...hexBytes(color), 255], offset + 1 + column * 4);
    }
  }
  return raw;
}

// --- PNG -------------------------------------------------------------------------------------------------------------

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

function header(size) {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(size, 0);
  data.writeUInt32BE(size, 4);
  // 8 bits per channel, RGBA, deflate, filter method 0, no interlacing.
  data.set([8, 6, 0, 0, 0], 8);
  return data;
}

function encode(size, raw) {
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header(size)),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Whether a PNG holds exactly these pixels. The pixels count, not the bytes: another version of zlib may compress
// differently.
function holds(png, size, raw) {
  if (png.length < SIGNATURE.length || !png.subarray(0, SIGNATURE.length).equals(SIGNATURE)) {
    return false;
  }
  let position = SIGNATURE.length;
  let head = null;
  const data = [];
  while (position + 8 <= png.length) {
    const length = png.readUInt32BE(position);
    const type = png.toString("ascii", position + 4, position + 8);
    const content = png.subarray(position + 8, position + 8 + length);
    if (type === "IHDR") {
      head = content;
    } else if (type === "IDAT") {
      data.push(content);
    }
    position += 12 + length;
  }
  if (head === null || !head.equals(header(size))) {
    return false;
  }
  try {
    return inflateSync(Buffer.concat(data)).equals(raw);
  } catch {
    return false;
  }
}

// --- What is written -------------------------------------------------------------------------------------------------

// Chrome fetches the icon of an installed app again only when its address in the manifest is another one, so the address
// carries a digest of the pixels.
function address({ file, raw }) {
  return `/${file.replace(/^public\//, "")}?v=${createHash("sha256").update(raw).digest("hex").slice(0, 8)}`;
}

function manifest(colors, icons) {
  return `${JSON.stringify(
    {
      id: "/",
      name: PRODUCT_NAME,
      short_name: PRODUCT_NAME,
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: colors.light,
      theme_color: colors.light,
      icons: icons
        .filter((icon) => icon.manifest !== false)
        .map((icon) => ({
          src: address(icon),
          sizes: `${icon.size}x${icon.size}`,
          type: "image/png",
          ...(icon.purpose === undefined ? {} : { purpose: icon.purpose }),
        })),
    },
    null,
    2,
  )}\n`;
}

// The browser colors its frame per color scheme: the light and the dark background of the app.
function document(html, colors) {
  let replaced = html;
  for (const scheme of ["light", "dark"]) {
    const element = new RegExp(
      `(<meta name="theme-color" media="\\(prefers-color-scheme: ${scheme}\\)" content=")[^"]*(" />)`,
    );
    if (!element.test(replaced)) {
      fail(`${DOCUMENT} lacks <meta name="theme-color" media="(prefers-color-scheme: ${scheme})" content="…" />`);
    }
    replaced = replaced.replace(element, `$1${colors[scheme]}$2`);
  }
  return replaced;
}

function main() {
  const check = process.argv.includes("--check");
  const colors = token(read(TOKENS), "background");
  const cells = logo(read(LOGO));
  const icons = ICONS.map((icon) => ({
    ...icon,
    raw: draw(icon.mark === undefined ? cells : marked(cells, icon.mark), icon, colors.light),
  }));
  const stale = [];
  const texts = [
    [MANIFEST, manifest(colors, icons)],
    [DOCUMENT, document(read(DOCUMENT), colors)],
  ];
  for (const [file, text] of texts) {
    let current = null;
    try {
      current = read(file);
    } catch {
      // Missing counts as out of date.
    }
    if (current !== text) {
      stale.push(file);
      if (!check) {
        writeFileSync(join(root, file), text);
      }
    }
  }
  for (const { file, size, raw } of icons) {
    let current = Buffer.alloc(0);
    try {
      current = readFileSync(join(root, file));
    } catch {
      // Missing counts as out of date.
    }
    if (!holds(current, size, raw)) {
      stale.push(file);
      if (!check) {
        writeFileSync(join(root, file), encode(size, raw));
      }
    }
  }
  if (check && stale.length > 0) {
    process.stderr.write(`Out of date: ${stale.join(", ")}. Run \`npm run app:generate\`.\n`);
    process.exitCode = 1;
  } else if (!check) {
    process.stdout.write(stale.length > 0 ? `Written: ${stale.join(", ")}\n` : "Everything is up to date.\n");
  }
}

main();
