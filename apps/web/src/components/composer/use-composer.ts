import { useQuery } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { bodyProblem, isComposing, isSubmitKey, remainingNearLimit } from "@/lib/composer";
import { registerComposer } from "@/lib/composer-focus";
import {
  commandText,
  encodeMentions,
  insertAt,
  splitMentions,
  submissionOf,
  type Trigger,
  triggerAt,
  usedPicks,
  withPick,
} from "@/lib/mentions";
import { type Draft, type DraftPlace, readDraft, writeDraft } from "@/lib/message-drafts";
import { canMentionChannel } from "@/lib/permissions";
import { commandQueries } from "@/lib/queries/commands";
import { useTypingSignal } from "@/lib/realtime/use-typing";
import { insertOf, type Suggestion, steppedKey, suggestionKey } from "@/lib/suggestions";
import { storedText } from "@/lib/text";
import type { CommandReply, Conversation, Space } from "@/types";
import { type Attachments, useAttachments } from "./use-attachments";
import { useAutosize } from "./use-autosize";
import { useRunCommand } from "./use-run-command";
import { useSendMessage } from "./use-send-message";
import { useSuggestions } from "./use-suggestions";

// The suggestion list above the field, as long as something at the caret opens it.
interface OpenSuggestions {
  kind: Trigger["kind"];
  items: Suggestion[];
  activeKey: string | null;
  setActiveKey: (key: string) => void;
  pick: (suggestion: Suggestion) => void;
  dismiss: () => void;
}

interface Composer {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  change: (text: string, caret: number) => void;
  // The caret is somewhere else without the text having changed.
  moveCaret: (caret: number | null) => void;
  setFocused: (focused: boolean) => void;
  submit: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  insertEmoji: (emoji: string) => void;
  // The files that go out with the next message.
  attachments: Attachments;
  // Nothing empty or too long goes out, and nothing while a file is still uploading.
  canSend: boolean;
  // Whether the person may use `@channel` and `@here` here.
  broadcast: boolean;
  // Characters left, once the limit is in sight; negative: too long.
  remaining: number | null;
  suggestions: OpenSuggestions | null;
  command: {
    running: boolean;
    error: unknown;
    reply: CommandReply | null;
    dismissReply: () => void;
  };
}

