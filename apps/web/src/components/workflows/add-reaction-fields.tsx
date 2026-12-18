import { SmilePlus } from "lucide-react";
import { useId } from "react";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { problemAt, stepNotAllowed } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowStep } from "@/types";
import type { StepContext } from "./step-context";

type AddReactionStep = Extract<WorkflowStep, { type: "add_reaction" }>;

interface AddReactionFieldsProps {
  step: AddReactionStep;
  path: string;
  context: StepContext;
  onChange: (step: WorkflowStep) => void;
}

// "React to the message": the bot reacts with one emoji, from the emoji picker of reactions, to the message that started
// the run (specification 3.25). Only a trigger with a message has one; under another the step says so.
export function AddReactionFields({ step, path, context, onChange }: AddReactionFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.reaction;
  const legend = useId();
  const emoji = step.emoji ?? "";
  const emojiError = problemAt(context.problems, `${path}.emoji`);
  const typeError = problemAt(context.problems, `${path}.type`);
  const needsMessage = stepNotAllowed(step.type, context.trigger.kind) !== null;
  return (
    <fieldset aria-labelledby={legend} className="flex min-w-0 flex-col gap-2" data-testid="reaction-fields">
      <p id={legend} className="text-label">
        {texts.emoji}
      </p>
      <div className="flex items-center gap-3">
        {emoji === "" ? (
          <span className="text-caption text-muted" data-testid="reaction-emoji-none">
            {texts.noEmoji}
          </span>
        ) : (
          <span
            className="flex size-10 items-center justify-center rounded-control border border-border bg-surface-raised text-title"
            data-testid="reaction-emoji-value"
          >
            {emoji}
          </span>
        )}
        <EmojiPicker
          label={emoji === "" ? texts.chooseEmoji : texts.changeEmoji}
          variant="outline"
          onPick={(picked) => onChange({ ...step, emoji: picked })}
          testId="reaction-emoji-picker"
        >
          <SmilePlus aria-hidden="true" />
        </EmojiPicker>
      </div>
      <p className="text-caption text-muted">{texts.hint}</p>
      {(needsMessage || typeError !== null) && (
        <p
          role={typeError === null ? undefined : "alert"}
          className={typeError === null ? "text-caption text-muted" : "text-caption text-danger"}
          data-testid="reaction-needs-message"
          data-code={typeError ?? undefined}
        >
          {texts.needsMessage}
        </p>
      )}
      {emojiError !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="reaction-error" data-code={emojiError}>
          {emojiError === "required" ? messages.fieldErrors.required : texts.emojiInvalid}
        </p>
      )}
    </fieldset>
  );
}
