import { Plus, SmilePlus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { SettingSwitch } from "@/components/form/setting-switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LIMITS, TRIGGER_KEYWORD_INPUT_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { type FieldProblem, problemAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

interface TriggerFieldsProps {
  trigger: WorkflowTrigger;
  problems: readonly FieldProblem[];
  onChange: (trigger: WorkflowTrigger) => void;
}

// What a trigger takes beyond its kind: the keywords of a message, as a list of entries, with the switch for replies,
// and the emoji of a reaction, from the emoji picker (specification 3.25).
export function TriggerFields({ trigger, problems, onChange }: TriggerFieldsProps) {
  switch (trigger.kind) {
    case "message_posted":
      return <KeywordFields trigger={trigger} problems={problems} onChange={onChange} />;
    case "reaction_added":
      return <EmojiField trigger={trigger} problems={problems} onChange={onChange} />;
    case "manual":
    case "member_joined":
      return null;
  }
}

type MessagePosted = Extract<WorkflowTrigger, { kind: "message_posted" }>;
type ReactionAdded = Extract<WorkflowTrigger, { kind: "reaction_added" }>;

function KeywordFields({
  trigger,
  problems,
  onChange,
}: {
  trigger: MessagePosted;
  problems: readonly FieldProblem[];
  onChange: (trigger: WorkflowTrigger) => void;
}) {
  const messages = useMessages();
  const texts = messages.workflows.editor.trigger;
  const legend = useId();
  const hint = useId();
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  // Where focus goes once the list has its new entries: an entry by its place, or the button that adds one.
  const [focusAt, setFocusAt] = useState<number | "add" | null>(null);
  const keywords = trigger.keywords;
  const full = keywords.length >= LIMITS.triggerKeywords;

  useEffect(() => {
    if (focusAt === null) {
      return;
    }
    if (focusAt === "add") {
      addButton.current?.focus();
    } else {
      inputs.current[focusAt]?.focus();
    }
    setFocusAt(null);
  }, [focusAt]);

  const setKeywords = (next: string[]) => onChange({ ...trigger, keywords: next });
  const listError = problemAt(problems, "trigger.keywords");
  const entryError = (code: FieldErrorCode | null) =>
    code === null
      ? null
      : code === "too_long"
        ? texts.keywordTooLong(LIMITS.triggerKeywordLength)
        : code === "required"
          ? messages.fieldErrors.required
          : messages.fieldErrors[code];

  return (
    <div className="flex flex-col gap-4" data-testid="trigger-keywords">
      <fieldset aria-labelledby={legend} aria-describedby={hint} className="flex min-w-0 flex-col gap-2">
        <p id={legend} className="text-label">
          {texts.keywords}
        </p>
        <p id={hint} className="text-caption text-muted">
          {texts.keywordsHint(LIMITS.triggerKeywords, LIMITS.triggerKeywordLength)}
        </p>
        {keywords.length === 0 ? (
          <p className="text-caption text-muted" data-testid="trigger-keywords-empty">
            {texts.noKeywords}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {keywords.map((keyword, index) => {
              const code = problemAt(problems, `trigger.keywords[${index}]`);
              const error = entryError(code);
              const errorId = `${legend}-${index}-error`;
              return (
                // The entries have no identity of their own; their place is what the server names them by.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                <li key={index} className="flex flex-col gap-1" data-testid="trigger-keyword">
                  <div className="flex max-w-sm items-center gap-2">
                    <Input
                      ref={(element) => {
                        inputs.current[index] = element;
                      }}
                      aria-label={texts.keyword(index + 1)}
                      aria-invalid={error === null ? undefined : true}
                      aria-describedby={error === null ? undefined : errorId}
                      value={keyword}
                      onChange={(event) =>
                        setKeywords(keywords.map((entry, at) => (at === index ? event.target.value : entry)))
                      }
                      maxLength={TRIGGER_KEYWORD_INPUT_MAX_LENGTH}
                      autoComplete="off"
                      data-testid="trigger-keyword-input"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={texts.removeKeyword(index + 1)}
                      title={texts.removeKeyword(index + 1)}
                      onClick={() => {
                        setKeywords(keywords.filter((_, at) => at !== index));
                        // The next entry takes its place; without one, the previous, and without any, "Add".
                        setFocusAt(keywords.length === 1 ? "add" : Math.min(index, keywords.length - 2));
                      }}
                      data-testid="trigger-keyword-remove"
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                  {error !== null && (
                    <p
                      id={errorId}
                      role="alert"
                      className="text-caption text-danger"
                      data-testid="trigger-keyword-error"
                      data-code={code ?? undefined}
                    >
                      {error}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {listError !== null && (
          <p
            role="alert"
            className="text-caption text-danger"
            data-testid="trigger-keywords-error"
            data-code={listError}
          >
            {listError === "too_long" ? texts.keywordsFull(LIMITS.triggerKeywords) : texts.keywordsRequired}
          </p>
        )}
        <div>
          <Button
            ref={addButton}
            type="button"
            variant="secondary"
            size="sm"
            disabled={full}
            onClick={() => {
              setKeywords([...keywords, ""]);
              setFocusAt(keywords.length);
            }}
            data-testid="trigger-keyword-add"
          >
            <Plus aria-hidden="true" />
            {texts.addKeyword}
          </Button>
        </div>
      </fieldset>
      <ul className="rounded-surface border border-border">
        <SettingSwitch
          label={texts.includeReplies}
          hint={texts.includeRepliesHint}
          checked={trigger.includeReplies}
          onCheckedChange={(checked) => onChange({ ...trigger, includeReplies: checked })}
          testId="trigger-include-replies"
        />
      </ul>
    </div>
  );
}

function EmojiField({
  trigger,
  problems,
  onChange,
}: {
  trigger: ReactionAdded;
  problems: readonly FieldProblem[];
  onChange: (trigger: WorkflowTrigger) => void;
}) {
  const messages = useMessages();
  const texts = messages.workflows.editor.trigger;
  const legend = useId();
  const code = problemAt(problems, "trigger.emoji");
  const error = code === null ? null : code === "required" ? messages.fieldErrors.required : texts.emojiInvalid;
  const emoji = trigger.emoji;
  return (
    <fieldset aria-labelledby={legend} className="flex min-w-0 flex-col gap-2" data-testid="trigger-emoji">
      <p id={legend} className="text-label">
        {texts.emoji}
      </p>
      <div className="flex items-center gap-3">
        {emoji === "" ? (
          <span className="text-caption text-muted" data-testid="trigger-emoji-none">
            {texts.noEmoji}
          </span>
        ) : (
          <span
            className="flex size-10 items-center justify-center rounded-control border border-border bg-surface-raised text-title"
            data-testid="trigger-emoji-value"
          >
            {emoji}
          </span>
        )}
        <EmojiPicker
          label={emoji === "" ? texts.chooseEmoji : texts.changeEmoji}
          variant="outline"
          onPick={(picked) => onChange({ ...trigger, emoji: picked })}
          testId="trigger-emoji-picker"
        >
          <SmilePlus aria-hidden="true" />
        </EmojiPicker>
      </div>
      <p className="text-caption text-muted">{texts.emojiHint}</p>
      {error !== null && (
        <p
          role="alert"
          className="text-caption text-danger"
          data-testid="trigger-emoji-error"
          data-code={code ?? undefined}
        >
          {error}
        </p>
      )}
    </fieldset>
  );
}
