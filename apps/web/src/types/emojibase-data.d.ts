// Die Emoji-Daten kommen als JSON je Sprache; gebraucht wird nur, was `EmojiRecord` nennt.
declare module "emojibase-data/*/data.json" {
  const data: readonly import("@/lib/emoji").EmojiRecord[];
  export default data;
}
