import type { LinkPreview, Message } from "../types/index.ts";

// The previews a message shows (specification 3.19): none of a deleted message, and none from a pod of the previous
// release, which leaves the field out.
export function shownPreviews(message: Message): readonly LinkPreview[] {
  if (message.deletedAt !== null) {
    return [];
  }
  return message.previews ?? [];
}

// What names a preview where only a word fits, such as on the button that removes it: its title, otherwise the name of
// the site, otherwise its host.
export function previewName(preview: LinkPreview): string {
  return preview.title || preview.siteName || preview.host;
}
