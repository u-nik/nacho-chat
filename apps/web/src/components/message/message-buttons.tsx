import { Ban, CircleCheck, Clock, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { keepFocusIn } from "@/lib/focus";
import { memberLabel } from "@/lib/members";
import { BUTTON_VARIANTS, buttonsOutcome, mayChoose } from "@/lib/message-buttons";
import { type Messages, useMessages } from "@/messages";
import type { Message, MessageActions, Space } from "@/types";
import { useMessageButtons } from "./use-message-buttons";

interface MessageButtonsProps {
  message: Message;
  actions: MessageActions;
  space: Space;
  // In an archived channel nobody chooses.
  archived: boolean;
}

// What stands in place of the buttons once they are no longer open; null while they are.
function outcomeText(actions: MessageActions, texts: Messages): string | null {
  const outcome = buttonsOutcome(actions);
  switch (outcome.state) {
    case "open":
      return null;
    case "decided": {
      const name = memberLabel(outcome.member, texts.members.deletedAccount);
      return outcome.button === null
        ? texts.messageButtons.choseGone(name)
        : texts.messageButtons.chose(name, outcome.button.label);
    }
    case "expired":
      return texts.messageButtons.expired;
    case "closed":
      return texts.messageButtons.closed;
  }
}

const OUTCOME_ICONS = { decided: CircleCheck, expired: Clock, closed: Ban } as const;

// The buttons of a message below its text (specification 3.7), as real buttons in the order of the message. Whoever may
// choose sees them enabled; everybody else disabled, with a line that says who may. A click shows the button busy until
// the server answers. Once decided, expired or closed, a line stands in their place, and screen readers hear it if it
// changes while the message is shown.
export function MessageButtons({ message, actions, space, archived }: MessageButtonsProps) {
  const texts = useMessages();
  const words = texts.messageButtons;
  const allowed = mayChoose(actions, space.membership.memberId);
  const { choosing, choose } = useMessageButtons(space.id, message);
  const outcome = outcomeText(actions, texts);
  const areaRef = useRef<HTMLFieldSetElement>(null);
  const [announced, setAnnounced] = useState<{ id: number; text: string } | null>(null);
  const shownState = useRef(actions.state);

  // The chosen button gives way to the line: focus stays in the message instead of falling to the start of the page.
  useEffect(() => {
    const area = areaRef.current;
    return area === null ? undefined : keepFocusIn(area);
  }, []);

  useEffect(() => {
    if (shownState.current === actions.state) {
      return;
    }
    shownState.current = actions.state;
    if (outcome !== null) {
      setAnnounced((before) => ({ id: (before?.id ?? 0) + 1, text: outcome }));
    }
  }, [actions.state, outcome]);

  const choosers = actions.choosers.members.map((member) => memberLabel(member, texts.members.deletedAccount));
  const Icon = actions.state === "open" ? null : OUTCOME_ICONS[actions.state];
  return (
    <fieldset
      ref={areaRef}
      tabIndex={-1}
      aria-label={words.label}
      className="flex min-w-0 flex-col items-start gap-2 py-1"
      data-testid="message-buttons"
      data-state={actions.state}
      data-may-choose={allowed}
    >
      {outcome === null ? (
        <>
          <div className="flex max-w-full flex-wrap gap-2">
            {actions.buttons.map((button) => {
              const busy = choosing === button.id;
              return (
                <Button
                  key={button.id}
                  variant={BUTTON_VARIANTS[button.style]}
                  size="sm"
                  // The busy button keeps focus: a disabled one would lose it. A second click asks nothing.
                  disabled={!allowed || archived || (choosing !== null && !busy)}
                  aria-disabled={busy || undefined}
                  aria-busy={busy || undefined}
                  className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-center"
                  onClick={() => choose(button.id)}
                  data-testid="message-button"
                  data-button-id={button.id}
                  data-style={button.style}
                  data-busy={busy}
                >
                  {busy && <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />}
                  {button.label}
                </Button>
              );
            })}
          </div>
          {!allowed && (
            <p className="text-caption text-muted" data-testid="message-buttons-choosers">
              {choosers.length === 0 ? words.onlyNamed : words.onlyChoosers(choosers)}
            </p>
          )}
        </>
      ) : (
        <p
          className="flex items-center gap-2 text-caption data-[state=closed]:text-muted data-[state=expired]:text-muted"
          data-testid="message-buttons-outcome"
          data-state={actions.state}
        >
          {Icon !== null && <Icon aria-hidden="true" className="size-4 shrink-0" />}
          {outcome}
        </p>
      )}
      <div aria-live="polite" className="sr-only" data-testid="message-buttons-announcer">
        {announced !== null && <p key={announced.id}>{announced.text}</p>}
      </div>
    </fieldset>
  );
}
