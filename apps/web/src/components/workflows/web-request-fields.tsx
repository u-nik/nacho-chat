import { Plus, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { FormField } from "@/components/form/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  LIMITS,
  STEP_KEY_MAX_LENGTH,
  WEB_REQUEST_TEXT_INPUT_MAX_LENGTH,
  WEB_REQUEST_URL_INPUT_MAX_LENGTH,
} from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { outputVariable, problemAt, type Variable, variablesAt } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WebRequestStep } from "@/types";
import { InsertVariable } from "./insert-variable";
import type { StepContext } from "./step-context";

interface WebRequestFieldsProps {
  step: WebRequestStep;
  path: string;
  context: StepContext;
  onChange: (step: WebRequestStep) => void;
}

type Field = NonNullable<WebRequestStep["data"]>[number];

// "Send a web request": the address the signed call goes to, the data it carries, each value a text with placeholders,
// and the outputs read from the answer, which the steps after it use as `steps.<key>.<name>` (3.25).
export function WebRequestFields({ step, path, context, onChange }: WebRequestFieldsProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.webRequest;
  const { problems } = context;
  const data = step.data ?? [];
  const outputs = step.outputs ?? [];
  const variables = variablesAt(context.trigger, context.root, step.id);
  const dataLegend = useId();
  const outputsLegend = useId();
  const message = (code: FieldErrorCode | null, invalid: string, max: number) => {
    switch (code) {
      case null:
        return null;
      case "invalid":
        return invalid;
      case "too_long":
        return texts.tooLong({ max });
      default:
        return messages.fieldErrors[code];
    }
  };
  const urlError = problemAt(problems, `${path}.url`);
  const keyError = problemAt(problems, `${path}.key`);
  const dataError = problemAt(problems, `${path}.data`);
  const outputsError = problemAt(problems, `${path}.outputs`);
  const setData = (next: Field[]) => onChange({ ...step, data: next });
  const setOutputs = (next: string[]) => onChange({ ...step, outputs: next });
  const example = outputVariable(step.key === undefined || step.key === "" ? "ticket" : step.key, outputs[0] || "id");

  return (
    <div className="flex flex-col gap-6" data-testid="web-request-fields">
      <FormField
        label={texts.url}
        hint={texts.urlHint({ seconds: LIMITS.webRequestTimeoutSeconds })}
        error={
          urlError === "not_allowed"
            ? texts.urlNotAllowed
            : message(urlError, texts.urlInvalid, LIMITS.webRequestUrlLength)
        }
        errorCode={urlError}
        testId="step-url"
      >
        {(control) => (
          <Input
            {...control}
            type="url"
            inputMode="url"
            value={step.url ?? ""}
            onChange={(event) => onChange({ ...step, url: event.target.value })}
            maxLength={WEB_REQUEST_URL_INPUT_MAX_LENGTH}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://"
            data-testid="step-url"
          />
        )}
      </FormField>

      <fieldset aria-labelledby={dataLegend} className="flex min-w-0 flex-col gap-3" data-testid="step-data">
        <div className="flex flex-col gap-1">
          <p id={dataLegend} className="text-label">
            {texts.data}
          </p>
          <p className="text-caption text-muted">{texts.dataHint}</p>
        </div>
        {data.length === 0 ? (
          <p className="text-caption text-muted" data-testid="step-data-empty">
            {texts.dataEmpty}
          </p>
        ) : (
          <ol className="flex flex-col gap-3">
            {data.map((field, index) => (
              <DataRow
                // The rows have no IDs of their own; a row that is removed shifts those after it.
                key={index}
                field={field}
                position={index + 1}
                path={`${path}.data[${index}]`}
                context={context}
                variables={variables}
                onChange={(next) => setData(data.map((entry, at) => (at === index ? next : entry)))}
                onRemove={() => setData(data.filter((_, at) => at !== index))}
              />
            ))}
          </ol>
        )}
        {dataError !== null && (
          <p role="alert" className="text-caption text-danger" data-testid="step-data-error" data-code={dataError}>
            {dataError === "too_long"
              ? texts.dataFull({ max: LIMITS.webRequestDataKeys })
              : messages.fieldErrors[dataError]}
          </p>
        )}
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={data.length >= LIMITS.webRequestDataKeys}
            onClick={() => setData([...data, { key: "", text: "" }])}
            data-testid="step-data-add"
          >
            <Plus aria-hidden="true" />
            {texts.addData}
          </Button>
        </div>
      </fieldset>

      <fieldset aria-labelledby={outputsLegend} className="flex min-w-0 flex-col gap-3" data-testid="step-outputs">
        <div className="flex flex-col gap-1">
          <p id={outputsLegend} className="text-label">
            {texts.outputs}
          </p>
          <p className="text-caption text-muted">{texts.outputsHint}</p>
        </div>
        {outputs.length === 0 ? (
          <p className="text-caption text-muted" data-testid="step-outputs-empty">
            {texts.outputsEmpty}
          </p>
        ) : (
          <ol className="flex flex-col gap-3">
            {outputs.map((output, index) => {
              const error = problemAt(problems, `${path}.outputs[${index}]`);
              return (
                // The outputs are names without IDs of their own.
                <li key={index} className="flex items-end gap-2" data-testid="step-output" data-index={index}>
                  <div className="min-w-0 flex-1">
                    <FormField
                      label={texts.output({ position: index + 1 })}
                      error={message(error, texts.outputInvalid, LIMITS.webRequestOutputNameLength)}
                      errorCode={error}
                      testId="step-output"
                    >
                      {(control) => (
                        <Input
                          {...control}
                          value={output}
                          onChange={(event) =>
                            setOutputs(outputs.map((entry, at) => (at === index ? event.target.value : entry)))
                          }
                          maxLength={LIMITS.webRequestOutputNameLength * 2}
                          autoComplete="off"
                          spellCheck={false}
                          className="max-w-sm font-mono"
                          data-testid="step-output-name"
                        />
                      )}
                    </FormField>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={texts.removeOutput({ position: index + 1 })}
                    onClick={() => setOutputs(outputs.filter((_, at) => at !== index))}
                    data-testid="step-output-remove"
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ol>
        )}
        {outputsError !== null && (
          <p
            role="alert"
            className="text-caption text-danger"
            data-testid="step-outputs-error"
            data-code={outputsError}
          >
            {outputsError === "too_long"
              ? texts.outputsFull({ max: LIMITS.webRequestOutputs })
              : messages.fieldErrors[outputsError]}
          </p>
        )}
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={outputs.length >= LIMITS.webRequestOutputs}
            onClick={() => setOutputs([...outputs, ""])}
            data-testid="step-output-add"
          >
            <Plus aria-hidden="true" />
            {texts.addOutput}
          </Button>
        </div>
      </fieldset>

      <FormField
        label={texts.key}
        hint={texts.keyHint({ example })}
        error={message(keyError, texts.keyInvalid, STEP_KEY_MAX_LENGTH)}
        errorCode={keyError}
        testId="step-key"
      >
        {(control) => (
          <Input
            {...control}
            value={step.key ?? ""}
            onChange={(event) => onChange({ ...step, key: event.target.value })}
            maxLength={STEP_KEY_MAX_LENGTH * 2}
            autoComplete="off"
            spellCheck={false}
            className="max-w-sm font-mono"
            data-testid="step-key"
          />
        )}
      </FormField>
    </div>
  );
}

interface DataRowProps {
  field: Field;
  position: number;
  path: string;
  context: StepContext;
  variables: readonly Variable[];
  onChange: (field: Field) => void;
  onRemove: () => void;
}

// One field of the data: its key, its value with placeholders, "Insert variable" for the value, and removing it.
function DataRow({ field, position, path, context, variables, onChange, onRemove }: DataRowProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor.webRequest;
  const textRef = useRef<HTMLTextAreaElement>(null);
  const keyError = problemAt(context.problems, `${path}.key`);
  const textError = problemAt(context.problems, `${path}.text`);
  const message = (code: FieldErrorCode | null, invalid: string, max: number) =>
    code === null
      ? null
      : code === "invalid"
        ? invalid
        : code === "too_long"
          ? texts.tooLong({ max })
          : messages.fieldErrors[code];
  return (
    <li
      className="flex flex-col gap-3 rounded-surface border border-border p-3"
      data-testid="step-data-row"
      data-index={position - 1}
    >
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <FormField
            label={texts.dataKey({ position })}
            error={message(keyError, texts.dataKeyInvalid, LIMITS.webRequestDataKeyLength)}
            errorCode={keyError}
            testId="step-data-key"
          >
            {(control) => (
              <Input
                {...control}
                value={field.key}
                onChange={(event) => onChange({ ...field, key: event.target.value })}
                maxLength={LIMITS.webRequestDataKeyLength * 2}
                autoComplete="off"
                spellCheck={false}
                className="max-w-sm font-mono"
                data-testid="step-data-key"
              />
            )}
          </FormField>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={texts.removeData({ position })}
          onClick={onRemove}
          data-testid="step-data-remove"
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
      <FormField
        label={texts.dataText({ position })}
        error={message(textError, texts.dataTextInvalid, LIMITS.webRequestTextLength)}
        errorCode={textError}
        testId="step-data-text"
      >
        {(control) => (
          <Textarea
            {...control}
            ref={textRef}
            value={field.text}
            onChange={(event) => onChange({ ...field, text: event.target.value })}
            maxLength={WEB_REQUEST_TEXT_INPUT_MAX_LENGTH}
            rows={2}
            data-testid="step-data-text"
          />
        )}
      </FormField>
      <div>
        <InsertVariable
          field={textRef}
          text={field.text}
          onChange={(text) => onChange({ ...field, text })}
          variables={variables}
          trigger={context.trigger}
          root={context.root}
          testId="step-data"
        />
      </div>
    </li>
  );
}
