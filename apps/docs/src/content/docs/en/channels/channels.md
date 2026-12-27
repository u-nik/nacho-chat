---
title: Channels
description: What public, private, default and main channels are, and how to find, join, create and leave a channel.
---

A channel gathers the conversation about one subject: a project, a team, a customer. Its name begins with `#`.

## Kinds of channels

| Kind | Who sees it | How to get in |
| --- | --- | --- |
| Public | Every member of the space finds it and sees name, topic, description and members. Only those who joined read the messages. | One click on **Join**. |
| Private (lock) | Only its members. Others neither find it nor read anything in it. Owners can learn that it exists, with its name and the number of its members, but only through the API. | Somebody in the channel adds you. |
| **Default channel** | A public channel that everybody who joins the space belongs to automatically. | Automatically; you can leave it. |
| **Main channel** | The one default channel to which all members always belong. | Automatically; nobody can leave it. |

Guests see only the channels they were invited to: [Guests](../space/guests.md).

A bot in a channel and an [application](../integrations/ai-assistants.md) that one of its members has connected can read along, in private channels too.

## Find and join a channel

![The list of all public channels with the buttons to open and leave them](../../../../assets/screenshots/en/channels/browse.webp)

1. Choose **Browse channels** below your channels in the sidebar.
2. Enter part of the name to narrow the list.
3. Choose **Join**. You can read everything written before; it does not count as unread.

`/join #name` and the [quick switcher](../start/interface.md#jump-anywhere-with-the-quick-switcher) lead there as well.

## Create a channel

Owners and admins can always create channels, everybody else if their [role](../space/members-and-roles.md#what-members-and-guests-may) allows it.

![The dialog for a new channel with name, private, topic and description](../../../../assets/screenshots/en/channels/create.webp)

1. Click the plus sign next to **Channels** in the sidebar (**Create channel**).
2. Enter a **Name**: up to 80 lower-case letters, digits and hyphens. Each name exists only once per space.
3. Switch on **Private** if only invited people should see the channel.
4. Add a **Topic** (one line in the header) and a **Description** (what the channel is for).
5. Choose **Create channel**, then [add people](./manage.md#add-and-remove-people).

:::note
A private channel can never become public. The other way round is possible.
:::

## Leave a channel

Open the menu with the three dots in the header and choose **Leave channel**.

You can join a public channel again at any time. To come back into a private one, somebody has to add you. If you are the last person in a private channel, it is deleted with everything in it.

## Good names

A common beginning keeps related channels together in the sorted list, for example `project-website`, `project-app` and `team-design`.

## Limits

- 1,000 channels per space, archived ones included.
- Topic up to 250, description up to 1,000 characters.

## Related

- [Manage a channel](./manage.md)
- [Sort the sidebar](./sidebar.md)
