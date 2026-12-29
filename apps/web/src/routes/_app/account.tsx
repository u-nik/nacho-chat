import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import { AccountDeletion } from "@/components/account/account-deletion";
import { AppearanceSection } from "@/components/account/appearance-section";
import { ConnectedApplications } from "@/components/account/connected-applications";
import { ProfileForm } from "@/components/account/profile-form";
import { ProfilePicture } from "@/components/account/profile-picture";
import { SignInSecurity } from "@/components/account/sign-in-security";
import { ExportButton } from "@/components/export/export-button";
import { ContentPage } from "@/components/layout/content-page";
import { Section } from "@/components/layout/section";
import { DesktopNotifications } from "@/components/notifications/desktop-notifications";
import { DeviceNotifications } from "@/components/notifications/device-notifications";
import { HomeScreenHint } from "@/components/notifications/home-screen-hint";
import { inDesktopApp } from "@/lib/desktop";
import { publicConfig } from "@/lib/public-config";
import * as z from "@/lib/schema";
import { providerName } from "@/lib/sign-in";
import { useMessages } from "@/messages";

const searchSchema = z.object({
  // A provider the account linked just now (apps/server/internal/auth/provider_handlers.go, finishLink).
  linked: z.string().max(32).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/account")({
  validateSearch: searchSchema,
  component: Profile,
});

function Profile() {
  const messages = useMessages();
  const { linked } = Route.useSearch();
  const navigate = useNavigate();
  const linkedText = messages.profile.security.providers.linked;
  useEffect(() => {
    if (linked === undefined) {
      return;
    }
    toast.success(linkedText({ name: providerName(publicConfig.providers, linked) }), {
      testId: "toast-provider-linked",
    });
    void navigate({ to: ".", search: {}, replace: true });
  }, [linked, linkedText, navigate]);
  return (
    <ContentPage title={messages.profile.title} description={messages.profile.description} testId="profile">
      <ProfilePicture />
      <ProfileForm />
      <AppearanceSection />
      {inDesktopApp() ? (
        <Section
          title={messages.notify.desktop.title}
          description={messages.notify.desktop.text}
          testId="profile-device-notifications"
        >
          <DesktopNotifications />
        </Section>
      ) : (
        <Section
          title={messages.notify.device.title}
          description={messages.notify.device.text}
          testId="profile-device-notifications"
        >
          <HomeScreenHint />
          <DeviceNotifications />
        </Section>
      )}
      <Section
        title={messages.profile.security.title}
        description={messages.profile.security.text}
        testId="account-security"
      >
        <SignInSecurity />
      </Section>
      {publicConfig.connectedApplications && (
        <Section
          title={messages.profile.applications.title}
          description={messages.profile.applications.text}
          testId="connected-applications"
        >
          <ConnectedApplications />
        </Section>
      )}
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
