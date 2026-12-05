import { Toaster } from "@/components/ui/sonner";
import { useMessages } from "@/messages";

// Die Fläche für Toasts; ihre Beschriftung folgt der Sprache der Oberfläche.
export function Notifications() {
  const messages = useMessages();
  return <Toaster containerAriaLabel={messages.notifications.region} />;
}
