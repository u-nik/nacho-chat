import type { components } from "./api/schema";
import { beganWithScreen } from "./calls.ts";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type ForwardedMessage = Schemas["ForwardedMessage"];

// Forwarding a message (specification 3.32): the new message carries a copy of the original below its own text, which is
// the comment of whoever forwards.

// What a message says where only one text has room (pins, threads, announcements).
export type Said = Pick<
  Message,
  "kind" | "body" | "mentions" | "groupMentions" | "customEmoji" | "attachments" | "deletedAt" | "selfDeleting" | "call"
>;

// The comment or, without one, what the message forwards; the server puts the same into notifications.
export function said(message: Said & Pick<Message, "forwarded">): Said {
  const copy = message.forwarded;
  if (message.body !== "" || copy == null) {
    return message;
  }
  const { kind, body, mentions, groupMentions, customEmoji, attachments } = copy;
  return { kind, body, mentions, groupMentions, customEmoji, attachments, deletedAt: message.deletedAt };
}

// What stands for a message without text: the call it is the entry of, that it deletes itself, or how many files it
// carries. A message without a comment has none of these once the original is deleted, or if none of its files went along.
export function withoutText(
  {
    kind,
    call,
    attachments,
    selfDeleting,
  }: Pick<Said, "kind" | "selfDeleting"> & {
    call?: Parameters<typeof beganWithScreen>[0];
    attachments: { readonly length: number };
  },
  texts: {
    call: { entry: string; shared: { running: string } };
    files: { count: (values: { count: number }) => string };
    forward: { message: string };
    selfDeleting: { message: string };
  },
): string {
  if (kind === "call") {
    return beganWithScreen(call) ? texts.call.shared.running : texts.call.entry;
  }
  if (selfDeleting != null) {
    return texts.selfDeleting.message;
  }
  return attachments.length === 0 ? texts.forward.message : texts.files.count({ count: attachments.length });
}

// The block of a message that is passed on without a comment: what it forwards is forwarded again, blocks do not nest.
function passedOn(message: Pick<Message, "body" | "forwarded">): ForwardedMessage | null {
  return message.body === "" ? (message.forwarded ?? null) : null;
}

// Whether the message can be forwarded. A deleted one and the entry of a call cannot, nor one without text and files.
export function canForward(message: Message): boolean {
  if (message.deletedAt !== null || message.kind === "call") {
    return false;
  }
  const block = passedOn(message);
  if (block !== null) {
    return !block.originalDeleted && (block.body !== "" || block.attachments.length > 0 || block.withheld.length > 0);
  }
  return message.body !== "" || message.attachments.length > 0;
}

// The block that forwarding the message makes, for the dialog: only a cleared file goes along, any other is named. A file
// of a forwarded message was cleared before and at most waits for its content.
export function blockOf(message: Message): ForwardedMessage {
  const block = passedOn(message);
  if (block !== null) {
    return block;
  }
  const { author, kind, body, mentions, groupMentions, customEmoji, attachments, createdAt, label, via } = message;
  return {
    author,
    authorName: author.name,
    kind,
    body,
    mentions,
    groupMentions,
    customEmoji: customEmoji ?? [],
    attachments: attachments.filter((file) => file.status === "released"),
    withheld: attachments
      .filter((file) => file.status !== "released")
      .map((file) => ({ name: file.name, reason: file.status === "blocked" ? "blocked" : "scanning" })),
    createdAt,
    label: label ?? null,
    via: via ?? null,
    place: null,
    originalDeleted: false,
  };
}

// Whether forwarding shows the message to people who cannot read the original: it is in a private channel or a direct
// message, or comes from one. A place that is not said counts as private. In the conversation it is in, and back in the
// one it comes from (`origin`), nobody reads it who could not before.
export function leavesPrivatePlace(
  message: Pick<Message, "body" | "forwarded">,
  conversation: Pick<Schemas["Conversation"], "id" | "kind">,
  target: Pick<Schemas["Conversation"], "id">,
  origin: ForwardedMessage["origin"],
): boolean {
  const block = passedOn(message);
  if (target.id === conversation.id || (block !== null && target.id === origin?.conversationId)) {
    return false;
  }
  if (block !== null && block.place !== "other_space") {
    return block.place !== "channel";
  }
  return conversation.kind !== "public";
}
