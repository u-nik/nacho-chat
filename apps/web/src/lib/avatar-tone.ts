// The tone of an initials avatar or a Space icon (DESIGN.md): one of the tokens `avatar-1` … `avatar-6`.
export type AvatarTone = 1 | 2 | 3 | 4 | 5 | 6;

export const AVATAR_TONE_COUNT = 6;

// FNV-1a over the ID's UTF-16 units: the same tone on every device; Nacho links a person's members in no two Spaces.
export function avatarTone(id: string): AvatarTone {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index++) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (((hash >>> 0) % AVATAR_TONE_COUNT) + 1) as AvatarTone;
}
