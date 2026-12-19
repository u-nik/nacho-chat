import { curlExample } from "@/lib/webhooks";
import { useMessages } from "@/messages";
import { AddressNotice } from "./address-notice";

interface CreatedWebhookProps {
  url: string;
  onCopied: () => void;
  onDone: () => void;
}

// The address of a webhook just created or given a new one, with a call to try it. It is only in that answer and
// cannot be fetched afterwards.
export function CreatedWebhook({ url, onCopied, onDone }: CreatedWebhookProps) {
  const texts = useMessages().webhooks.created;
  return (
    <AddressNotice
      url={url}
      example={curlExample(url, texts.exampleText)}
      texts={texts}
      testId="created-webhook"
      toastId="webhook"
      onCopied={onCopied}
      onDone={onDone}
    />
  );
}
