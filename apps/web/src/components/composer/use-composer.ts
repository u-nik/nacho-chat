import { type KeyboardEvent, type RefObject, useRef, useState } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { bodyProblem, isSubmitKey, remainingNearLimit } from "@/lib/composer";
import { readDraft, writeDraft } from "@/lib/message-drafts";
import { storedText } from "@/lib/text";
import { useAutosize } from "./use-autosize";
import { useSendMessage } from "./use-send-message";

interface Composer {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  change: (text: string) => void;
  submit: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  // Leeres und zu Langes geht nicht hinaus.
  canSend: boolean;
  // Freie Zeichen, sobald die Grenze in Sicht ist; negativ: zu lang.
  remaining: number | null;
}

// Das Eingabefeld einer Konversation: der Entwurf (am Gerät, je Account und Konversation) und das Absenden.
export function useComposer(spaceId: string, conversationId: string): Composer {
  const account = useSignedInAccount();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => readDraft(account.id, conversationId));
  const { send } = useSendMessage(spaceId, conversationId);
  const canSend = bodyProblem(text) === null;
  useAutosize(inputRef);

  const change = (next: string) => {
    setText(next);
    writeDraft(account.id, conversationId, next);
  };

  const submit = () => {
    if (canSend) {
      send(storedText(text));
      change("");
    }
  };

  return {
    inputRef,
    text,
    change,
    submit,
    onKeyDown: (event) => {
      if (isSubmitKey(event.nativeEvent)) {
        event.preventDefault();
        submit();
      }
    },
    canSend,
    remaining: remainingNearLimit(text),
  };
}
