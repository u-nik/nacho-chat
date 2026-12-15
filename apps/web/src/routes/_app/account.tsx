import { createFileRoute } from "@tanstack/react-router";
import { AccountDeletion } from "@/components/account/account-deletion";
import { AccountSecurity } from "@/components/account/account-security";
import { AppearanceSection } from "@/components/account/appearance-section";
import { ProfileForm } from "@/components/account/profile-form";
import { ProfilePicture } from "@/components/account/profile-picture";
import { ExportButton } from "@/components/export/export-button";
import { ContentPage } from "@/components/layout/content-page";
import { Section } from "@/components/layout/section";
import { DeviceNotifications } from "@/components/notifications/device-notifications";
import { HomeScreenHint } from "@/components/notifications/home-screen-hint";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/account")({
  component: Profile,
});

function Profile() {
  const messages = useMessages();
  return (
    <ContentPage title={messages.profile.title} description={messages.profile.description} testId="profile">
      <ProfilePicture />
      <ProfileForm />
      <AppearanceSection />
      <Section
        title={messages.notify.device.title}
        description={messages.notify.device.text}
        testId="profile-device-notifications"
      >
        <HomeScreenHint />
        <DeviceNotifications />
      </Section>
      <Section title={messages.profile.security.title} description={messages.profile.security.text}>
        <AccountSecurity />
      </Section>
      <Section title={messages.profile.export.title} description={messages.profile.export.text} testId="account-export">
        <ExportButton
          target={{ kind: "account" }}
          label={messages.profile.export.button}
          testId="account-export-button"
        />
      </Section>
      <AccountDeletion />
    </ContentPage>
  );
}
