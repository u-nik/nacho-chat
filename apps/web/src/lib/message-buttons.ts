import type { Schema } from "../types/schema.ts";

// Buttons on a message (specification 3.7): who may choose, and what the buttons came to. The server decides; this
// only says what the message shows.

type MessageActions = Schema<"MessageActions">;
type MessageButton = Schema<"MessageButton">;
type ButtonStyle = Schema<"ButtonStyle">;
type MemberRef = Schema<"MemberRef">;

// Whether the person may choose: everybody in the conversation, or one of the members the message names. Whoever reads
// the message belongs to the conversation; the server checks the rest again.
export function mayChoose(actions: Pick<MessageActions, "choosers">, memberId: string): boolean {
  return actions.choosers.everyone || actions.choosers.members.some((member) => member.id === memberId);
}

// What the buttons came to, as the message shows it in their place. A decision names its button, null if the message
// no longer carries it.
export type ButtonsOutcome =
  | { state: "open" }
  | { state: "decided"; member: MemberRef; button: MessageButton | null }
  | { state: "expired" }
  | { state: "closed" };

export function buttonsOutcome(actions: MessageActions): ButtonsOutcome {
  switch (actions.state) {
    case "open":
      return { state: "open" };
    case "decided":
      // A decision without its choice cannot be shown as one: it is a choice nobody may make any more.
      return actions.choice === null
        ? { state: "closed" }
        : {
            state: "decided",
            member: actions.choice.member,
            button: actions.buttons.find((button) => button.id === actions.choice?.buttonId) ?? null,
          };
    case "expired":
      return { state: "expired" };
    case "closed":
      return { state: "closed" };
  }
}

// The variant of the Button primitive that gives a look (DESIGN.md, Buttons in a message).
export const BUTTON_VARIANTS: Readonly<Record<ButtonStyle, "secondary" | "primary" | "danger">> = {
  plain: "secondary",
  primary: "primary",
  danger: "danger",
};
