import assert from "node:assert/strict";
import test from "node:test";
import {
  contrast,
  fitToGamut,
  formatHex,
  inGamut,
  isHexColor,
  luminance,
  oklchToRgb,
  parseHex,
  rgbToOklch,
} from "../../src/lib/color.ts";

test("a color is #rrggbb in upper or lower case, nothing else", () => {
  assert.deepEqual(parseHex("#ff0000"), [1, 0, 0]);
  assert.deepEqual(parseHex("#00FF00"), [0, 1, 0]);
  for (const text of ["ff0000", "#f00", "#ff00000", "#ff000g", " #ff0000", "#ff0000 ", ""]) {
    assert.equal(parseHex(text), null, text);
    assert.equal(isHexColor(text), false, text);
  }
  assert.equal(isHexColor("#1A0f2D"), true);
});

test("writing a color gives lower case and rounds each channel to its step", () => {
  assert.equal(formatHex([1, 0.5, 0]), "#ff8000");
  assert.equal(formatHex(parseHex("#1A0F2D")), "#1a0f2d");
  // Whatever lies outside is clipped.
  assert.equal(formatHex([1.2, -0.1, 0.5]), "#ff0080");
});

test("OKLCH and sRGB convert into each other without loss", () => {
  for (const hex of ["#000000", "#ffffff", "#1a0f2d", "#6b16ed", "#3f9e5f", "#d9822b", "#777777"]) {
    assert.equal(formatHex(oklchToRgb(rgbToOklch(parseHex(hex)))), hex);
  }
  const [lightness, chroma] = rgbToOklch(parseHex("#ffffff"));
  assert.ok(Math.abs(lightness - 1) < 1e-6);
  assert.ok(chroma < 1e-6);
});

test("a color outside sRGB loses chroma, not lightness or hue", () => {
  const vivid = [0.9, 0.3, 140];
  assert.equal(inGamut(vivid), false);
  const fitted = fitToGamut(vivid);
  assert.equal(inGamut(fitted), true);
  assert.equal(fitted[0], 0.9);
  assert.equal(fitted[2], 140);
  assert.ok(fitted[1] < 0.3 && fitted[1] > 0.1);
  // Inside, nothing changes.
  assert.deepEqual(fitToGamut([0.5, 0.05, 30]), [0.5, 0.05, 30]);
});

test("luminance and contrast follow WCAG 2", () => {
  assert.equal(luminance([0, 0, 0]), 0);
  assert.equal(luminance([1, 1, 1]), 1);
  assert.equal(contrast([1, 1, 1], [0, 0, 0]), 21);
  assert.equal(contrast([0, 0, 0], [1, 1, 1]), 21);
  // #777777 on white is the well-known 4.48:1.
  assert.equal(contrast(parseHex("#777777"), [1, 1, 1]).toFixed(2), "4.48");
});
