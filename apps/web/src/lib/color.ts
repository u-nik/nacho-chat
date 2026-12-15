// OKLCH, sRGB and the contrast of WCAG 2: the contrast test and theme.ts measure with the same functions.

// sRGB as the screen draws it: red, green and blue from 0 to 1, gamma-encoded as in `#rrggbb`.
export type Rgb = readonly [number, number, number];

// OKLCH: lightness from 0 to 1, chroma from 0 (gray), hue in degrees.
export type Oklch = readonly [number, number, number];

const HEX = /^#[0-9a-f]{6}$/i;

// The same change on each of the three channels.
export function eachChannel(color: Rgb, change: (value: number) => number): Rgb {
  return [change(color[0]), change(color[1]), change(color[2])];
}

export function isHexColor(text: string): boolean {
  return HEX.test(text);
}

// `#rrggbb` in upper or lower case; anything else is not a color here.
export function parseHex(text: string): Rgb | null {
  if (!HEX.test(text)) {
    return null;
  }
  const channel = (start: number) => Number.parseInt(text.slice(start, start + 2), 16) / 255;
  return [channel(1), channel(3), channel(5)];
}

export function formatHex(color: Rgb): string {
  const channel = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(color[0])}${channel(color[1])}${channel(color[2])}`;
}

function decode(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function encode(value: number): number {
  return value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
}

// OKLCH → linear sRGB, without limiting the result to what a screen can show.
function linearOf([lightness, chroma, hue]: Oklch): Rgb {
  const angle = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

// OKLCH → sRGB as CSS draws an OKLCH value: a channel outside sRGB is clipped.
export function oklchToRgb(color: Oklch): Rgb {
  return eachChannel(linearOf(color), (value) => encode(Math.min(1, Math.max(0, value))));
}

export function rgbToOklch(color: Rgb): Oklch {
  const [red, green, blue] = eachChannel(color, decode);
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  return [lightness, Math.hypot(a, b), hue < 0 ? hue + 360 : hue];
}

const GAMUT_TOLERANCE = 1e-6;

export function inGamut(color: Oklch): boolean {
  return linearOf(color).every((value) => value >= -GAMUT_TOLERANCE && value <= 1 + GAMUT_TOLERANCE);
}

// Brings a color into sRGB by taking away chroma: lightness and hue stay, which clipping would shift.
export function fitToGamut(color: Oklch): Oklch {
  const lightness = Math.min(1, Math.max(0, color[0]));
  if (inGamut([lightness, color[1], color[2]])) {
    return [lightness, color[1], color[2]];
  }
  let low = 0;
  let high = color[1];
  for (let round = 0; round < 24; round++) {
    const middle = (low + high) / 2;
    if (inGamut([lightness, middle, color[2]])) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return [lightness, low, color[2]];
}

// Below this chroma a color counts as gray: its hue is powerless and takes no part in a mix (CSS Color 4).
const GRAY_CHROMA = 1e-3;

// As CSS mixes two opaque colors in OKLCH: the hue the shorter way round, a gray taking the other's hue.
export function mixOklch(first: Oklch, second: Oklch, share: number): Oklch {
  const rest = 1 - share;
  const firstGray = first[1] < GRAY_CHROMA;
  const secondGray = second[1] < GRAY_CHROMA;
  let hue = firstGray ? second[2] : first[2];
  if (!firstGray && !secondGray) {
    const turn = ((((second[2] - first[2]) % 360) + 540) % 360) - 180;
    hue = (((first[2] + turn * rest) % 360) + 360) % 360;
  }
  return [first[0] * share + second[0] * rest, first[1] * share + second[1] * rest, hue];
}

// A translucent color over an opaque one, as the browser composites them: channel by channel, gamma-encoded.
export function over(top: Rgb, alpha: number, under: Rgb): Rgb {
  const blend = (channel: 0 | 1 | 2) => top[channel] * alpha + under[channel] * (1 - alpha);
  return [blend(0), blend(1), blend(2)];
}

// Relative luminance (WCAG 2): 0 for black, 1 for white.
export function luminance(color: Rgb): number {
  const [red, green, blue] = eachChannel(color, decode);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// Contrast ratio (WCAG 2), from 1:1 for equal colors to 21:1 for black on white; the order does not matter.
export function contrast(first: Rgb, second: Rgb): number {
  const [one, other] = [luminance(first), luminance(second)];
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);
}
