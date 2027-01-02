import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { type SavedActions, useSavedActions } from "@/components/saved/use-saved-actions";
import { LIMITS } from "@/constants/limits";
import { answeredAcknowledgement } from "@/lib/acknowledgements";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import type { EmojiPicture } from "@/lib/custom-emoji";
import { said } from "@/lib/forwarding";
import { previewPosition } from "@/lib/link-previews";
import type { CodeOf } from "@/lib/markdown-syntax";
import { memberLabel } from "@/lib/members";
import { copiedMentions, type MentionPick, type MentionRange, type Trigger } from "@/lib/mentions";
import {
  closedEdit,
  editEmoji,
  editedBody,
  type KnownNames,
  type MessageEdit,
  pickedEdit,
  startedEdit,
  typedEdit,
  withKnownNames,
} from "@/lib/message-edit";
import { isLastContent, withoutFile } from "@/lib/messages";
import { pinOf, unpinnedSince } from "@/lib/pins";
import { reportMutationError } from "@/lib/queries/client";
import { cachedChannelName } from "@/lib/queries/conversations";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { groupQueries } from "@/lib/queries/groups";
import { memberQueries } from "@/lib/queries/members";
import { applyMessage, cachedMessage, pinsChanged, reloadConversation, reloadMessage } from "@/lib/queries/sync";
import { reactionWith, withoutOwnReaction } from "@/lib/reactions";
import { type Messages, useMessages } from "@/messages";
import type { CustomEmojiRef, FileAttachment, LinkPreview, Member, Message, MessageAcknowledgement } from "@/types";

const MESSAGE_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}";
const REACTION_PATH = `${MESSAGE_PATH}/reactions/{emoji}` as const;
const ACKNOWLEDGEMENT_PATH = `${MESSAGE_PATH}/acknowledgement` as const;
const FILE_PATH = "/api/v1/spaces/{spaceId}/files/{fileId}";

// A file that is all its message holds stays on it (`message_would_be_empty`): the person is offered to delete the
// message instead.
function deleteInstead(texts: Messages["files"], file: FileAttachment): Promise<boolean> {
  return alert({
    title: texts.confirmRemoveLast.title,
    description: texts.confirmRemoveLast.text({ name: file.name }),
    confirm: texts.confirmRemoveLast.confirm,
    tone: "danger",
  });
}
const PIN_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/pins/{messageId}";
const PREVIEW_PATH = `${MESSAGE_PATH}/previews/{position}` as const;

export interface MessageActionHandlers {
  copyLink: (message: Message) => void;
  // The text with names instead of IDs, as in the editing field: on a touch screen, a long press opens the menu instead
  // of selecting. A message without a comment gives the text it forwards.
  copyText: (message: Message) => void;
  // Null in the thread: there the read state only moves forward.
  markUnread: ((message: Message) => void) | null;
  // `returnFocus`: the edit begins in the composer, which takes the focus back when it ends (EditLast). An edit that is
  // open already keeps what was typed; its field takes the focus again.
  startEdit: (message: Message, returnFocus?: () => boolean) => void;
  // Whether this message's field should take focus: once per edit that is started.
  takeEditFocus: (message: Message) => boolean;
  // `caret` is where the caret is after the change; the rich-text field reports where its names are instead.
  changeEdit: (message: Message, text: string, caret: number | null, ranges?: readonly MentionRange[]) => void;
  // What was picked from a suggestion list replaces what was typed.
  insertEdit: (
    message: Message,
    range: Pick<Trigger, "start" | "end">,
    inserted: string,
    pick: MentionPick | null,
  ) => void;
  // Part of the field was copied or cut: pasted, its names mean the same people again.
  copyEdit: (message: Message, start: number, end: number) => void;
  // `body` is the text as the server would store it.
  saveEdit: (message: Message, body: string) => void;
  cancelEdit: () => void;
  // The edit of this message is over: the composer it began in has the focus again. false: it did not begin there, or
  // the composer is gone.
  returnEditFocus: (message: Message) => boolean;
  remove: (message: Message) => void;
  // Takes one file off a sent message; the message keeps everything else.
  removeFile: (message: Message, file: FileAttachment) => void;
  // Sets the person's own reaction with this emoji or takes it back.
  react: (message: Message, emoji: string) => void;
  showReactions: (message: Message) => void;
  // Acknowledges a message that asks for it, or takes that back.
  acknowledge: (message: Message) => void;
  // Opens the list of who has acknowledged the message and who has not.
  showAcknowledgements: (message: Message) => void;
  // Opens the list of who has seen one's own message; null where a mark says all there is, or nobody learns it.
  showSeen: ((message: Message) => void) | null;
  // Opens what the person's own message said before they edited it.
  showVersions: (message: Message) => void;
  // Opens the form the button of the message stands for.
  openForm: (message: Message) => void;
  // Opens the dialog that forwards the message.
  forward: (message: Message) => void;
  // Pins the message for everyone in the conversation or takes the pin off.
  togglePin: (message: Message) => void;
  // What the person saves for themselves alone, and "Remind me" at a time of their own, in its dialog.
  saved: SavedActions & { pickTime: (messageId: string) => void };
  // Removes the preview of a link of one's own message, after asking; done follows once it is gone.
  removePreview: (message: Message, preview: LinkPreview, done: () => void) => void;
  // Opens the message's thread; null where it already sits in its thread.
  openThread: ((message: Message) => void) | null;
}

