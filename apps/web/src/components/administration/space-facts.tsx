import { Fact } from "@/components/layout/fact";
import { Section } from "@/components/layout/section";
import { spaceHolds } from "@/lib/administration";
import { formatFileSize } from "@/lib/files";
import { formatDate, formatMoment } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";
import { SpaceState } from "./space-state";

// What a platform admin sees of one Space.
export function SpaceFacts({ space }: { space: PlatformSpace }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.administration.space;
  return (
    <Section title={texts.about} testId="platform-space-facts">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Fact term={texts.state} testId="platform-space-status">
          {spaceHolds(space).length === 0 ? (
            messages.administration.state.active
          ) : (
            <span className="flex flex-wrap gap-2">
              <SpaceState space={space} />
            </span>
          )}
        </Fact>
        <Fact term={texts.address} testId="platform-space-slug">
          <span className="font-mono">{space.slug}</span>
        </Fact>
        <Fact term={texts.members} testId="platform-space-members">
          {space.members}
        </Fact>
        <Fact term={texts.guests} testId="platform-space-guests">
          {space.guests}
        </Fact>
        <Fact term={texts.storage} testId="platform-space-storage">
          {formatFileSize(locale, space.storageUsed)}
        </Fact>
        <Fact term={texts.plan} testId="platform-space-plan">
          {space.plan}
        </Fact>
        <Fact term={texts.createdAt} testId="platform-space-created">
          {formatDate(locale, space.createdAt)}
        </Fact>
        <Fact term={texts.lastMessage} testId="platform-space-last-message">
          {space.lastMessageAt === null ? texts.noMessage : formatMoment(locale, space.lastMessageAt)}
        </Fact>
      </dl>
    </Section>
  );
}
