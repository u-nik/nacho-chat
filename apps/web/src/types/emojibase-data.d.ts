// The emoji data comes as JSON per language; only what `EmojiRecord` names is needed.
declare module "emojibase-data/*/data.json" {
  const data: readonly import("@/lib/emoji").EmojiRecord[];
  export default data;
}