// A message in a dialog of its own: its form, what it said before, the one that forwards it, or who has acknowledged it.
// It stays while the dialog closes; every opening starts anew.
interface DialogOpening {
  message: Message;
  open: boolean;
  // Counts the openings: a new one is a new dialog with empty fields.
  opening: number;
}

function opened(current: DialogOpening | null, message: Message): DialogOpening {
  return { message, open: true, opening: (current?.opening ?? 0) + 1 };
}

function closed(current: DialogOpening | null): DialogOpening | null {
  return current === null ? null : { ...current, open: false };
}

interface MessageActions {
  handlers: MessageActionHandlers;
  // The message being edited in place right now, and what is in its field.
  edit: MessageEdit | null;
  // Counts how often the field of the open edit was asked to take the focus again.
  editTurn: number;
  // The text of the open edit as the server would store it: with IDs instead of names.
  editBody: string | null;
  // The emoji the names in the open edit stand for.
  editEmoji: readonly EmojiPicture[] | null;
  // The message whose change is on its way to the server right now.
  savingId: string | null;
  // What saving the open edit failed on.
  editError: unknown;
  // The message for which the "Reactions" dialog is open.
  reactionsOf: string | null;
  // The emoji of the Space that message shows, for the dialog's list.
  reactionsEmoji: readonly CustomEmojiRef[];
  closeReactions: () => void;
  // The message whose acknowledgements are listed in their dialog, or were last; null before any were.
  acknowledgements: DialogOpening | null;
  closeAcknowledgements: () => void;
  // The place in the history of the message for which the "Seen by" dialog is open.
  seenOf: number | null;
  closeSeen: () => void;
  // The message whose earlier texts are open in their dialog, or were last; null before any were.
  versions: DialogOpening | null;
  closeVersions: () => void;
  // The message whose form is open in its dialog, or was last; null before any was opened.
  form: DialogOpening | null;
  closeForm: () => void;
  // The same for the message that is to be forwarded.
  forward: DialogOpening | null;
  closeForward: () => void;
  // The message whose reminder is picked in its dialog, or was last; null before any was.
  reminder: ReminderOpening | null;
  setReminderOpen: (open: boolean) => void;
}

interface ReminderOpening {
  messageId: string;
  open: boolean;
}

