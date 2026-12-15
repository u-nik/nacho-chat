// The sizes of an avatar (DESIGN.md, Spacing and sizes): 16, 24, 32, 40 and 48 px.
export type AvatarSize = "2xs" | "xs" | "sm" | "md" | "lg";

// How many initials an avatar without a picture holds (DESIGN.md): none at 16 px, where its tone says enough; one at
// 24 px, where they overlap or carry a badge (a thread's summary, a group's card, the sidebar); two from 32 px on.
export function avatarLetters(size: AvatarSize): 0 | 1 | 2 {
  switch (size) {
    case "2xs":
      return 0;
    case "xs":
      return 1;
    default:
      return 2;
  }
}
