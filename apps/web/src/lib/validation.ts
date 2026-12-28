import { EMAIL_MAX_LENGTH, ICON_MAX_LENGTH, NAME_MAX_LENGTH } from "../constants/limits.ts";
import { lengthOf } from "./text.ts";

// Checks before submitting, with the API's field error codes and rule by rule like the server; the value is expected
// without whitespace at the edges.

export function nameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return lengthOf(name) > NAME_MAX_LENGTH ? "too_long" : null;
}

// Empty is allowed: the name from the profile then applies again.
export function displayNameProblem(displayName: string): "too_long" | null {
  return lengthOf(displayName) > NAME_MAX_LENGTH ? "too_long" : null;
}

// Title and phone number of a member: any text up to a length, or none.
export function memberLineProblem(text: string, max: number): "too_long" | null {
  return lengthOf(text) > max ? "too_long" : null;
}

const ZERO_WIDTH_JOINER = 0x200d;
const VARIATION_SELECTOR = 0xfe0f;
const FIRST_TAG = 0xe0020;
const LAST_TAG = 0xe007f;
const BLACK_FLAG = 0x1f3f4;
const BRAILLE_BLANK = 0x2800;
// Tag characters are invisible. They spell out a flag's region: after the black flag, up to seven digits and lowercase
// letters, with a terminator.
const FLAG_REGION = /^[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,7}\u{E007F}/u;
// A digit, # or * in a keycap (U+20E3), with or without a variation selector in between.
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3$/u;
// Whatever this browser does not know yet (`\p{Cn}`) passes: the server may know a newer Unicode and decides.
const OTHER_SYMBOL = /^[\p{So}\p{Cn}]$/u;
// Emoji that Unicode does not list as "other symbol" but as punctuation, math or letter.
const PICTOGRAPH_EXCEPTIONS: ReadonlySet<number> = new Set([
  0x203c, 0x2049, 0x2139, 0x2194, 0x2934, 0x2935, 0x3030, 0x303d,
]);

function isSkinTone(code: number | undefined): boolean {
  return code !== undefined && code >= 0x1f3fb && code <= 0x1f3ff;
}

function isRegionalIndicator(code: number | undefined): boolean {
  return code !== undefined && code >= 0x1f1e6 && code <= 0x1f1ff;
}

function isTag(code: number | undefined): boolean {
  return code !== undefined && code >= FIRST_TAG && code <= LAST_TAG;
}

// The blank Braille pattern is a symbol that shows nothing.
function isPictograph(code: number | undefined): boolean {
  if (code === undefined || code === BRAILLE_BLANK) {
    return false;
  }
  return (
    OTHER_SYMBOL.test(String.fromCodePoint(code)) ||
    isSkinTone(code) ||
    (code >= 0x25fb && code <= 0x25fe) ||
    PICTOGRAPH_EXCEPTIONS.has(code)
  );
}

// Whether every tag character belongs to a flag's region; anywhere else it would be text nobody sees.
function hasOnlyFlagTags(codes: number[]): boolean {
  for (let index = 0; index < codes.length; index += 1) {
    if (!isTag(codes[index])) {
      continue;
    }
    const rest = String.fromCodePoint(...codes.slice(index));
    const region = codes[index - 1] === BLACK_FLAG ? FLAG_REGION.exec(rest) : null;
    if (region === null) {
      return false;
    }
    index += lengthOf(region[0]) - 1;
  }
  return true;
}

// A single emoji: two regional indicators as a flag, or pictographs with the joiner between them, each with at most a
// skin tone, a variation selector and tag characters.
function isOneEmoji(codes: number[]): boolean {
  if (codes.length === 2 && isRegionalIndicator(codes[0]) && isRegionalIndicator(codes[1])) {
    return true;
  }
  for (let index = 0; ; index += 1) {
    const base = codes[index];
    if (!isPictograph(base)) {
      return false;
    }
    if (isSkinTone(codes[index + 1])) {
      index += 1;
    }
    if (codes[index + 1] === VARIATION_SELECTOR) {
      index += 1;
    }
    while (base === BLACK_FLAG && isTag(codes[index + 1])) {
      index += 1;
    }
    if (index + 1 === codes.length) {
      return true;
    }
    index += 1;
    if (codes[index] !== ZERO_WIDTH_JOINER) {
      return false;
    }
  }
}

// Empty is allowed: the UI then shows the initials of the name. Otherwise exactly one emoji or one keycap.
export function iconProblem(icon: string): "invalid" | null {
  if (icon === "" || KEYCAP.test(icon)) {
    return null;
  }
  const codes = [...icon].map((char) => char.codePointAt(0) ?? 0);
  const valid = codes.length <= ICON_MAX_LENGTH && hasOnlyFlagTags(codes) && isOneEmoji(codes);
  return valid ? null : "invalid";
}

// The part before the @: visible ASCII characters without the special characters of RFC 5322, or characters beyond
// ASCII; dots only in between.
const ATOM = "[!#$%&'*+\\-/=?^_`{|}~0-9A-Za-z\\u{80}-\\u{10FFFF}]+";
const LOCAL_PART = new RegExp(`^${ATOM}(?:\\.${ATOM})*$`, "u");
// The domain: at least two labels of letters, digits and hyphens, no hyphen at the edges; the server decides on unknown
// characters (`\p{Cn}`).
const LABEL = "[\\p{L}\\p{Nd}\\p{Cn}](?:[\\p{L}\\p{Nd}\\p{Cn}-]*[\\p{L}\\p{Nd}\\p{Cn}])?";
const DOMAIN = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`, "u");
// What nobody sees in an address: control characters, whitespace, format characters, variation selectors, what Unicode
// allows to be ignored, and the blank Braille pattern.
const INVISIBLE = /[\p{Cc}\p{White_Space}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;

const encoder = new TextEncoder();

// The server counts the length in bytes (UTF-8), not in characters.
export function emailProblem(email: string): "required" | "too_long" | "invalid" | null {
  if (email === "") {
    return "required";
  }
  if (encoder.encode(email).length > EMAIL_MAX_LENGTH) {
    return "too_long";
  }
  const at = email.lastIndexOf("@");
  const valid =
    at >= 1 && LOCAL_PART.test(email.slice(0, at)) && DOMAIN.test(email.slice(at + 1)) && !INVISIBLE.test(email);
  return valid ? null : "invalid";
}
