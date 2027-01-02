---
title: Settings of a space
description: All settings of a space and who can change them, from storage, name and icon to invitation links, connected applications, link previews, seen direct messages, formulas and the language of the search.
---

Owners, admins and everybody whose [role](./members-and-roles.md#roles-of-your-own) allows **Manage the space** open the menu behind the name of the space and choose **Settings**. Some sections at the end of the page are visible only to owners.

![The settings of a space with the number of members, the storage, name and icon](../../../../assets/screenshots/en/space/settings.webp)

Changes apply after **Save**. The picture applies at once.

## Storage

**In use** counts toward the 5 GB of the space. **Kept after deletion** are files that somebody deleted and that Nacho removes for good after 30 days. **All files together, with thumbnails** may take up 10 GB. If one of the two limits is reached, nobody can upload: [Files](../messages/files.md#limits).

## General

| Setting | Meaning |
| --- | --- |
| **Name** | Can be changed at any time. |
| **Icon** | One emoji. Without one, the initials of the name are shown. |
| **Picture as icon** | Takes precedence over the emoji. |
| **Address** | Fixed since the space was created. |

## Invitations

**Allow invitation links** is on at first. When it is off, links can neither be created nor used; [invitations by email](./invitations.md#invite-by-email) and the [domains of the space](./domains.md) still work.

## Connected applications

**Open this space to applications** is off at first, and only owners change it. When it is on, every member can let an application of their choice, such as an AI assistant, act here as them. Whoever provides that application receives what it reads: everything that person can see here, private channels and direct messages included. As long as it is off, no application reaches the space. More in [Connect an AI assistant](../integrations/ai-assistants.md#open-a-space-to-applications).

The section is missing if the installation has switched off connected applications.

## Messages

**Previews of links** decides whether Nacho shows a card for links in messages. For that, the server opens the linked page. The switch is missing if the installation does not allow such calls.

**Show who has seen a direct message** decides whether people in this space see [that the others have seen their direct messages](../channels/direct-messages.md#see-who-has-seen-your-message). Switched off, nobody sees it any more, also not for earlier messages, and Nacho deletes what it had stored about it in this space. As long as it is on, everybody can still [switch it off for themselves](../account/profile.md#keep-to-yourself-what-you-have-seen).

## Formulas

**Draw formulas** is off at first, and only owners change it. When it is on, the message field has a button for [formulas](../messages/write.md#formulas), and a message shows what stands in it between `$$` and `$$` as a formula, also an earlier one. Whoever sees a formula then loads what draws it once in their browser: mostly a font of 390 kB. As long as it is off, nobody loads any of that, and the text stays as it was typed. A formula that somebody typed or changed in the formatted field meanwhile may have to be written again, because signs such as `\{` were text there. The [audit log](./audit-log.md) records the change.

## Self-deleting messages

**Allow self-deleting messages** is off at first, and only owners change it. When it is on, everybody can send a message in channels and direct messages that is covered until its readers open it, and gone a short time later: [Self-deleting messages](../messages/self-deleting.md). After you switch it off, nobody can send new ones; those already sent stay until their time is over. The [audit log](./audit-log.md) records the change.

## Search

**Search language** is German or English and decides which forms of a word the search recognizes. After a change it takes a moment until older messages are found that way.

## Roles

**Open roles** leads to the page that decides [what members and guests may](./members-and-roles.md#what-members-and-guests-may), and to the roles of the space.

## For owners only

- **Retention**: [after how many days messages are deleted](./retention.md).
- **Domains**: [let everybody with an address of your company join](./domains.md).
- **Audit log**: [who changed what](./audit-log.md). A role can allow reading it as well.
- **Import from Slack**: [bring in the channels of a workspace](./import.md).
- **Export**: [download the space](./export-and-deletion.md#export-a-space).
- **Danger zone**: [delete the space](./export-and-deletion.md#delete-a-space).

## Two people at the same time

If somebody else saved while you were editing, Nacho tells you and lets you choose between **Load the new version** and **Apply my changes**.
