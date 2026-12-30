import { Section } from "@/components/layout/section";
import { CopyEmail } from "@/components/members/copy-email";
import { useMessages } from "@/messages";
import type { PlatformSpaceOwner } from "@/types";

// The owners of a Space: whom a platform admin writes to about it.
export function SpaceOwners({ owners }: { owners: readonly PlatformSpaceOwner[] }) {
  const texts = useMessages().administration.space;
  return (
    <Section title={texts.owners} description={texts.ownersDescription} testId="platform-space-owners">
      {owners.length === 0 ? (
        <p className="rounded-surface border border-border p-6 text-center text-muted">{texts.noOwners}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
          {owners.map((owner) => (
            <li
              key={owner.email}
              className="flex items-center gap-3 px-4 py-3"
              data-testid="platform-space-owner"
              data-email={owner.email}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-label">{owner.name}</span>
                <span className="text-caption wrap-anywhere text-muted">{owner.email}</span>
              </span>
              <CopyEmail email={owner.email} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
