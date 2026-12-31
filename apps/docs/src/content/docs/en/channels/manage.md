---
title: Manage a channel
description: How to rename a channel, add and remove people, let only certain people post, make it private, a default or the main channel, archive it and delete it.
---

Everything about a channel is behind the three dots in its header.

![The menu of a channel with settings, members, add link, webhooks, workflows, move to group, leave and delete](../../../../assets/screenshots/en/channels/menu.webp)

What you may not change is shown as locked, with the reason next to it.

## Who may do what

| Action | Owners and admins | Members |
| --- | --- | --- |
| Change topic and description | yes | in channels they belong to |
| Rename | yes | the person who created it |
| Make private | in channels they belong to | the person who created it |
| Decide who may post | in channels they belong to | the person who created it, while they belong to it |
| Add people | yes | in channels they belong to, except guests |
| Remove people | yes | no |
| Set default and main channel | yes | no |
| Archive, restore, delete | yes | no |
| Set after how many days messages are deleted | only owners | no |

A [role of the space](../space/members-and-roles.md#roles-of-your-own) with **Manage channels** may do here what admins may. To add guests, it also needs **Manage guests**.

These rights apply to channels a person can see. A private channel is closed to owners and admins who do not belong to it.

## Change the settings

Open the menu and choose **Settings**, **Members**, **Webhooks** or **Workflows**. They all open the same dialog, each at its tab. The name, the topic and the description are under **Info**.

![The dialog of a channel at Info, with the buttons for the favorite, notifications and a call, the tabs, and the fields for name, topic and description](../../../../assets/screenshots/en/channels/info.webp)

Under **Settings** you decide who can see the channel, who may post in it and how long it keeps its messages.

![The dialog of a channel at Settings, with its properties](../../../../assets/screenshots/en/channels/settings.webp)

Change what you need and choose **Save**. It saves **Info** and **Settings** together, and nothing you entered is lost when you change tabs. Links to the channel keep working after it is renamed.

If you belong to the channel, you can also mark it there as a [favorite](./sidebar.md#mark-favorites), choose [what it notifies you about](../account/notifications.md#change-a-conversation) and [start a call](../messages/calls.md): the buttons are above the tabs.

## Add and remove people

1. Open the menu and choose **Members**.
2. Choose **Add**, select people or whole [groups](../space/groups.md) and confirm.

The people added see the full history. To take somebody out, choose **Remove** in their row. They can join a public channel again.

`/invite @member` and `/remove @member` do the same from the composer. Guests are added by owners, admins and everybody whose role allows **Manage guests**, and never to the main channel.

## Let only certain people post

In a channel for announcements a few people post and everybody reads. That way nothing important gets lost between replies.

1. Open the menu, choose **Settings** and switch on **Only certain people may post**.
2. Under **Who may post**, choose **Add people**, select members of the channel and confirm with **Add**. Guests and bots are possible too.
3. Switch off **Everybody may reply in threads** if questions belong somewhere else.
4. Choose **Save**.

![The settings of a channel in which only certain people post, with the switch for replies in threads and the list of those who may post](../../../../assets/screenshots/en/channels/posting.webp)

Whoever belongs to the channel and is an owner or admin, or has a role that allows **Manage channels**, may always post. Names you add or remove apply at once, without saving, and are kept while everybody may post. Whoever leaves the channel loses their name there.

Everybody else reads, reacts, [acknowledges messages](../messages/priority.md), follows threads and changes or deletes what they wrote before. Instead of the composer they see who may post:

![A channel with the line that only certain people can post, instead of the composer](../../../../assets/screenshots/en/channels/posting-line.webp)

- A megaphone in the header marks such a channel.
- Pins and links are changed, calls and workflows started and webhooks and workflows set up only by those who may post.
- Webhooks and workflows of the channel go on posting.
- If you were writing when the channel was changed, your text is still there: copy it with **Copy text**.
- A channel [shared with another space](./shared-channels.md) stays open for everybody.

## Make a channel private

Switch on **Private** in the settings. Only the current members see the channel from then on. This cannot be undone. A default channel cannot become private.

## Default channels and the main channel

- **Default channel** adds everybody who joins the space from now on. With **Also add all current members of the space** the people already there join as well.
- **Main channel** makes this the channel to which everybody belongs and where the space opens. The previous main channel stays a default channel.

A default channel can be neither archived nor deleted nor made private. Take that property away first.

## Let old messages be deleted

A space can delete its messages after a number of days, and owners can give a channel a period of its own, under **Retention** in its settings: [Retention](../space/retention.md#a-channel-with-a-period-of-its-own). If there is a period, the beginning of the channel says so.

## Archive a channel

Switch on **Archived** in the settings, or type `/archive`. The channel stays readable and can be found by the search, but takes no more messages, reactions, acknowledgements or files. Nothing in it can be edited, deleted or pinned either. Switch it off again to continue.

Archive a channel when a project is over: everything stays, except messages whose [period](../space/retention.md) is over, and the sidebar shows it in pale letters.

## Delete a channel

Open the menu and choose **Delete channel**. The channel and everything in it are gone at once for everybody. There is no way back; if in doubt, archive it.

## Related

- [Webhooks](../integrations/webhooks.md) and [workflows](../integrations/workflows.md) of a channel
- [Share a channel with another space](./shared-channels.md)
