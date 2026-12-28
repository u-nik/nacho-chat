import { useQuery } from "@tanstack/react-query";
import { Ban } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { ErrorNote } from "@/components/layout/error-note";
import { Fact } from "@/components/layout/fact";
import { LoadingLines } from "@/components/layout/loading-lines";
import { useSpace } from "@/components/space/use-active-space";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDate } from "@/lib/format";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import type { ProfileSubject } from "@/lib/profile-card";
import { memberQueries } from "@/lib/queries/members";
import { useLocale, useMessages } from "@/messages";
import { BotBadge } from "./bot-badge";
import { CopyEmail } from "./copy-email";
import { CustomStatusEmoji } from "./custom-status-emoji";
import { ExternalMark } from "./external-mark";
import { GuestMark } from "./guest-mark";
import { ImportedMark } from "./imported-mark";
import { MemberPresence } from "./member-presence";
import { ProfileActions } from "./profile-actions";
import { RoleBadge } from "./role-badge";
import { useCustomStatus } from "./use-custom-status";
import { useLocalTime } from "./use-local-time";

interface ProfileDetailsProps {
  // What the page knows already: it shows at once.
  subject: ProfileSubject;
  inMemberList: boolean;
  onLeave: (then?: () => void) => void;
}

// The content of the profile card. The member is loaded anew each time it opens; until then the card shows what the
// page knows. The server decides what somebody sees of a member (docs/specification.md 3.3): what is missing in the
// answer does not appear, not even as "unknown".
export function ProfileDetails({ subject, inMemberList, onLeave }: ProfileDetailsProps) {
  const messages = useMessages();
  const texts = messages.profileCard;
  const locale = useLocale();
  const space = useSpace();
  const query = useQuery({ ...memberQueries.one(space.id, subject.id), staleTime: 0 });
  // Whoever is no longer visible, for a guest who shares no conversation with them any more: what was loaded before
  // goes.
  const hidden = hasErrorCode(query.error, "not_found");
  const details = hidden ? undefined : query.data;
  const member: ProfileSubject = details ?? subject;
  const own = member.id === space.membership.memberId;
  // Somebody of an imported workspace never was a member here, and so has not left either (3.34).
  const imported = member.kind === "imported";
  const former = member.status === "removed" && !imported;
  const external = member.kind === "external";
  const status = useCustomStatus(former || external ? undefined : member.customStatus);
  const localTime = useLocalTime(details?.timeZone, own);
  const facts = details !== undefined && !former && !external ? details : null;
  return (
    <div className="flex flex-col gap-4" data-testid="profile-card-content" data-loaded={details !== undefined}>
      <div className="flex items-start gap-3">
        <Avatar id={member.id} name={member.name} src={member.avatarUrl ?? null} size="lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex items-center gap-2 text-heading">
            <span className="min-w-0 wrap-anywhere" data-testid="profile-card-name">
              {memberLabel(member, messages.members.deletedAccount)}
            </span>
            {/* Somebody of another Space has no status here (3.27). */}
            {member.status === "active" && !external && <MemberPresence spaceId={space.id} memberId={member.id} />}
          </p>
          {facts?.accountName !== undefined && (
            <p className="text-caption wrap-anywhere text-muted" data-testid="profile-account-name">
              {texts.accountName(facts.accountName)}
            </p>
          )}
          {facts?.title !== undefined && (
            <p className="text-label wrap-anywhere" data-testid="profile-title">
              {facts.title}
            </p>
          )}
          <p className="flex flex-wrap gap-2 empty:hidden">
            {own && <Badge variant="accent">{messages.members.you}</Badge>}
            <BotBadge kind={member.kind} />
            <ExternalMark space={externalSpaceOf(member)} />
            <ImportedMark kind={member.kind} />
            {facts !== null && facts.kind === "person" ? (
              <RoleBadge role={facts.role} customRole={facts.customRole} />
            ) : (
              !former && <GuestMark guest={member.guest} />
            )}
            {(former || member.status === "deactivated") && (
              <Badge variant="warning" data-testid="profile-inactive" data-status={member.status}>
                <Ban aria-hidden="true" />
                {former ? texts.former : messages.members.status.deactivated}
              </Badge>
            )}
          </p>
        </div>
      </div>
      {status !== null && (
        <p className="text-label" data-testid="profile-status">
          <span className="sr-only">{status.label}</span>
          <span aria-hidden="true" className="flex items-baseline gap-2">
            <CustomStatusEmoji emoji={status.status.emoji} customEmoji={status.status.customEmoji} />
            <span className="flex min-w-0 flex-col">
              {status.status.text !== "" && <span className="wrap-anywhere">{status.status.text}</span>}
              {status.until !== null && <span className="text-caption text-muted">{status.until}</span>}
            </span>
          </span>
        </p>
      )}
      {facts !== null && (!imported || facts.email != null) && (
        <dl className="flex flex-col gap-2">
          {localTime !== null && (
            <Fact term={texts.localTime} testId="profile-local-time">
              {localTime}
            </Fact>
          )}
          {facts.email != null && (
            <Fact term={texts.email} testId="profile-email">
              <span className="flex items-center justify-between gap-2">
                <span className="min-w-0">{facts.email}</span>
                <CopyEmail email={facts.email} />
              </span>
            </Fact>
          )}
          {facts.phone !== undefined && (
            <Fact term={texts.phone} testId="profile-phone">
              {facts.phone}
            </Fact>
          )}
          {!imported && (
            <Fact term={texts.memberSince} testId="profile-member-since">
              {formatDate(locale, facts.joinedAt)}
            </Fact>
          )}
        </dl>
      )}
      {query.isPending && !former && <LoadingLines label={texts.loading} testId="profile-pending" rows={2} />}
      {hidden && (
        <p className="text-caption text-muted" data-testid="profile-hidden">
          {texts.hidden}
        </p>
      )}
      {query.isError && !hidden && (
        <div className="flex flex-col items-start gap-2">
          <ErrorNote error={query.error} testId="profile-card-error" />
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()} data-testid="profile-retry">
            {messages.errorView.retry}
          </Button>
        </div>
      )}
      {!hidden && (
        <ProfileActions
          space={space}
          member={member}
          role={details?.role}
          inMemberList={inMemberList}
          onLeave={onLeave}
        />
      )}
    </div>
  );
}
