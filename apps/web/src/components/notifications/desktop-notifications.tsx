import { Notice } from "@/components/layout/notice";
import { useMessages } from "@/messages";

// In the desktop app, the app shows the notifications, not a browser: whether it may is up to the system's settings,
// and there is nothing to allow here (docs/specification.md 3.14).
export function DesktopNotifications() {
  const messages = useMessages();
  return <Notice testId="desktop-notifications">{messages.notify.desktop.access}</Notice>;
}
