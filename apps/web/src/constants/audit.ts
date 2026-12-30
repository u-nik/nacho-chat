import type { components } from "../lib/api/schema";

type AuditAction = components["schemas"]["AuditAction"];

// The actions of the audit log by what they concern, in the order of the filter. Every action of the API description
// is in exactly one group (tests/unit/audit.test.mjs).
export const AUDIT_GROUPS = {
  space: [
    "space.created",
    "space.updated",
    "space.retention_changed",
    "space.deleted",
    "space.restored",
    "space.suspended",
    "space.unsuspended",
    "space.exported",
  ],
  members: [
    "member.joined",
    "member.role_changed",
    "member.deactivated",
    "member.reactivated",
    "member.removed",
    "member.left",
    "role.created",
    "role.updated",
    "role.deleted",
  ],
  invitations: ["invitation.created", "invitation.renewed", "invitation.revoked"],
  channels: [
    "channel.created",
    "channel.updated",
    "channel.retention_changed",
    "channel.deleted",
    "channel.member_added",
    "channel.member_removed",
    "channel.poster_added",
    "channel.poster_removed",
    "channel.share_invited",
    "channel.share_revoked",
    "channel.shared",
    "channel.unshared",
  ],
  groups: ["group.created", "group.updated", "group.deleted", "group.member_added", "group.member_removed"],
  content: ["message.deleted", "message.file_removed", "file.blocked"],
  integrations: [
    "bot.created",
    "bot.updated",
    "bot.removed",
    "token.created",
    "token.revoked",
    "webhook.created",
    "webhook.reissued",
    "webhook.revoked",
    "command.created",
    "command.updated",
    "command.removed",
    "subscription.created",
    "subscription.updated",
    "subscription.enabled",
    "subscription.reissued",
    "subscription.removed",
  ],
  workflows: [
    "workflow.created",
    "workflow.updated",
    "workflow.published",
    "workflow.unpublished",
    "workflow.disabled",
    "workflow.removed",
    "workflow.activated",
    "workflow.deactivated",
    "workflow.reissued",
    "workflow.address_reissued",
  ],
  emoji: ["emoji.created", "emoji.removed"],
  applications: ["connection.created", "connection.ended"],
  imports: ["import.started", "import.finished", "import.cancelled", "import.failed"],
  domains: ["domain.added", "domain.proven", "domain.lapsed", "domain.removed"],
} as const satisfies Record<string, readonly AuditAction[]>;

export type AuditGroup = keyof typeof AUDIT_GROUPS;

export const AUDIT_ACTIONS: readonly AuditAction[] = Object.values(AUDIT_GROUPS).flat();
