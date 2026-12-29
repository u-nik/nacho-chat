import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { downloadUrl } from "@/lib/files";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

// The way to a file on the device, from its address. A new tab: if the API answers with an error instead of the file, the
// application stays where it is.
export function DownloadLink({ name, url }: { name: string; url: string }) {
  const texts = useMessages();
  return (
    <a
      href={downloadUrl(url)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${texts.files.download({ name })} ${texts.message.newTab}`}
      title={texts.files.download({ name })}
      className={cn(buttonVariants({ variant: "secondary", size: "icon" }), "shrink-0")}
      data-testid="attachment-download"
    >
      <Download aria-hidden="true" />
    </a>
  );
}
