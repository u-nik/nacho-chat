import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { SpaceDomain } from "@/types";

// The TXT record that proves a domain, as the owner enters it at whoever runs the DNS: name and value, each to copy.
export function DomainRecord({ record }: { record: SpaceDomain["record"] }) {
  const texts = useMessages().settings.domains.record;

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(done, { testId: "toast-record-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains.
      toast.error(texts.copyFailed, { testId: "toast-record-copy-failed" });
    }
  };

  const parts = [
    { key: "name", label: texts.name, text: record.name, copy: texts.copyName, copied: texts.nameCopied },
    { key: "value", label: texts.value, text: record.value, copy: texts.copyValue, copied: texts.valueCopied },
  ];
  return (
    <dl className="flex flex-col gap-1 rounded-control bg-surface-raised px-3 py-2" data-testid="domain-record">
      <div className="flex min-h-8 items-center gap-3">
        <dt className="w-12 shrink-0 text-caption text-muted">{texts.type}</dt>
        <dd className="font-mono text-code">{record.type}</dd>
      </div>
      {parts.map((part) => (
        <div key={part.key} className="flex min-h-8 items-center gap-3">
          <dt className="w-12 shrink-0 text-caption text-muted">{part.label}</dt>
          <dd className="flex min-w-0 flex-1 items-center gap-2">
            <span className="min-w-0 flex-1 font-mono text-code break-all" data-testid={`domain-record-${part.key}`}>
              {part.text}
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={part.copy}
              title={part.copy}
              onClick={() => void copy(part.text, part.copied)}
              data-testid={`domain-copy-${part.key}`}
            >
              <Copy aria-hidden="true" />
            </Button>
          </dd>
        </div>
      ))}
    </dl>
  );
}
