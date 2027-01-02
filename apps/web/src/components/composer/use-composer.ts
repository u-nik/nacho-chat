import { useQuery } from "@tanstack/react-query";
import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReadableSeconds } from "@/constants/self-deleting";
import { attachmentPlace, outgoingAttachments } from "@/lib/attachments";
import { bodyProblem, type EditLast, isArrowUp, isComposing, isSubmitKey, remainingNearLimit } from "@/lib/composer";
import { registerComposer } from "@/lib/composer-focus";
import { encodeCustomEmoji, needsSpaceBefore, usedCustomEmoji } from "@/lib/custom-emoji";
import { pasteCarriesFiles } from "@/lib/files";
import { codeReader } from "@/lib/markdown-syntax";
import {
  commandText,
  copiedMentions,
  encodeMentions,
  goesOutAsTyped,
  insertMention,
  type MentionPick,
  mentionedGroups,
  mentionedMembers,
  NO_MENTIONS,
  pickText,
  replacedMentions,
  type Submission,
  splitMentions,
  submissionOf,
  trackMentions,
} from "@/lib/mentions";
import { type Draft, placeKey } from "@/lib/message-drafts";
import { openComposer } from "@/lib/open-composers";
import { canMentionChannel } from "@/lib/permissions";
import { canPost } from "@/lib/posting";
import { type MessageMarks, NO_MARKS, withoutRequest } from "@/lib/priority";
import { commandQueries } from "@/lib/queries/commands";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { useTypingSignal } from "@/lib/realtime/use-typing";
import type { FieldKey } from "@/lib/rich-text/view";
import { offersSelfDeleting } from "@/lib/self-deleting";
import { hasFormulas } from "@/lib/spaces";
import { storedText } from "@/lib/text";
import type { CommandReply, Conversation, CustomEmoji, Space } from "@/types";
import { type Attachments, useAttachments } from "./use-attachments";
import { useAutosize } from "./use-autosize";
import { type ClipControls, useClip } from "./use-clip";
import { type ComposerModeSetting, useComposerMode } from "./use-composer-mode";
import { useDraft } from "./use-draft";
import { useEnterSends } from "./use-enter-sends";
import { useReadableChoice } from "./use-readable-choice";
import { type RichField, useRichField } from "./use-rich-field";
import { useRunCommand } from "./use-run-command";
import { useScheduleMessage } from "./use-schedule-message";
import { useSendMessage } from "./use-send-message";
import { type ListProps, type OpenSuggestions, useSuggestionField } from "./use-suggestion-field";

