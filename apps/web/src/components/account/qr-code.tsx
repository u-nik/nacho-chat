import { useEffect, useState } from "react";
import type { QrOutline } from "@/lib/qr";
import { useMessages } from "@/messages";

interface QrCodeProps {
  text: string;
  // What the code holds, for screen readers.
  label: string;
}

// A QR code, dark on light in every scheme. The encoder loads only where a code is shown.
export function QrCode({ text, label }: QrCodeProps) {
  const messages = useMessages();
  const [outline, setOutline] = useState<QrOutline | "pending" | "failed">("pending");

  useEffect(() => {
    let cancelled = false;
    import("@/lib/qr").then(
      (module) => {
        if (!cancelled) {
          setOutline(module.qrOutline(text));
        }
      },
      () => {
        if (!cancelled) {
          setOutline("failed");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [text]);

  if (outline === "failed") {
    return (
      <p role="alert" className="text-caption text-danger" data-testid="qr-code-failed">
        {messages.profile.security.setup.qrFailed}
      </p>
    );
  }
  if (outline === "pending") {
    return (
      <div role="status" className="size-48 rounded-control bg-surface-raised" data-testid="qr-code-pending">
        <span className="sr-only">{messages.loading}</span>
      </div>
    );
  }
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${outline.size} ${outline.size}`}
      shapeRendering="crispEdges"
      className="size-48 rounded-control bg-qr-light"
      data-testid="qr-code"
    >
      <path d={outline.path} className="fill-qr-dark" />
    </svg>
  );
}
