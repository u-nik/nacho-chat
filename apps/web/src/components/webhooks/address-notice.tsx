import { Copy } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface AddressNoticeTexts {
  title: string;
  warning: string;
  label: string;
  copy: string;
  copied: string;
  copyFailed: string;
  example: string;
  exampleHint: string;
  copyExample: string;
  exampleCopied: string;
  done: string;
}

interface AddressNoticeProps {
  // The address with its secret, which is in no other answer.
  url: string;
  // A call to try it with, ready for a terminal.
  example: string;
  texts: AddressNoticeTexts;
  testId: string;
  // The toasts are `toast-<toastId>-copied` and `toast-<toastId>-copy-failed`.
  toastId: string;
  // As long as the address is neither copied nor confirmed, the page does not reload by itself (`data-unsaved`).
  unconfirmed?: boolean;
  // The notice takes the place of what had the focus: then the focus moves to the address, ready to copy.
  focusOnShow?: boolean;
  onCopied: () => void;
  onDone: () => void;
}

// An address whose secret is the credential, shown once right after it was created or replaced, with a call to try it:
// that of an incoming webhook (3.23) and that of a workflow started from a webhook (3.25).
export function AddressNotice({
  url,
  example,
  texts,
  testId,
  toastId,
  unconfirmed = false,
  focusOnShow = false,
  onCopied,
  onDone,
}: AddressNoticeProps) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  // A copy that finishes after "Done" confirms nothing more: the address it copied is gone, and another one may stand in
  // its place by then.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  useEffect(() => {
    if (focusOnShow) {
      input.current?.focus();
    }
  }, [focusOnShow]);

  const copy = async (value: string, copied: string) => {
    try {
      await navigator.clipboard.writeText(value);
      if (shown.current) {
        onCopied();
      }
      toast.success(copied, { testId: `toast-${toastId}-copied` });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the address is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: `toast-${toastId}-copy-failed` });
    }
  };

  return (
    <Notice
      tone="warning"
      role="status"
      title={texts.title}
      testId={testId}
      actions={
        <Button variant="secondary" size="sm" onClick={onDone} data-testid={`${testId}-done`}>
          {texts.done}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-unsaved={unconfirmed ? "" : undefined}>
        <p>{texts.warning}</p>
        <Label htmlFor={id} className="sr-only">
          {texts.label}
        </Label>
        <div className="flex flex-wrap gap-2">
          <Input
            ref={input}
            id={id}
            readOnly
            value={url}
            onFocus={(event) => event.target.select()}
            className="min-w-0 flex-1 font-mono text-code"
            data-testid={`${testId}-url`}
          />
          <Button onClick={() => void copy(url, texts.copied)} data-testid={`${testId}-copy`}>
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-label">{texts.example}</p>
          <pre
            className="overflow-x-auto rounded-control border border-border bg-surface p-3 font-mono text-code"
            data-testid={`${testId}-example`}
          >
            <code>{example}</code>
          </pre>
          <p className="text-caption text-muted">{texts.exampleHint}</p>
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void copy(example, texts.exampleCopied)}
              data-testid={`${testId}-copy-example`}
            >
              <Copy aria-hidden="true" />
              {texts.copyExample}
            </Button>
          </div>
        </div>
      </div>
    </Notice>
  );
}
