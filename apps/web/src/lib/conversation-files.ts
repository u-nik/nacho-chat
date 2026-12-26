import type { InfiniteData } from "@tanstack/react-query";
import type { Schema } from "../types/schema.ts";
import { sameValue } from "./record-form.ts";

// The list of a conversation's files (specification 3.33).

type ConversationFile = Schema<"ConversationFile">;
type ConversationFileList = Schema<"ConversationFileList">;
type File = Schema<"File">;
type FileKind = Schema<"FileKind">;
type Message = Schema<"Message">;

// What a list shows: images, everything else or both, and part of the name, empty for all.
export interface FileFilter {
  kind?: FileKind;
  query?: string;
}

// By what the server recognized in the file, as it sorts them itself.
export function fileKind(file: Pick<File, "mediaType">): FileKind {
  return file.mediaType.startsWith("image/") ? "image" : "other";
}

// As the server compares names: whatever the case, and an umlaut the same however it is written (macOS takes "ü" apart).
function comparable(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

function matches(file: File, filter: FileFilter): boolean {
  return (
    (filter.kind === undefined || fileKind(file) === filter.kind) &&
    (filter.query === undefined || comparable(file.name).includes(comparable(filter.query)))
  );
}

// The files a message carries: its own or, if it forwards another one, those of the copy; it never has both (3.32).
export function carriedFiles(message: Pick<Message, "attachments" | "forwarded">): File[] {
  return message.forwarded?.attachments ?? message.attachments;
}

// The files of a message as a list shows them: the cleared ones, none once the message is deleted.
function filesOf(message: Message, filter: FileFilter): ConversationFile[] {
  if (message.deletedAt !== null) {
    return [];
  }
  return carriedFiles(message)
    .filter((file) => file.status === "released" && matches(file, filter))
    .map((file) => ({
      file,
      messageId: message.id,
      threadRootId: message.threadRootId,
      author: message.author,
      sentAt: message.createdAt,
    }));
}

// The list with a new, changed or deleted message: its files stand where the server lists them, the newest message
// first (a message's ID grows with the time it came into the conversation). A message older than what is loaded comes
// with its page, and so do the last files of one that the loaded pages end in. The same object if the message changes
// nothing in it.
export function withMessageFiles(
  list: InfiniteData<ConversationFileList> | undefined,
  filter: FileFilter,
  message: Message,
): InfiniteData<ConversationFileList> | undefined {
  if (list === undefined) {
    return undefined;
  }
  const listed = list.pages.flatMap((page) => page.items.filter((entry) => entry.messageId === message.id));
  const known = listed.map((entry) => entry.file);
  let files = filesOf(message, filter);
  const olderLoaded = list.pages.some((page) => page.items.some((entry) => entry.messageId < message.id));
  if (!olderLoaded && list.pages.at(-1)?.nextCursor !== null) {
    // The next page starts behind the last file listed here, and brings what follows it.
    const ids = new Set(known.map((file) => file.id));
    files = files.slice(0, files.findLastIndex((entry) => ids.has(entry.file.id)) + 1);
  }
  if (
    sameValue(
      known,
      files.map((entry) => entry.file),
    )
  ) {
    return list;
  }
  const pages = list.pages.map((page) => ({
    ...page,
    items: page.items.filter((entry) => entry.messageId !== message.id),
  }));
  if (files.length > 0) {
    const place = pages.find((page) => page.items.some((entry) => entry.messageId < message.id));
    const last = pages.at(-1);
    if (place !== undefined) {
      const at = place.items.findIndex((entry) => entry.messageId < message.id);
      place.items = [...place.items.slice(0, at), ...files, ...place.items.slice(at)];
    } else if (last !== undefined) {
      last.items = [...last.items, ...files];
    }
  }
  return { ...list, pages };
}

// Whether the file is gone that the next page starts behind: what comes to stand between the last file still listed and
// that place would be on no page. `after` is `before` with a message.
export function endMoved(
  before: InfiniteData<ConversationFileList>,
  after: InfiniteData<ConversationFileList>,
): boolean {
  const last = before.pages.at(-1);
  if (last === undefined || last.nextCursor === null) {
    return false;
  }
  return last.items.at(-1)?.file.id !== after.pages.at(-1)?.items.at(-1)?.file.id;
}
