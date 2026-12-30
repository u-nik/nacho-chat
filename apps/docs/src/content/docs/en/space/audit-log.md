---
title: Audit log
description: Where to see who changed members, roles, channels, settings and integrations, and what the log does not contain.
---

The audit log records changes to the space: who did what, and when. Owners can read it, and everybody whose [role](./members-and-roles.md#roles-of-your-own) allows **Read the audit log**.

![The audit log with filters and the latest entries](../../../../assets/screenshots/en/space/audit-log.webp)

## Open the log

Open the **Settings** of the space and choose **Open audit log**. If you may not change the settings, you find **Audit log** in the menu behind the name of the space. The newest entries are at the top. Choose **Refresh** to load what has happened since.

## Narrow the log

- **Action** – one kind of change, or a whole subject such as members or channels.
- **Done by** – only changes made by one person.
- **From** and **To** – a range of days.

## What is recorded

| Subject | Examples |
| --- | --- |
| Space | settings and [retention](./retention.md) changed, exported, deleted, restored; [suspended](../installation/administration.md#suspend-a-space) or deleted by the operator of the installation, without a name |
| Members | joined (with an invitation by email, a link or through a domain), role changed, deactivated, removed, left |
| Roles | created, changed with the permissions added and taken away, deleted |
| Invitations | sent, sent again, revoked |
| [Domains](./domains.md) | added, proven, lapsed, removed |
| Channels | created, archived, deleted, shared; retention changed; people added and removed; who may post |
| Messages and files | messages of others deleted, files blocked |
| Groups and emoji | created, changed, removed |
| [Imports](./import.md) | started, finished, cancelled, failed |
| Integrations | bots, tokens, webhooks, commands, subscriptions and workflows created, changed and removed |
| [Connected applications](../integrations/ai-assistants.md) | connected, with the permission to read or also write; ended, with the reason |

## What is not recorded

- The text of messages, also of deleted ones.
- Which messages were deleted because their period was over.
- Sign-ins.
- What a connected application did. Its messages show that themselves, with “via” and its name.
- Who read what. Reading the log is not recorded either.
- The names of private channels and direct messages that you do not belong to. They appear only with their ID.

The log is kept as long as the space exists and is part of its [export](./export-and-deletion.md).
