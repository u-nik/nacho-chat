import { Plus, SmilePlus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { SettingSwitch } from "@/components/form/setting-switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { LIMITS, TRIGGER_KEYWORD_INPUT_MAX_LENGTH, TRIGGER_VARIABLE_KEY_INPUT_MAX_LENGTH } from "@/constants/limits";
import { TRIGGER_VARIABLE_TYPES } from "@/constants/workflows";
import type { FieldErrorCode } from "@/lib/api/errors";
import { type FieldProblem, newTriggerVariable, problemAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

interface TriggerFieldsProps {
  trigger: WorkflowTrigger;
  problems: readonly FieldProblem[];
  onChange: (trigger: WorkflowTrigger) => void;
}

// What a trigger takes beyond its kind: the keywords of a message, as a list of entries, with the switch for replies;
// the emoji of a reaction, from the emoji picker; the variables a call of a webhook hands over, as a table (specification
// 3.25).
export function TriggerFields({ trigger, problems, onChange }: TriggerFieldsProps) {
  switch (trigger.kind) {
    case "message_posted":
      return <KeywordFields trigger={trigger} problems={problems} onChange={onChange} />;
    case "reaction_added":
      return <EmojiField trigger={trigger} problems={problems} onChange={onChange} />;
    case "webhook":
      return <VariableFields trigger={trigger} problems={problems} onChange={onChange} />;
    case "manual":
    case "member_joined":
      return null;
  }
}

type MessagePosted = Extract<WorkflowTrigger, { kind: "message_posted" }>;
type ReactionAdded = Extract<WorkflowTrigger, { kind: "reaction_added" }>;
type Webhook = Extract<WorkflowTrigger, { kind: "webhook" }>;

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

// The variables of a webhook, one row each: its key, its type and whether a call must hand it over. Like keywords, the
// rows have no identity of their own; the server names them by their place.
function VariableFields({
  trigger,
  problems,
  onChange,
}: {
  trigger: Webhook;
  problems: readonly FieldProblem[];
  onChange: (trigger: WorkflowTrigger) => void;
}) {
  const messages = useMessages();
  const texts = messages.workflows.editor.trigger;
  const legend = useId();
  const hint = useId();
  const keys = useRef<(HTMLInputElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  const [focusAt, setFocusAt] = useState<number | "add" | null>(null);
  const variables = trigger.variables;
  const full = variables.length >= LIMITS.triggerVariables;

  useEffect(() => {
    if (focusAt === null) {
      return;
    }
    if (focusAt === "add") {
      addButton.current?.focus();
    } else {
      keys.current[focusAt]?.focus();
    }
    setFocusAt(null);
  }, [focusAt]);

  const setVariables = (next: Webhook["variables"]) => onChange({ ...trigger, variables: next });
  const change = (index: number, patch: Partial<Webhook["variables"][number]>) =>
    setVariables(variables.map((variable, at) => (at === index ? { ...variable, ...patch } : variable)));
  const listError = problemAt(problems, "trigger.variables");
  const keyError = (code: FieldErrorCode | null) =>
    code === null
      ? null
      : code === "too_long"
        ? texts.keyTooLong(LIMITS.triggerVariableKeyLength)
        : code === "invalid"
          ? texts.keyInvalid
          : messages.fieldErrors[code];

  return (
    <fieldset
      aria-labelledby={legend}
      aria-describedby={hint}
      className="flex min-w-0 flex-col gap-2"
      data-testid="trigger-variables"
    >
      <p id={legend} className="text-label">
        {texts.variables}
      </p>
      <p id={hint} className="text-caption text-muted">
        {texts.variablesHint(LIMITS.triggerVariables, LIMITS.triggerVariableKeyLength)}
      </p>
      {variables.length === 0 ? (
        <p className="text-caption text-muted" data-testid="trigger-variables-empty">
          {texts.noVariables}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {/* The heads of the columns, for the eye; each control carries its own label. */}
          <div
            aria-hidden="true"
            className="hidden grid-cols-[minmax(0,1fr)_minmax(0,16rem)_5rem_2.5rem] gap-2 text-caption text-muted sm:grid"
          >
            <span>{texts.key}</span>
            <span>{texts.type}</span>
            <span>{texts.required}</span>
          </div>
          <ul className="flex flex-col gap-3 sm:gap-2">
            {variables.map((variable, index) => {
              const position = index + 1;
              const code = problemAt(problems, `trigger.variables[${index}].key`);
              const error = keyError(code);
              const typeCode = problemAt(problems, `trigger.variables[${index}].type`);
              const errorId = `${legend}-${index}-error`;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the place is what the server names a variable by
                <li key={index} className="flex flex-col gap-1" data-testid="trigger-variable">
                  <div className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)_5rem_2.5rem]">
                    <Input
                      ref={(element) => {
                        keys.current[index] = element;
                      }}
                      aria-label={texts.keyOf(position)}
                      aria-invalid={error === null ? undefined : true}
                      aria-describedby={error === null ? undefined : errorId}
                      value={variable.key}
                      onChange={(event) => change(index, { key: event.target.value })}
                      maxLength={TRIGGER_VARIABLE_KEY_INPUT_MAX_LENGTH}
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                      data-testid="trigger-variable-key"
                    />
                    <div className="order-last col-span-2 sm:order-none sm:col-span-1">
                      <NativeSelect
                        aria-label={texts.typeOf(position)}
                        aria-invalid={typeCode === null ? undefined : true}
                        value={variable.type}
                        onChange={(event) => {
                          const type = TRIGGER_VARIABLE_TYPES.find((candidate) => candidate === event.target.value);
                          if (type !== undefined) {
                            change(index, { type });
                          }
                        }}
                        data-testid="trigger-variable-type"
                      >
                        {TRIGGER_VARIABLE_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {texts.types[type]}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <div className="order-last flex items-center gap-2 sm:order-none">
                      <Switch
                        aria-label={texts.requiredOf(position)}
                        checked={variable.required}
                        onCheckedChange={(checked) => change(index, { required: checked })}
                        data-testid="trigger-variable-required"
                      />
                      <span aria-hidden="true" className="text-caption text-muted sm:hidden">
                        {texts.required}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={texts.removeVariable(position)}
                      title={texts.removeVariable(position)}
                      onClick={() => {
                        setVariables(variables.filter((_, at) => at !== index));
                        setFocusAt(variables.length === 1 ? "add" : Math.min(index, variables.length - 2));
                      }}
                      data-testid="trigger-variable-remove"
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                  {error !== null && (
                    <p
                      id={errorId}
                      role="alert"
                      className="text-caption text-danger"
                      data-testid="trigger-variable-error"
                      data-code={code ?? undefined}
                    >
                      {error}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {listError !== null && (
        <p
          role="alert"
          className="text-caption text-danger"
          data-testid="trigger-variables-error"
          data-code={listError}
        >
          {texts.variablesFull(LIMITS.triggerVariables)}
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
            setVariables([...variables, newTriggerVariable()]);
            setFocusAt(variables.length);
          }}
          data-testid="trigger-variable-add"
        >
          <Plus aria-hidden="true" />
          {texts.addVariable}
        </Button>
      </div>
    </fieldset>
  );
}