interface Composer {
  // The text area, while it shows: in the text field with Markdown, and until the rich-text field is there.
  inputRef: RefObject<HTMLTextAreaElement | null>;
  // The rich-text field (specification 3.7); without its controller the text area shows.
  rich: RichField;
  mode: ComposerModeSetting;
  // The element the person writes in, whichever shows.
  fieldElement: () => HTMLElement | null;
  focus: () => void;
  text: string;
  change: (text: string, caret: number) => void;
  // Part of the text was copied or cut: pasted, its names mean the same people again.
  copy: (start: number, end: number) => void;
  // What the text area takes over from the suggestion lists, and what the rich-text field does.
  fieldProps: ReturnType<typeof useSuggestionField>["fieldProps"] & { onPointerDown: () => void };
  listProps: ListProps;
  onIds: (list: string | null, active: string | null) => void;
  submit: () => void;
  onKeyDown: (event: FieldKey) => void;
  // Pasting into the field; true: the clipboard brought files, which go out with the message.
  paste: (clipboard: DataTransfer) => boolean;
  // `standAlone`: what is inserted is the name of an emoji of the Space, which becomes its token only where it stands on
  // its own: right behind a letter or a digit, a space goes in front of it.
  insertEmoji: (emoji: string, standAlone?: boolean) => void;
  // The files that go out with the next message.
  attachments: Attachments;
  // The clip the person records for it.
  clip: ClipControls;
  // The clip is what keeps the message from going out. A command takes neither files nor a clip along and does not wait.
  heldBackByClip: boolean;
  // Files that wait with the text on another device; from here they do not go out.
  filesElsewhere: number;
  // Whether the person is in the composer: nothing written on another device replaces what they are typing.
  setWriting: (writing: boolean) => void;
  // Nothing empty or too long goes out, and nothing while a file is still uploading or a clip waits for a decision.
  canSend: boolean;
  // Whether the person may use `@channel` and `@here` here.
  broadcast: boolean;
  // A thread's composer: whether the next reply goes to the conversation as well. Chosen anew for each one.
  also: {
    // Not where only certain people may post and the person may only reply (3.5).
    offered: boolean;
    checked: boolean;
    // A command answers only where it was typed.
    disabled: boolean;
    change: (checked: boolean) => void;
  };
  // The next message deletes itself (specification 3.7). Chosen anew for each one.
  selfDeleting: {
    // Where the Space allows it, and as long as it is on: a text never goes out in the open because that has changed.
    offered: boolean;
    // For how long whoever opens the message can read it; null: an ordinary message.
    seconds: ReadableSeconds | null;
    // It takes text only: what is attached or recorded already is in the way.
    obstacle: "files" | "clip" | null;
    change: (seconds: ReadableSeconds | null) => void;
  };
  // The composer of a conversation: the priority of the next message and whether it asks to be acknowledged (3.7). Chosen
  // anew for each one; the draft does not hold it.
  marks: {
    // A reply has neither.
    offered: boolean;
    // What the person chose, and what of it the message goes out with: one that deletes itself asks nobody.
    chosen: MessageMarks;
    sent: MessageMarks;
    // A command goes out without them, and what is on its way keeps its own.
    disabled: boolean;
    change: (marks: MessageMarks) => void;
  };
  // Characters left, once the limit is in sight; negative: too long.
  remaining: number | null;
  // Enter sends; otherwise it starts a new line, and only the button sends.
  enterSends: boolean;
  suggestions: OpenSuggestions | null;
  // Something is on its way that the field holds until the server has it (a command, a message for later): text and
  // files stay as they are until then.
  locked: boolean;
  command: {
    running: boolean;
    error: unknown;
    reply: CommandReply | null;
    dismissReply: () => void;
  };
  // "Send later": the text and the files go out at `at`.
  schedule: {
    // Whether the text can be scheduled at all: like sending, but not a command.
    available: boolean;
    run: (at: Date, onDone?: () => void) => void;
    running: boolean;
    error: unknown;
    dismiss: () => void;
  };
}

const NO_EMOJI: CustomEmoji[] = [];

