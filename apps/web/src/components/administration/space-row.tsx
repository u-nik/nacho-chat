import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { formatFileSize } from "@/lib/files";
import { formatDate } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";
import { SpaceState } from "./space-state";

// A Space of the installation in the list of the administration: what a platform admin sees of it. The row opens its
// page.
export function SpaceRow({ space }: { space: PlatformSpace }) {
  const texts = useMessages().administration;
  const locale = useLocale();
  const numbers = [
    texts.members({ count: space.members }),
    texts.guests({ count: space.guests }),
    formatFileSize(locale, space.storageUsed),
    texts.created({ date: formatDate(locale, space.createdAt) }),
    space.lastMessageAt === null
      ? texts.noMessage
      : texts.lastMessage({ date: formatDate(locale, space.lastMessageAt) }),
  ];
  return (
    <li data-testid="platform-space-row" data-slug={space.slug}>
      <Link
        to="/administration/spaces/$spaceId"
        params={{ spaceId: space.id }}
        className="flex min-h-12 items-center gap-3 px-4 py-3 hover:bg-surface-raised"
        data-testid="platform-space-link"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-label">
            <span className="min-w-0 truncate" data-testid="platform-space-name">
              {space.name}
            </span>
            <SpaceState space={space} />
          </span>
          <span className="flex min-w-0 flex-wrap gap-x-3 text-caption text-muted">
            <span className="min-w-0 font-mono wrap-anywhere">{space.slug}</span>
            <span>{space.plan}</span>
          </span>
          <span className="flex min-w-0 flex-wrap gap-x-3 text-caption text-muted">
            {numbers.map((number) => (
              <span key={number}>{number}</span>
            ))}
          </span>
        </span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </Link>
    </li>
  );
}
