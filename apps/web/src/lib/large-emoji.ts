import { LARGE_EMOJI_MAX } from "../constants/chat.ts";
import { CUSTOM_EMOJI_TOKEN, customEmojiIn, type EmojiNamed } from "./custom-emoji.ts";

// "❤" counts like "❤️", as for reactions; "©", "®" and "™" are letters without the variation selector. "★" and "♪" are
// pictographs, but no emoji; one the browser's Unicode has not assigned yet is a newer emoji than it knows.
const PICTOGRAPH = String.raw`(?![©®™](?!\uFE0F))(?=[\p{Emoji}\p{Cn}])\p{Extended_Pictographic}\p{Emoji_Modifier}?\uFE0F?`;
// A family or a couple joins four pictographs; a longer chain falls apart into as many pictures as it has.
const JOINED = String.raw`${PICTOGRAPH}(?:\u200D${PICTOGRAPH}){0,3}`;
const FLAG = String.raw`\p{Regional_Indicator}{2}|\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,7}\u{E007F}`;
// The rich-text field stores "*" with a backslash, which Markdown drops.
const KEYCAP = String.raw`(?:[0-9]|\\?[#*])\uFE0F?\u20E3`;
const ONE = `(?:${CUSTOM_EMOJI_TOKEN}|${FLAG}|${KEYCAP}|${JOINED})`;
const FEW = new RegExp(String.raw`^\s*(?:${ONE}\s*){1,${LARGE_EMOJI_MAX}}$`, "u");

// Whether a stored text is one to three emoji and nothing else but whitespace, so that the message shows them large
// (specification 3.7). A token of no emoji the message names stays text and is none.
export function isFewEmoji(text: string, customEmoji: readonly EmojiNamed[]): boolean {
  return FEW.test(text) && customEmojiIn(text).every((id) => customEmoji.some((entry) => entry.id === id));
}