// The composer of a conversation or of a thread in it: the draft (use-draft.ts), the suggestion lists and sending. The
// field holds names; the IDs behind them go out, and an emoji of the Space typed as `:name:` goes out as its token.
// Without the Space's list of emoji, the name goes out as typed. The rich-text field and the text area are two views of
// the same text. `editLast`: arrow up in the empty field asks for the person's last message. `onWrite`: the person goes
// on writing (typing, picking an emoji, Enter).
export function useComposer(
  space: Space,
  conversation: Conversation,
  threadRootId: string | null,
  editLast: EditLast,
  onWrite: () => void = () => {},
): Composer {
  const spaceId = space.id;
  const conversationId = conversation.id;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { send } = useSendMessage(spaceId, conversationId, threadRootId);
  const [alsoChecked, setAlsoChecked] = useState(false);
  const [chosenMarks, setChosenMarks] = useState(NO_MARKS);
  const { readableSeconds, chooseReadable, written } = useReadableChoice(spaceId, conversationId, threadRootId);
  const selfDeleting = readableSeconds !== null;
  const attachments = useAttachments(spaceId, conversationId, threadRootId, selfDeleting);
  const clip = useClip(attachmentPlace(spaceId, conversationId, threadRootId), attachments);
  const drafts = useDraft(spaceId, conversationId, threadRootId, attachments.items.length);
  const { setLocked } = drafts;
  const { text, mentions } = drafts.draft;
  const typing = useTypingSignal({ spaceId, conversationId, threadRootId });
  const broadcast = canMentionChannel(space, conversation.kind);
  const sendsOnEnter = useEnterSends();
  const customEmoji = useQuery(customEmojiQueries.list(spaceId)).data?.items ?? NO_EMOJI;
  useAutosize(inputRef);

  const store = (next: Draft) => {
    written(next.text);
    drafts.store(next);
    typing(next.text);
  };

  const command = useRunCommand(space, conversationId, threadRootId, (draftGone) => {
    if (draftGone) {
      drafts.sent();
    } else {
      drafts.erase();
    }
    typing("");
    // A command can be a message or a reply itself (`/me`): the next one is chosen for anew.
    setAlsoChecked(false);
    setChosenMarks(NO_MARKS);
  });
  // The files leave the field only once the server has the scheduled message: after an error everything is still there.
  const scheduler = useScheduleMessage(space, conversationId, threadRootId, () => {
    attachments.take();
    drafts.sent();
    typing("");
    setAlsoChecked(false);
    setChosenMarks(NO_MARKS);
  });
  // The list says which command expects IDs in its arguments; it is needed as soon as one is in the field.
  const listWanted = !selfDeleting && storedText(text).startsWith("/");
  const commandList = useQuery({ ...commandQueries.list(spaceId), enabled: listWanted });
  const commands = commandList.data?.items;
  // Whether waiting for the list is still worth it: as long as it is missing and its fetch has not failed. Without a
  // network the fetch is paused; the list still arrives then too.
  const listPending = listWanted && commandList.isPending && commandList.failureCount === 0;
  // A command that was submitted before the list was there: it goes out as soon as it is clear whether its arguments
  // carry IDs. Until then it counts as on its way. Whoever leaves the conversation before that finds it again as a
  // draft.
  const [queued, setQueued] = useState(false);

  const formulas = hasFormulas(space);
  const codeOf = codeReader(formulas);
  // What the server would receive: this decides whether the text may go out. An ID is longer than the name it stands
  // for.
  const body = useMemo(
    () => storedText(encodeCustomEmoji(encodeMentions(text, mentions.ranges, broadcast, codeOf), customEmoji, codeOf)),
    [text, mentions, broadcast, codeOf, customEmoji],
  );
  const commandRunning = command.running || queued;
  const running = commandRunning || scheduler.running;
  useEffect(() => setLocked(running), [setLocked, running]);
  // A command carries no files and no clip: they stay on the field and do not hold it up.
  // A message that deletes itself goes out as it was typed: a password may begin with a slash, or with two.
  const submission: Submission = selfDeleting ? { kind: "message", body } : submissionOf(body);
  const isCommand = submission.kind === "command";
  const alsoOffered = threadRootId !== null && canPost(conversation);
  const alsoInConversation = alsoChecked && alsoOffered && !isCommand;
  const marksOffered = threadRootId === null;
  const marks = !marksOffered || isCommand ? NO_MARKS : selfDeleting ? withoutRequest(chosenMarks) : chosenMarks;
  const heldBackByClip = clip.pending && !isCommand;
  const canSend = isCommand
    ? bodyProblem(body) === null && !running
    : bodyProblem(body, attachments.items.length > 0) === null && attachments.ready && !heldBackByClip && !running;

  const mode = useComposerMode();
  const rich = useRichField({
    wanted: mode.mode === "rich",
    text,
    ranges: mentions.ranges,
    known: mentions.known,
    // Where the names go out as typed, they show as typed.
    emoji: isCommand && goesOutAsTyped(submission.text, commands ?? []) ? NO_EMOJI : customEmoji,
    broadcast,
    formulas,
    locked: running,
    inputRef,
    change: (next, ranges) => {
      onWrite();
      store({ text: next, mentions: next === "" ? NO_MENTIONS : replacedMentions(mentions, ranges) });
      if (next !== text) {
        command.forget();
        scheduler.forget();
      }
    },
    key: (event) => onKeyDown(event),
    paste: (clipboard) => paste(clipboard),
  });
  const controller = rich.controller;

  const field = useSuggestionField({
    space,
    conversation,
    inputRef,
    text,
    ranges: mentions.ranges,
    commands: !selfDeleting,
    caretText: controller === null ? undefined : rich.view.caret,
    insert: (range, inserted, pick) => {
      // What is on its way no longer changes the emoji picker either.
      if (running) {
        return null;
      }
      if (controller !== null) {
        if (controller.insert(range, inserted, pick)) {
          command.forget();
          scheduler.forget();
        }
        return null;
      }
      const insertion = insertMention(mentions, text, range, inserted, pick);
      store({ text: insertion.text, mentions: insertion.mentions });
      command.forget();
      scheduler.forget();
      return insertion.caret;
    },
  });

  const fieldElement = (): HTMLElement | null => (controller !== null ? rich.root.current : inputRef.current);
  const focus = () => {
    if (controller !== null) {
      controller.focus();
    } else {
      inputRef.current?.focus();
    }
  };

  // The way back from an edit that began here. By the time it ends, the other field may show: the edit field has the
  // switch between them too.
  const takeFocus = useRef<() => boolean>(() => false);
  useLayoutEffect(() => {
    takeFocus.current = () => {
      focus();
      return fieldElement()?.contains(document.activeElement) ?? false;
    };
  });

  // Whoever switched here by keyboard, or from the overview of the drafts, keeps writing here.
  useEffect(() => {
    const richWanted = mode.mode === "rich";
    const richFailed = rich.failed;
    return registerComposer(placeKey({ conversationId, threadRootId }), () => {
      if (controller !== null) {
        controller.focus();
      } else {
        inputRef.current?.focus();
      }
      // The text area that shows until the rich-text field is there does not fulfill the request: it waits for the field,
      // unless the field could not be loaded.
      if (richWanted && controller === null && !richFailed) {
        return false;
      }
      const element = controller !== null ? rich.root.current : inputRef.current;
      return element?.contains(document.activeElement) ?? false;
    });
  }, [conversationId, threadRootId, controller, rich.root, rich.failed, mode.mode]);

  // The text area in which somebody has put the caret somewhere. Until then it stands at the start, also before a draft
  // that is still there from earlier, and even if the area has focus since the conversation opened.
  const entered = useRef<HTMLTextAreaElement | null>(null);
  // A name chosen elsewhere, on the profile card of somebody who wrote here. What is on its way no longer changes.
  const mention = useEffectEvent((pick: MentionPick) => {
    if (!running) {
      onWrite();
      if (controller !== null) {
        controller.insertMention(pick);
        command.forget();
        scheduler.forget();
      } else {
        const input = entered.current === inputRef.current ? inputRef.current : null;
        const at = input?.selectionStart ?? text.length;
        const glued = /\S$/u.test(text.slice(0, at));
        const name = pickText(pick);
        field.place({ start: at, end: input?.selectionEnd ?? at }, glued ? ` ${name}` : name, pick);
      }
    }
    focus();
  });
  useEffect(
    () => openComposer({ place: { conversationId, threadRootId }, mention: (pick) => mention(pick) }),
    [conversationId, threadRootId],
  );

  // The text stays until the server has accepted the command. If the list did not arrive, the server decides what the
  // arguments mean.
  // In the rich-text field the text is Markdown; arguments that are none go out as the field shows them.
  const runCommand = (encoded: string) =>
    command.run(commandText(storedText(controller?.typedText() ?? text), encoded, commands ?? []));

  const runQueued = useEffectEvent(() => {
    setQueued(false);
    if (submission.kind === "command" && bodyProblem(body) === null) {
      runCommand(submission.text);
    }
  });
  useEffect(() => {
    if (queued && !listPending) {
      runQueued();
    }
  }, [queued, listPending]);

  const submit = () => {
    if (!canSend) {
      return;
    }
    scheduler.dismiss();
    if (submission.kind === "command") {
      if (listPending) {
        setQueued(true);
      } else {
        runCommand(submission.text);
      }
      return;
    }
    command.clear();
    send(
      submission.body,
      {
        mentions: mentionedMembers(submission.body, mentions.ranges),
        mentionsAll: splitMentions(submission.body).some((part) => part.kind === "all"),
        groupMentions: mentionedGroups(submission.body, mentions.ranges),
        customEmoji: usedCustomEmoji(submission.body, customEmoji),
      },
      attachments.take(),
      alsoInConversation,
      readableSeconds,
      marks,
    );
    // The draft went with it.
    typing("");
    setAlsoChecked(false);
    setChosenMarks(NO_MARKS);
  };

  // Nothing in it that could be sent or lost: no text, no file, no clip. Of a space alone, the rich-text field reports no
  // text, but it is not empty.
  const empty =
    text === "" && attachments.items.length === 0 && !clip.pending && (controller === null || rich.view.empty);

  // While an input method (IME) is composing a character, all keys belong to it, including those of the suggestion
  // list.
  const onKeyDown = (event: FieldKey) => {
    if (isComposing(event.nativeEvent) || field.listKey(event)) {
      return;
    }
    if (isSubmitKey(event.nativeEvent, sendsOnEnter)) {
      event.preventDefault();
      // Enter sends without changing the text first.
      onWrite();
      submit();
    } else if (empty && isArrowUp(event.nativeEvent) && editLast(() => takeFocus.current())) {
      event.preventDefault();
    }
  };

  const paste = (clipboard: DataTransfer): boolean => {
    const files = [...clipboard.files];
    if (
      running ||
      !pasteCarriesFiles(files.length, clipboard.getData("text/plain"), clipboard.types.includes("text/html"))
    ) {
      return false;
    }
    attachments.add(files);
    return true;
  };

  return {
    inputRef,
    rich,
    mode,
    fieldElement,
    focus,
    text,
    change: (next, at) => {
      onWrite();
      field.changed(at);
      // The names keep their IDs while the text around them changes; one whose text changes loses its ID.
      store({ text: next, mentions: trackMentions(mentions, text, next, at) });
      if (next !== text) {
        command.forget();
        scheduler.forget();
      }
    },
    copy: (start, end) => {
      // Copying is not typing.
      const copied = copiedMentions(mentions, start, end);
      if (copied !== mentions) {
        drafts.keep({ text, mentions: copied });
      }
    },
    fieldProps: {
      ...field.fieldProps,
      onPointerDown: () => {
        entered.current = inputRef.current;
      },
      onSelect: (event: { currentTarget: HTMLTextAreaElement }) => {
        if (event.currentTarget.selectionEnd > 0) {
          entered.current = event.currentTarget;
        }
        field.fieldProps.onSelect(event);
      },
    },
    listProps: field.listProps,
    onIds: field.onIds,
    submit,
    onKeyDown,
    paste,
    insertEmoji: (emoji, standAlone = false) => {
      onWrite();
      if (controller !== null) {
        if (!running) {
          controller.insertText(emoji, (before) => standAlone && needsSpaceBefore(before, before.length));
          command.forget();
          scheduler.forget();
        }
        return;
      }
      const input = inputRef.current;
      const at = input?.selectionStart ?? text.length;
      const glued = standAlone && needsSpaceBefore(text, at);
      field.place({ start: at, end: input?.selectionEnd ?? at }, glued ? ` ${emoji}` : emoji, null);
    },
    attachments,
    clip,
    heldBackByClip,
    filesElsewhere: drafts.filesElsewhere,
    setWriting: drafts.setWriting,
    canSend,
    broadcast,
    also: {
      offered: alsoOffered,
      checked: alsoInConversation,
      disabled: running || isCommand,
      change: setAlsoChecked,
    },
    selfDeleting: {
      offered: selfDeleting || offersSelfDeleting(space, conversation, threadRootId !== null),
      seconds: readableSeconds,
      obstacle: attachments.items.length > 0 ? "files" : clip.pending ? "clip" : null,
      change: chooseReadable,
    },
    marks: {
      offered: marksOffered,
      chosen: chosenMarks,
      sent: marks,
      disabled: running || isCommand,
      change: setChosenMarks,
    },
    remaining: remainingNearLimit(body),
    enterSends: sendsOnEnter,
    suggestions: field.suggestions,
    locked: running,
    command: {
      running: commandRunning,
      error: command.error,
      reply: command.reply,
      dismissReply: command.clear,
    },
    schedule: {
      // Nor is a message that deletes itself sent later.
      available: canSend && !isCommand && !selfDeleting,
      // The text goes out as it would on sending now: with the IDs of the mentions, and `//` as a literal `/`.
      run: (at, onDone) => {
        if (!canSend || selfDeleting || submission.kind !== "message") {
          return;
        }
        command.clear();
        scheduler.schedule(
          submission.body,
          at,
          outgoingAttachments(attachments.items),
          alsoInConversation,
          marks,
          onDone,
        );
      },
      running: scheduler.running,
      error: scheduler.error,
      dismiss: scheduler.dismiss,
    },
  };
}
