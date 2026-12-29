import { SpaceIcon } from "@/components/space/space-icon";
import { Button } from "@/components/ui/button";
import { formatDate, formatRecent } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { Schema } from "@/types";

interface ConnectedApplicationRowProps {
  application: Schema<"ConnectedApplication">;
  // While one is being disconnected, no other can be.
  busy: boolean;
  onDisconnect: () => void;
}

// An application that acts as the person: where it comes from, what it may do, which Spaces it reaches, and since when.
export function ConnectedApplicationRow({ application, busy, onDisconnect }: ConnectedApplicationRowProps) {
  const locale = useLocale();
  const texts = useMessages().profile.applications;
  const { name, host, write, spaces, connectedAt, lastUsedAt, expiresAt, renews } = application;
  return (
    <li
      className="flex flex-wrap items-start justify-between gap-4 p-4"
      data-testid="connected-application"
      data-application-id={application.id}
      data-write={write}
      data-used={lastUsedAt !== null}
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-label wrap-anywhere">{name}</h3>
          <p className="text-caption text-muted wrap-anywhere">
            {[host === null ? texts.named : texts.from({ host }), write ? texts.writes : texts.reads].join(" · ")}
          </p>
        </div>
        {spaces.length === 0 ? (
          <p className="text-caption text-muted" data-testid="connected-application-no-spaces">
            {texts.noSpaces}
          </p>
        ) : (
          <ul aria-label={texts.spaces} className="flex flex-col gap-2">
            {spaces.map((space) => (
              <li
                key={space.id}
                className="flex min-w-0 items-center gap-2"
                data-testid="connected-application-space"
                data-access={space.access}
              >
                <SpaceIcon name={space.name} id={space.id} icon={space.icon} src={space.iconUrl ?? null} size="sm" />
                <span className="min-w-0 wrap-anywhere">
                  {space.name}
                  {space.access !== "open" && (
                    <span className="text-caption text-muted">
                      {" "}
                      {space.access === "guest" ? texts.guest : texts.closed}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-caption text-muted" data-testid="connected-application-times">
          {[
            texts.connectedSince({ date: formatDate(locale, connectedAt) }),
            lastUsedAt === null
              ? texts.neverUsed
              : texts.lastUsed({ hour: formatRecent(locale, lastUsedAt, new Date()) }),
            renews
              ? texts.expires({ date: formatDate(locale, expiresAt) })
              : texts.ends({ date: formatDate(locale, expiresAt) }),
          ].join(" · ")}
        </p>
      </div>
      <Button
        variant="secondary"
        disabled={busy}
        aria-label={texts.disconnect.label({ name })}
        onClick={onDisconnect}
        data-testid="connected-application-disconnect"
      >
        {texts.disconnect.button}
      </Button>
    </li>
  );
}
