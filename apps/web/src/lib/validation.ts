import { EMAIL_MAX_LENGTH, ICON_MAX_LENGTH, NAME_MAX_LENGTH } from "../constants/limits.ts";

// Prüfungen vor dem Senden, mit den Codes der Feldfehler der API und Regel für Regel wie der Server; erwartet wird der Wert ohne Leerraum am Rand.

// Längen zählen wie im Server in Zeichen (Codepoints), nicht in den Einheiten von `length`.
function lengthOf(value: string): number {
  return [...value].length;
}

export function nameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return lengthOf(name) > NAME_MAX_LENGTH ? "too_long" : null;
}

// Leer ist erlaubt: Dann gilt wieder der Name aus dem Profil.
export function displayNameProblem(displayName: string): "too_long" | null {
  return lengthOf(displayName) > NAME_MAX_LENGTH ? "too_long" : null;
}

const ZERO_WIDTH_JOINER = 0x200d;
const VARIATION_SELECTOR = 0xfe0f;
const FIRST_TAG = 0xe0020;
const LAST_TAG = 0xe007f;
const BLACK_FLAG = 0x1f3f4;
const BRAILLE_BLANK = 0x2800;
// Kennzeichen sind unsichtbar. Sie buchstabieren die Region einer Flagge: hinter der schwarzen Flagge bis zu sieben Ziffern und Kleinbuchstaben, mit Abschluss.
const FLAG_REGION = /^[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,7}\u{E007F}/u;
// Eine Ziffer, # oder * in einer Taste (U+20E3), mit oder ohne Variantenwähler dazwischen.
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3$/u;
// Was dieser Browser noch nicht kennt (`\p{Cn}`), geht durch: Der Server kennt vielleicht ein neueres Unicode und entscheidet.
const OTHER_SYMBOL = /^[\p{So}\p{Cn}]$/u;
// Emoji, die Unicode nicht als „anderes Symbol“ führt, sondern als Satzzeichen, Mathematik oder Buchstabe.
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

// Das leere Braille-Muster ist ein Symbol, das nichts zeigt.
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

// Ob jedes Kennzeichen zur Region einer Flagge gehört; an jeder anderen Stelle wäre es Text, den niemand sieht.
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

// Ein einzelnes Emoji: zwei Regionalzeichen als Flagge, oder Bildzeichen mit dem Verbinder dazwischen, je mit höchstens Hautton, Variantenwähler und Kennzeichen.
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

// Leer ist erlaubt: Dann zeigt die Oberfläche die Initialen des Namens. Sonst genau ein Emoji oder eine Taste.
export function iconProblem(icon: string): "invalid" | null {
  if (icon === "" || KEYCAP.test(icon)) {
    return null;
  }
  const codes = [...icon].map((char) => char.codePointAt(0) ?? 0);
  const valid = codes.length <= ICON_MAX_LENGTH && hasOnlyFlagTags(codes) && isOneEmoji(codes);
  return valid ? null : "invalid";
}

// Der Teil vor dem @: sichtbare ASCII-Zeichen ohne die Sonderzeichen von RFC 5322 oder Zeichen jenseits von ASCII, Punkte nur dazwischen.
const ATOM = "[!#$%&'*+\\-/=?^_`{|}~0-9A-Za-z\\u{80}-\\u{10FFFF}]+";
const LOCAL_PART = new RegExp(`^${ATOM}(?:\\.${ATOM})*$`, "u");
// Die Domain: mindestens zwei Teile aus Buchstaben, Ziffern und Bindestrichen, kein Bindestrich am Rand; Unbekanntes (`\p{Cn}`) entscheidet der Server.
const LABEL = "[\\p{L}\\p{Nd}\\p{Cn}](?:[\\p{L}\\p{Nd}\\p{Cn}-]*[\\p{L}\\p{Nd}\\p{Cn}])?";
const DOMAIN = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`, "u");
// Was in einer Adresse niemand sieht: Steuerzeichen, Leerraum, Formatzeichen, Variantenwähler, was Unicode auslassen lässt, und das leere Braille-Muster.
const INVISIBLE = /[\p{Cc}\p{White_Space}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;

const encoder = new TextEncoder();

// Die Länge zählt der Server in Bytes (UTF-8), nicht in Zeichen.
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
