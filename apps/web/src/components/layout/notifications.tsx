import { Toaster } from "@/components/ui/sonner";
import { useMessages } from "@/messages";

// The area for toasts; its label follows the language of the interface.
export function Notifications() {
  const messages = useMessages();
  return <Toaster containerAriaLabel={messages.notifications.region} />;
}
