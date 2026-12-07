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

// Die Auswahlliste über dem Feld, solange an der Schreibmarke etwas steht, das sie öffnet.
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
  // Die Schreibmarke steht woanders, ohne dass sich der Text geändert hat.
  moveCaret: (caret: number | null) => void;
  setFocused: (focused: boolean) => void;
  submit: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  insertEmoji: (emoji: string) => void;
  // Die Dateien, die mit der nächsten Nachricht hinausgehen.
  attachments: Attachments;
  // Leeres und zu Langes geht nicht hinaus, und nichts, solange eine Datei noch hochlädt.
  canSend: boolean;
  // Ob die Person hier `@channel` und `@here` verwenden darf.
  broadcast: boolean;
  // Freie Zeichen, sobald die Grenze in Sicht ist; negativ: zu lang.
  remaining: number | null;
  suggestions: OpenSuggestions | null;
  command: {
    running: boolean;
    error: unknown;
    reply: CommandReply | null;
    dismissReply: () => void;
  };
}

// Das Eingabefeld einer Konversation oder eines Threads darin: der Entwurf (am Gerät, je Account und Feld), die Auswahllisten und das Absenden. Im Feld stehen Namen; hinaus gehen die Kennungen dahinter.
export function useComposer(space: Space, conversation: Conversation, threadRootId: string | null): Composer {
  const account = useSignedInAccount();
  const spaceId = space.id;
  const conversationId = conversation.id;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const place: DraftPlace = threadRootId === null ? conversationId : { conversationId, threadRootId };
  const [draft, setDraft] = useState<Draft>(() => readDraft(account.id, place));
  const { text, picks } = draft;
  // Wo die Schreibmarke steht; null, solange etwas markiert ist oder das Feld den Fokus nicht hat.
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  // Der Text, zu dem die Person die Liste mit Escape geschlossen hat: Sie bleibt zu, bis er sich ändert.
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // Nach dem Einsetzen steht die Schreibmarke hinter dem Eingesetzten; setzen lässt sie sich erst, wenn der neue Text im Feld steht.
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
  // Die Liste sagt, welcher Command Kennungen in seinen Argumenten erwartet; gebraucht wird sie, sobald einer im Feld steht.
  const listWanted = storedText(text).startsWith("/");
  const commandList = useQuery({ ...commandQueries.list(spaceId), enabled: listWanted });
  const commands = commandList.data?.items;
  // Ob auf die Liste noch zu warten lohnt: solange sie fehlt und ihr Abruf nicht gescheitert ist. Ohne Netz ruht er; auch dann kommt sie noch.
  const listPending = listWanted && commandList.isPending && commandList.failureCount === 0;
  // Ein Command, der abgeschickt wurde, bevor die Liste da war: Er geht hinaus, sobald feststeht, ob seine Argumente Kennungen tragen. Bis dahin gilt er als unterwegs. Wer die Konversation vorher verlässt, findet ihn als Entwurf wieder.
  const [queued, setQueued] = useState(false);

  // Was der Server bekäme: Daran misst sich, ob der Text hinausgehen darf. Eine Kennung ist länger als der Name, für den sie steht.
  const body = useMemo(
    () => encodeMentions(storedText(text), usedPicks(text, picks), broadcast),
    [text, picks, broadcast],
  );
  const running = command.running || queued;
  // Ein Command trägt keine Dateien: Sie bleiben am Feld und halten ihn nicht auf.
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

  // Wer per Tastatur hierher gewechselt ist, schreibt hier weiter. Gemeint ist das Feld der Konversation, nicht das eines Threads.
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
    // Was unterwegs ist, ändert auch die Emoji-Auswahl nicht mehr.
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

  // Der Text bleibt stehen, bis der Server den Command angenommen hat. Kam die Liste nicht, entscheidet der Server, was die Argumente bedeuten.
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
      // Die Auswahl bleibt gemerkt, bis der Text hinausgeht oder das Feld leer ist: Wer einen Namen ausschneidet und woanders einfügt, erwähnt weiter. Was davon beim Senden im Text steht, entscheidet `usedPicks`.
      store({ text: next, picks: next === "" ? [] : picks });
      if (next !== text) {
        command.forget();
      }
    },
    moveCaret: setCaret,
    setFocused,
    submit,
    onKeyDown: (event) => {
      // Solange eine Eingabemethode (IME) ein Zeichen zusammensetzt, gehören ihr alle Tasten, auch die der Auswahlliste.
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
          // Ein Command, der schon ganz dasteht, läuft mit Enter, statt noch einmal eingesetzt zu werden.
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
