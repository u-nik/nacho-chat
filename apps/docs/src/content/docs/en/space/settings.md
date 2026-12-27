---
title: Settings of a space
description: All settings owners and admins can change, from storage, name and icon to what members and guests may do, connected applications, link previews and the language of the search.
---

Owners and admins open the menu behind the name of the space and choose **Settings**. Some sections at the end of the page are visible only to owners.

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

## Permissions of members and guests

Owners and admins may do all of this anyway. The switches decide whether members may do it too.

| Switch | At first | What it allows |
| --- | --- | --- |
| **Members may invite** | off | Invite new members by email and with a link, and see open invitations. Guests can still be invited only by owners and admins. |
| **Allow invitation links** | on | When off, links can neither be created nor used. Invitations by email and the [domains of the space](./domains.md) still work. |
| **Members may create channels** | on | Create public and private channels. |
| **Members may use @channel and @here** | on | Address a whole channel or a group with more than 50 people. |
| **Members may create groups** | off | Create groups and manage their own. |
| **Members may add emoji** | on | Add emoji. Whoever added one can always remove it. |
| **Members may manage bots** | off | Manage bots, tokens, webhooks, commands, subscriptions and workflows. |
| **Guests may use @channel and @here** | off | Works only if members may do it as well. |

:::note
**Members may manage bots** is a far-reaching right: a bot can read every channel it is added to and pass on what is written there. Leave it off unless members really need it.
:::

## Connected applications

**Open this space to applications** is off at first, and only owners change it. When it is on, every member can let an application of their choice, such as an AI assistant, act here as them. Whoever provides that application receives what it reads: everything that person can see here, private channels and direct messages included. As long as it is off, no application reaches the space. More in [Connect an AI assistant](../integrations/ai-assistants.md#open-a-space-to-applications).

The section is missing if the installation has switched off connected applications.

## Messages

**Previews of links** decides whether Nacho shows a card for links in messages. For that, the server opens the linked page. The switch is missing if the installation does not allow such calls.

## Search

**Search language** is German or English and decides which forms of a word the search recognizes. After a change it takes a moment until older messages are found that way.

## For owners only

- **Retention**: [after how many days messages are deleted](./retention.md).
- **Domains**: [let everybody with an address of your company join](./domains.md).
- **Audit log**: [who changed what](./audit-log.md).
- **Import from Slack**: [bring in the channels of a workspace](./import.md).
- **Export**: [download the space](./export-and-deletion.md#export-a-space).
- **Danger zone**: [delete the space](./export-and-deletion.md#delete-a-space).

## Two people at the same time

If somebody else saved while you were editing, Nacho tells you and lets you choose between **Load the new version** and **Apply my changes**.