// The composer of a conversation or of a thread in it: the draft (on the device, per account and field), the suggestion
// lists and sending. The field holds names; the IDs behind them go out.
export function useComposer(space: Space, conversation: Conversation, threadRootId: string | null): Composer {
  const account = useSignedInAccount();
  const spaceId = space.id;
  const conversationId = conversation.id;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const place: DraftPlace = threadRootId === null ? conversationId : { conversationId, threadRootId };
  const [draft, setDraft] = useState<Draft>(() => readDraft(account.id, place));
  const { text, picks } = draft;
  // Where the caret is; null while something is selected or the field does not have focus.
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  // The text at which the person closed the list with Escape: it stays closed until the text changes.
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // After inserting, the caret sits behind what was inserted; it can be set only once the new text is in the field.
  const pendingCaret = useRef<number | null>(null);
  const { send } = useSendMessage(spaceId, conversationId, threadRootId);
  const attachments = useAttachments(spaceId, conversationId, threadRootId);
  const typing = useTypingSignal({ spaceId, conversationId, threadRootId });
  const broadcast = canMentionChannel(space.membership.role, space.settings, conversation.kind);
  useAutosize(inputRef);

  const store = (next: Draft) => {
    setDraft(next);
    writeDraft(account.id, place, next);
    typing(next.text);
  };

  const command = useRunCommand(space, conversationId, threadRootId, () => store({ text: "", picks: [] }));
  // The list says which command expects IDs in its arguments; it is needed as soon as one is in the field.
  const listWanted = storedText(text).startsWith("/");
  const commandList = useQuery({ ...commandQueries.list(spaceId), enabled: listWanted });
  const commands = commandList.data?.items;
  // Whether waiting for the list is still worth it: as long as it is missing and its fetch has not failed. Without a
  // network the fetch is paused; the list still arrives then too.
  const listPending = listWanted && commandList.isPending && commandList.failureCount === 0;
  // A command that was submitted before the list was there: it goes out as soon as it is clear whether its arguments
  // carry IDs. Until then it counts as on its way. Whoever leaves the conversation before that finds it again as a
  // draft.
  const [queued, setQueued] = useState(false);

  // What the server would receive: this decides whether the text may go out. An ID is longer than the name it stands
  // for.
  const body = useMemo(
    () => encodeMentions(storedText(text), usedPicks(text, picks), broadcast),
    [text, picks, broadcast],
  );
  const running = command.running || queued;
  // A command carries no files: they stay on the field and do not hold it up.
  const isCommand = submissionOf(body).kind === "command";
  const canSend = isCommand
    ? bodyProblem(body) === null && !running
    : bodyProblem(body, attachments.items.length > 0) === null && attachments.ready && !running;

  const trigger = useMemo(
    () => (focused && caret !== null && text !== dismissedText ? triggerAt(text, caret) : null),
    [focused, caret, text, dismissedText],
  );
  const items = useSuggestions(space, conversation, trigger);
  const keys = items.map(suggestionKey);
  const active = activeKey !== null && keys.includes(activeKey) ? activeKey : (keys[0] ?? null);

  // Whoever switched here by keyboard keeps writing here. This means the conversation's composer, not a thread's.
  useEffect(() => {
    if (threadRootId !== null) {
      return;
    }
    return registerComposer(conversationId, () => {
      const input = inputRef.current;
      input?.focus();
      return input !== null && document.activeElement === input;
    });
  }, [conversationId, threadRootId]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input !== null && pendingCaret.current !== null) {
      input.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  const replace = (range: Pick<Trigger, "start" | "end">, inserted: string, pick: Draft["picks"][number] | null) => {
    // What is on its way no longer changes the emoji picker either.
    if (running) {
      return;
    }
    const insertion = insertAt(text, range, inserted);
    pendingCaret.current = insertion.caret;
    setCaret(insertion.caret);
    store({ text: insertion.text, picks: pick === null ? picks : withPick(picks, pick) });
    command.forget();
    inputRef.current?.focus();
  };

  const pick = (suggestion: Suggestion) => {
    if (trigger !== null) {
      const insert = insertOf(suggestion);
      replace(trigger, insert.text, insert.pick);
    }
  };

  // The text stays until the server has accepted the command. If the list did not arrive, the server decides what the
  // arguments mean.
  const runCommand = (encoded: string) => command.run(commandText(storedText(text), encoded, commands ?? []));

  const runQueued = useEffectEvent(() => {
    setQueued(false);
    const submission = submissionOf(body);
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
    const submission = submissionOf(body);
    if (submission.kind === "command") {
      if (listPending) {
        setQueued(true);
      } else {
        runCommand(submission.text);
      }
      return;
    }
    const used = usedPicks(text, picks);
    command.clear();
    send(
      submission.body,
      {
        mentions: used.filter((entry) => entry.kind === "member"),
        mentionsAll: splitMentions(submission.body).some((part) => part.kind === "all"),
      },
      attachments.take(),
    );
    store({ text: "", picks: [] });
  };

  const open = trigger !== null && items.length > 0;

  return {
    inputRef,
    text,
    change: (next, at) => {
      setCaret(at);
      // The picks are remembered until the text goes out or the field is empty: whoever cuts a name and pastes it
      // elsewhere still mentions. `usedPicks` decides which of them are in the text when sending.
      store({ text: next, picks: next === "" ? [] : picks });
      if (next !== text) {
        command.forget();
      }
    },
    moveCaret: setCaret,
    setFocused,
    submit,
    onKeyDown: (event) => {
      // While an input method (IME) is composing a character, all keys belong to it, including those of the suggestion
      // list.
      if (isComposing(event.nativeEvent)) {
        return;
      }
      if (open) {
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null;
        if (step !== null) {
          event.preventDefault();
          setActiveKey(steppedKey(keys, active, step));
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setDismissedText(text);
          return;
        }
        const enter = isSubmitKey(event.nativeEvent);
        if ((event.key === "Tab" && !event.shiftKey) || enter) {
          const chosen = items.find((entry) => suggestionKey(entry) === active);
          // A command that is already complete runs with Enter instead of being inserted once more.
          const typed = chosen?.kind === "command" && trigger?.query.toLowerCase() === chosen.name.toLowerCase();
          if (chosen !== undefined && !(enter && typed)) {
            event.preventDefault();
            pick(chosen);
            return;
          }
        }
      }
      if (isSubmitKey(event.nativeEvent)) {
        event.preventDefault();
        submit();
      }
    },
    insertEmoji: (emoji) => {
      const input = inputRef.current;
      const at = input?.selectionStart ?? text.length;
      replace({ start: at, end: input?.selectionEnd ?? at }, emoji, null);
    },
    attachments,
    canSend,
    broadcast,
    remaining: remainingNearLimit(body),
    suggestions:
      open && trigger !== null
        ? {
            kind: trigger.kind,
            items,
            activeKey: active,
            setActiveKey,
            pick,
            dismiss: () => setDismissedText(text),
          }
        : null,
    command: {
      running,
      error: command.error,
      reply: command.reply,
      dismissReply: command.clear,
    },
  };
}
