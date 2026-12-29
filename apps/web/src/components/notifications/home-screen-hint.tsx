import { useInstallWay } from "@/components/account/use-install-way";
import { Notice } from "@/components/layout/notice";
import { publicConfig } from "@/lib/public-config";
import { useMessages } from "@/messages";

// On iPhone and iPad, only the app on the Home Screen gets notifications, and only Safari's share menu puts it there:
// the profile says how, next to the notifications of this browser (docs/specification.md 3.14).
export function HomeScreenHint() {
  const messages = useMessages();
  if (useInstallWay() !== "home-screen") {
    return null;
  }
  return (
    <Notice title={messages.notify.device.homeScreen.title} testId="home-screen-hint">
      {messages.notify.device.homeScreen.text({ app: publicConfig.appName })}
    </Notice>
  );
}