interface ActionOptions {
  spaceId: string;
  conversationId: string;
  ownMemberId: string;
  // The thread whose messages the actions apply to; null in the conversation's history.
  threadRootId: string | null;
  // Whether the person may use `@channel` and `@here` here.
  broadcast: boolean;
  // Where code is in a text of the Space (codeReader).
  codeOf: CodeOf;
  markUnread: ((message: Message) => void) | null;
  // Whether one's own messages name who has seen them: in a group's history (namesWhoHasSeen).
  namesSeen: boolean;
  openThread: ((message: Message) => void) | null;
  // The row with the menu has become a placeholder: focus needs a new target.
  onDeleted: () => void;
}

interface MessageTarget {
  spaceId: string;
  conversationId: string;
  messageId: string;
}

// The actions on a message. The server decides what is allowed; the response is in the cache at once, and the event for
// it then changes nothing more.
export function useMessageActions(options: ActionOptions): MessageActions {
  const {
    spaceId,
    conversationId,
    ownMemberId,
    threadRootId,
    broadcast,
    codeOf,
    markUnread,
    namesSeen,
    openThread,
    onDeleted,
  } = options;
  const messages = useMessages();
  const queryClient = useQueryClient();
  // The emoji the Space has now: an edit shows theirs as `:name:` and turns the name back on saving.
  const customEmoji = useQuery(customEmojiQueries.list(spaceId)).data?.items;
  const [edit, setEdit] = useState<MessageEdit | null>(null);
  const [editTurn, setEditTurn] = useState(0);
  const [reactionsOf, setReactionsOf] = useState<{ id: string; emoji: readonly CustomEmojiRef[] } | null>(null);
  const [acknowledgements, setAcknowledgements] = useState<DialogOpening | null>(null);
  const [seenOf, setSeenOf] = useState<number | null>(null);
  // Where nobody learns it any more, the dialog closes for good: it does not open by itself when somebody does again.
  if (seenOf !== null && !namesSeen) {
    setSeenOf(null);
  }
  const [versions, setVersions] = useState<DialogOpening | null>(null);
  const [form, setForm] = useState<DialogOpening | null>(null);
  const [forward, setForward] = useState<DialogOpening | null>(null);
  const [reminder, setReminder] = useState<ReminderOpening | null>(null);
  const saved = useSavedActions(spaceId);
  // Which edit is open and which one has not taken focus yet: for responses that arrive later, and for the field when
  // it appears.
  const openId = useRef<string | null>(null);
  const unfocusedId = useRef<string | null>(null);
  // The edit that began in the composer, and the way back there.
  const editOrigin = useRef<{ messageId: string; returnFocus: () => boolean } | null>(null);
  // The removals on their way, by file: the response carries nothing, and an error names no message.
  const removals = useRef(new Map<string, { message: Message; file: FileAttachment }>());
  useEffect(() => {
    openId.current = edit?.messageId ?? null;
  }, [edit]);

  // After an error, something about the message or the channel has usually changed: whatever shows the message reloads,
  // for a reply its thread and, as it may be there as well, the history.
  const reload = ({ spaceId: space, conversationId: id, messageId }: MessageTarget) => {
    const known = cachedMessage(queryClient, space, id, messageId, threadRootId);
    reloadMessage(queryClient, space, {
      id: messageId,
      conversationId: id,
      threadRootId: known?.threadRootId ?? threadRootId,
    });
  };

  const {
    mutate: update,
    isPending: saving,
    variables: updated,
    error: saveError,
    reset: resetEdit,
  } = $api.useMutation("patch", MESSAGE_PATH, {
    onSuccess: (message, variables) => {
      applyMessage(queryClient, variables.params.path.spaceId, message, false);
      // Only this message's field closes: whoever is editing another one by now keeps theirs.
      setEdit((current) => closedEdit(current, variables.params.path.messageId));
    },
    // The editing field shows the error.
    onError: (error, variables) => {
      const { path } = variables.params;
      if (openId.current !== path.messageId) {
        // The field is no longer open (the person is editing another message by now): a toast then says that the change
        // did not get through.
        reportMutationError(messages.message.editFailed, error);
      }
      reload(path);
    },
  });
  const savedId = updated?.params.path.messageId ?? null;

  const { mutate: erase } = $api.useMutation("delete", MESSAGE_PATH, {
    meta: { errorToast: messages.message.deleteFailed },
    onSuccess: (_nothing, variables) => {
      const { path } = variables.params;
      const message = cachedMessage(queryClient, path.spaceId, path.conversationId, path.messageId, threadRootId);
      // The response carries nothing: the placeholder is created here and replaced by the event with the server's
      // state.
      if (message !== null && message.deletedAt === null) {
        const placeholder = { ...message, body: "", priority: null, acknowledgement: null };
        applyMessage(queryClient, path.spaceId, { ...placeholder, deletedAt: new Date().toISOString() }, false);
      }
      onDeleted();
    },
    onError: (_error, variables) => reload(variables.params.path),
  });

  const { mutate: takeOff } = $api.useMutation("delete", FILE_PATH, {
    onSuccess: (_nothing, variables) => {
      const { spaceId: space, fileId } = variables.params.path;
      const removal = removals.current.get(fileId);
      const message =
        removal === undefined
          ? null
          : cachedMessage(queryClient, space, removal.message.conversationId, removal.message.id, threadRootId);
      // If the event has already brought the message without the file, nothing changes here anymore.
      const without = message === null ? null : withoutFile(message, fileId);
      if (without !== null && without !== message) {
        applyMessage(queryClient, space, without, false);
      }
    },
    onError: (error, variables) => {
      const { spaceId: space, fileId } = variables.params.path;
      const removal = removals.current.get(fileId);
      if (removal !== undefined) {
        reload({ spaceId: space, conversationId, messageId: removal.message.id });
      }
      if (removal !== undefined && hasErrorCode(error, "message_would_be_empty")) {
        // The message has lost its text in the meantime.
        void deleteInstead(messages.files, removal.file).then((confirmed) => {
          if (confirmed) {
            erase({ params: { path: { spaceId: space, conversationId, messageId: removal.message.id } } });
          }
        });
        return;
      }
      reportMutationError(messages.files.removeFailed, error);
    },
    onSettled: (_data, _error, variables) => {
      removals.current.delete(variables.params.path.fileId);
    },
  });

  const { mutate: addReaction } = $api.useMutation("put", REACTION_PATH, {
    meta: {
      errorToast: messages.reactions.addFailed,
      errorTexts: { limit_reached: messages.reactions.limit },
    },
    onSuccess: (message, variables) => applyMessage(queryClient, variables.params.path.spaceId, message, false),
    onError: (_error, variables) => reload(variables.params.path),
  });

  // After a failed pin, the message, the list of pins and their number in the header may all be outdated.
  const pinFailed = (path: MessageTarget) => {
    reload(path);
    pinsChanged(queryClient, path.spaceId, path.conversationId);
    // If the fetch fails, the list of conversations reloads (reloadConversation).
    reloadConversation(queryClient, path.spaceId, path.conversationId).catch(() => {});
  };

  // The number of pins comes with the event (`MessageEvent.pin`); the list of pins reloads at once.
  const { mutate: pin } = $api.useMutation("put", PIN_PATH, {
    meta: {
      errorToast: messages.pins.pinFailed,
      errorTexts: { limit_reached: messages.pins.limit({ max: LIMITS.pinsPerConversation }) },
    },
    onSuccess: (message, variables) => {
      const { path } = variables.params;
      applyMessage(queryClient, path.spaceId, message, false);
      pinsChanged(queryClient, path.spaceId, path.conversationId);
    },
    onError: (_error, variables) => pinFailed(variables.params.path),
  });

  const { mutate: unpin } = $api.useMutation("delete", PIN_PATH, {
    meta: { errorToast: messages.pins.unpinFailed },
    // The revision the cache knew when the request went out: anybody may pin again before the response arrives.
    onMutate: (variables) => {
      const { path } = variables.params;
      return cachedMessage(queryClient, path.spaceId, path.conversationId, path.messageId, threadRootId)?.revision;
    },
    onSuccess: (_nothing, variables, revision) => {
      const { path } = variables.params;
      const message = cachedMessage(queryClient, path.spaceId, path.conversationId, path.messageId, threadRootId);
      // The response carries nothing; an event that arrived before it is newer and stays.
      const without = message === null ? null : unpinnedSince(message, revision);
      if (without !== null && without !== message) {
        applyMessage(queryClient, path.spaceId, without, false);
      }
      pinsChanged(queryClient, path.spaceId, path.conversationId);
    },
    onError: (_error, variables) => pinFailed(variables.params.path),
  });

  const { mutate: removeReaction } = $api.useMutation("delete", REACTION_PATH, {
    meta: { errorToast: messages.reactions.removeFailed },
    onSuccess: (_nothing, variables) => {
      const { path } = variables.params;
      const message = cachedMessage(queryClient, path.spaceId, path.conversationId, path.messageId, threadRootId);
      // The response carries nothing. If the event for it has already replaced the message, nothing changes here
      // anymore.
      const without = message === null ? null : withoutOwnReaction(message, path.emoji);
      if (without !== null && without !== message) {
        applyMessage(queryClient, path.spaceId, without, false);
      }
    },
    onError: (_error, variables) => reload(variables.params.path),
  });

  // What the person did shows even if a later version of the message came first, which does not say it.
  const acknowledged = (path: MessageTarget, answered: Omit<MessageAcknowledgement, "count">) => {
    const message = cachedMessage(queryClient, path.spaceId, path.conversationId, path.messageId, threadRootId);
    const after = message === null ? null : answeredAcknowledgement(message, answered);
    if (after !== null && after !== message) {
      applyMessage(queryClient, path.spaceId, after, false);
    }
  };

  // Acknowledging and taking it back go out one after the other: an answer that comes late never undoes what the person
  // did after it.
  const inTurn = { id: `acknowledgements:${conversationId}` };

  const { mutate: giveAcknowledgement } = $api.useMutation("put", ACKNOWLEDGEMENT_PATH, {
    scope: inTurn,
    meta: { errorToast: messages.acknowledgements.failed },
    onSuccess: (message, variables) => {
      const { path } = variables.params;
      applyMessage(queryClient, path.spaceId, message, false);
      if (message.acknowledgement != null) {
        acknowledged(path, message.acknowledgement);
      }
    },
    onError: (_error, variables) => reload(variables.params.path),
  });

  const { mutate: takeBackAcknowledgement } = $api.useMutation("delete", ACKNOWLEDGEMENT_PATH, {
    scope: inTurn,
    meta: {
      errorToast: messages.acknowledgements.undoFailed,
      errorTexts: {
        acknowledgement_final: messages.acknowledgements.undoOver({ minutes: LIMITS.acknowledgementUndoMinutes }),
      },
    },
    onSuccess: (_nothing, variables) => acknowledged(variables.params.path, { acknowledged: false }),
    onError: (_error, variables) => reload(variables.params.path),
  });

  const { mutate: dropPreview } = $api.useMutation("delete", PREVIEW_PATH, {
    meta: { errorToast: messages.linkPreviews.removeFailed },
    onSuccess: (message, variables) => applyMessage(queryClient, variables.params.path.spaceId, message, false),
    onError: (_error, variables) => reload(variables.params.path),
  });

  const handlers = useMemo<MessageActionHandlers>(() => {
    const texts = messages.message;
    const target = (message: Message) => ({ params: { path: { spaceId, conversationId, messageId: message.id } } });
    // Names a message's text refers to without the message carrying them: the cache holds the member a row asked for
    // and the groups of the Space (Mention).
    const known: KnownNames = {
      member: (id) => queryClient.getQueryData<Member>(memberQueries.one(spaceId, id).queryKey)?.name ?? null,
      group: (id) =>
        queryClient.getQueryData(groupQueries.list(spaceId).queryKey)?.items.find((entry) => entry.id === id)?.handle ??
        null,
    };
    return {
      // The server builds a message's address; the client does not assemble it.
      copyLink: (message) => {
        const clipboard: Clipboard | undefined = navigator.clipboard;
        const refused = () =>
          toast.error(texts.copyFailed, { description: texts.copyRefused, testId: "toast-copy-failed" });
        if (clipboard === undefined) {
          refused();
          return;
        }
        clipboard
          .writeText(message.permalink)
          .then(() => toast.success(texts.linkCopied, { testId: "toast-link-copied" }), refused);
      },
      copyText: (message) => {
        const clipboard: Clipboard | undefined = navigator.clipboard;
        const refused = () =>
          toast.error(texts.copyTextFailed, { description: texts.copyRefused, testId: "toast-copy-failed" });
        if (clipboard === undefined) {
          refused();
          return;
        }
        const { text } = startedEdit(
          withKnownNames({ ...message, ...said(message) }, known),
          (id) => cachedChannelName(queryClient, spaceId, id),
          codeOf,
          customEmoji,
        );
        clipboard.writeText(text).then(() => toast.success(texts.textCopied, { testId: "toast-text-copied" }), refused);
      },
      markUnread,
      startEdit: (message, returnFocus) => {
        unfocusedId.current = message.id;
        editOrigin.current = returnFocus === undefined ? null : { messageId: message.id, returnFocus };
        if (openId.current === message.id) {
          setEditTurn((turn) => turn + 1);
          return;
        }
        resetEdit();
        setEdit(
          startedEdit(
            withKnownNames(message, known),
            (id) => cachedChannelName(queryClient, spaceId, id),
            codeOf,
            customEmoji,
          ),
        );
      },
      takeEditFocus: (message) => {
        const due = unfocusedId.current === message.id;
        if (due) {
          unfocusedId.current = null;
        }
        return due;
      },
      changeEdit: (message, text, caret, ranges) =>
        setEdit((current) => typedEdit(current, message.id, text, caret, ranges)),
      insertEdit: (message, range, inserted, pick) =>
        setEdit((current) => pickedEdit(current, message.id, range, inserted, pick)),
      copyEdit: (message, start, end) =>
        setEdit((current) =>
          current === null || current.messageId !== message.id
            ? current
            : { ...current, mentions: copiedMentions(current.mentions, start, end) },
        ),
      saveEdit: (message, body) => {
        // The same text is not an edit.
        if (body === message.body) {
          setEdit((current) => closedEdit(current, message.id));
          return;
        }
        update({ ...target(message), body: { body } });
      },
      cancelEdit: () => {
        resetEdit();
        setEdit(null);
      },
      returnEditFocus: (message) => {
        const origin = editOrigin.current;
        if (origin?.messageId !== message.id) {
          return false;
        }
        editOrigin.current = null;
        return origin.returnFocus();
      },
      remove: async (message) => {
        const confirmed = await alert({
          title: texts.confirmDelete.title,
          description:
            message.author.id === ownMemberId
              ? texts.confirmDelete.own
              : texts.confirmDelete.other({ author: memberLabel(message.author, messages.members.deletedAccount) }),
          confirm: texts.confirmDelete.confirm,
          tone: "danger",
        });
        if (confirmed) {
          erase(target(message));
        }
      },
      removeFile: async (message, file) => {
        const files = messages.files;
        // The file stays visible until the answer arrives; a second removal would only fail with not_found.
        if (removals.current.has(file.id)) {
          return;
        }
        if (isLastContent(message, file.id)) {
          if (await deleteInstead(files, file)) {
            erase(target(message));
          }
          return;
        }
        const confirmed = await alert({
          title: files.confirmRemove.title,
          description:
            message.author.id === ownMemberId
              ? files.confirmRemove.own({ name: file.name })
              : files.confirmRemove.other({
                  name: file.name,
                  author: memberLabel(message.author, messages.members.deletedAccount),
                }),
          confirm: files.confirmRemove.confirm,
          tone: "danger",
        });
        if (confirmed && !removals.current.has(file.id)) {
          removals.current.set(file.id, { message, file });
          takeOff({ params: { path: { spaceId, fileId: file.id } } });
        }
      },
      react: (message, emoji) => {
        const wanted = reactionWith(message, emoji);
        const reaction = { params: { path: { spaceId, conversationId, messageId: message.id, emoji: wanted.emoji } } };
        if (wanted.reacted) {
          removeReaction(reaction);
        } else {
          addReaction(reaction);
        }
      },
      showReactions: (message) => setReactionsOf({ id: message.id, emoji: message.customEmoji ?? [] }),
      acknowledge: (message) => {
        if (message.acknowledgement?.acknowledged === true) {
          takeBackAcknowledgement(target(message));
        } else {
          giveAcknowledgement(target(message));
        }
      },
      showAcknowledgements: (message) => setAcknowledgements((current) => opened(current, message)),
      showSeen: namesSeen ? (message) => setSeenOf(message.seq) : null,
      showVersions: (message) => setVersions((current) => opened(current, message)),
      openForm: (message) => setForm((current) => opened(current, message)),
      forward: (message) => setForward((current) => opened(current, message)),
      togglePin: (message) => {
        if (pinOf(message) === null) {
          pin(target(message));
        } else {
          unpin(target(message));
        }
      },
      saved: { ...saved, pickTime: (messageId) => setReminder({ messageId, open: true }) },
      removePreview: async (message, preview, done) => {
        const confirmed = await alert({
          title: messages.linkPreviews.confirmRemove.title,
          description: messages.linkPreviews.confirmRemove.description,
          confirm: messages.linkPreviews.confirmRemove.confirm,
        });
        if (!confirmed) {
          return;
        }
        // An edit elsewhere may have moved the link while the question was open: its place is looked up now.
        const current = cachedMessage(queryClient, spaceId, conversationId, message.id, threadRootId);
        const position = previewPosition(current ?? message, preview.url);
        if (position === null) {
          done();
          return;
        }
        dropPreview(
          { params: { path: { spaceId, conversationId, messageId: message.id, position } } },
          { onSuccess: done },
        );
      },
      openThread,
    };
  }, [
    messages,
    queryClient,
    spaceId,
    conversationId,
    ownMemberId,
    markUnread,
    namesSeen,
    openThread,
    update,
    erase,
    takeOff,
    addReaction,
    removeReaction,
    giveAcknowledgement,
    takeBackAcknowledgement,
    pin,
    unpin,
    dropPreview,
    saved,
    resetEdit,
    threadRootId,
    codeOf,
    customEmoji,
  ]);

  const ownEmoji = edit?.emoji;
  const emojiOfEdit = useMemo(
    () => (ownEmoji === undefined ? null : editEmoji(ownEmoji, customEmoji)),
    [ownEmoji, customEmoji],
  );
  const editBody = useMemo(
    () => (edit === null ? null : editedBody(edit, broadcast, codeOf, customEmoji)),
    [edit, broadcast, codeOf, customEmoji],
  );

  return {
    handlers,
    edit,
    editTurn,
    editBody,
    editEmoji: emojiOfEdit,
    savingId: saving ? savedId : null,
    editError: edit !== null && edit.messageId === savedId ? saveError : null,
    reactionsOf: reactionsOf?.id ?? null,
    reactionsEmoji: reactionsOf?.emoji ?? [],
    closeReactions: () => setReactionsOf(null),
    acknowledgements,
    closeAcknowledgements: () => setAcknowledgements(closed),
    seenOf,
    closeSeen: () => setSeenOf(null),
    versions,
    closeVersions: () => setVersions(closed),
    form,
    closeForm: () => setForm(closed),
    forward,
    closeForward: () => setForward(closed),
    reminder,
    setReminderOpen: (open) => setReminder((current) => (current === null ? null : { ...current, open })),
  };
}
