import { Copy, Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { saveFile } from "@/lib/download";
import { useMessages } from "@/messages";

interface RecoveryCodesProps {
  codes: readonly string[];
  // The codes are copied or downloaded: closing the dialog no longer asks first.
  onSaved: () => void;
  onDone: () => void;
}

// The recovery codes just made. Only the answer that made them carries them; the server keeps their hashes alone.
export function RecoveryCodes({ codes, onSaved, onDone }: RecoveryCodesProps) {
  const texts = useMessages().profile.security.recovery;
  const text = `${codes.join("\n")}\n`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      onSaved();
      toast.success(texts.copied, { testId: "toast-recovery-codes-copied" });
    } catch {
      toast.error(texts.copyFailed, { testId: "toast-recovery-codes-copy-failed" });
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="recovery-codes">
      <h3 className="text-label">{texts.title}</h3>
      <p>{texts.text}</p>
      <ul
        aria-label={texts.list}
        className="grid grid-cols-2 gap-2 rounded-control border border-border bg-surface-raised p-3 font-mono text-code"
      >
        {codes.map((code) => (
          <li key={code} data-testid="recovery-code">
            {code}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={copy} data-testid="recovery-codes-copy">
          <Copy aria-hidden="true" />
          {texts.copy}
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            saveFile(new Blob([text], { type: "text/plain" }), texts.fileName);
            onSaved();
          }}
          data-testid="recovery-codes-download"
        >
          <Download aria-hidden="true" />
          {texts.download}
        </Button>
      </div>
      <DialogFooter>
        <Button onClick={onDone} data-testid="recovery-codes-done">
          {texts.done}
        </Button>
      </DialogFooter>
    </div>
  );
}
